// Linux counters sampled once per interval, shared between sessions.
import * as os from 'node:os';
import fs from 'node:fs/promises';
import { samplePoint } from '../ui/statistics.js';
import { join } from 'node:path';
import { logLine, lastBytes, one, number, run, ensure, text, record, id } from './base.mjs';
const linux = process.platform === 'linux';
const proc = async (file) => (linux ? fs.readFile('/proc/' + file, 'utf8').catch(() => null) : null);
const read = async (file) => fs.readFile(file, 'utf8').catch(() => '');
const round = (x) => Math.round(x * 100) / 100;
const lines = (s) => (s || '').trim().split('\n').filter(Boolean);
function objects(text, start, index, values) {
  const out = Object.create(null);
  for (const line of (text || '').split('\n').slice(start)) {
    const cols = line.trim().split(/\s+/),
      name = cols[index]?.replace(/:$/, '');
    if (!name || values.some((i) => !Number.isFinite(+cols[i]))) continue;
    out[name] = values.map((i) => +cols[i]);
  }
  return out;
}
export function rates(counters, prev, elapsed, scale = 1) {
  return Object.fromEntries(
    Object.entries(counters).map(([name, values]) => [
      name,
      values.map((n, i) => {
        const old = prev?.[name]?.[i];
        return elapsed > 0 && old !== undefined && n >= old ? round(((n - old) * scale) / elapsed) : null;
      }),
    ])
  );
}
function sumCounters(map, names) {
  const total = [];
  for (const k of names) map[k]?.forEach((v, i) => (total[i] = (total[i] || 0) + v));
  if (total.length) map['*'] = total;
}
function cpuTimes(raw) {
  if (raw)
    return Object.fromEntries(
      lines(raw)
        .filter((l) => /^cpu\d*\s/.test(l))
        .map((line) => {
          const [name, ...fields] = line.trim().split(/\s+/);
          return [name, fields.slice(0, 8).map(Number)];
        })
    );
  const list = os
    .cpus()
    .map((c) => [c.times.user, c.times.nice, c.times.sys, c.times.idle, 0, c.times.irq, 0, 0]);
  const cpus = Object.fromEntries(list.map((v, i) => ['cpu' + i, v]));
  const total = Array(8).fill(0);
  for (const v of list) v.forEach((n, i) => (total[i] += n));
  cpus.cpu = total;
  return cpus;
}
function cpuDiff(now, old) {
  if (!now || !old) return null;
  const delta = now.map((n, i) => Math.max(0, n - old[i]));
  const total = delta.reduce((a, b) => a + b, 0);
  if (!total) return null;
  return {
    percent: round((100 * (total - delta[3] - delta[4])) / total),
    details: delta.map((n) => round((100 * n) / total)),
  };
}
const usage = (x) =>
  x?.blocks ? [(x.blocks - x.bfree) * x.bsize, x.blocks * x.bsize, x.bavail * x.bsize] : null;
const disks = async (location) => usage(await fs.statfs(location).catch(() => null));
let systemInfo;
async function system() {
  if (systemInfo && Date.now() - systemInfo.time < 60000) return systemInfo;
  const [release, names] = await Promise.all([
    read('/etc/os-release'),
    fs.readdir('/sys/block').catch(() => []),
  ]);
  const stats = os.cpus();
  systemInfo = {
    time: Date.now(),
    system: os.type() + ' ' + os.release(),
    kernel: os.release(),
    arch: os.arch(),
    distro: release.match(/^PRETTY_NAME="?([^"\n]+)"?$/m)?.[1] || os.version(),
    cores: stats.length || os.availableParallelism?.() || 1,
    model: stats[0]?.model?.trim() || os.arch(),
    physical: names.filter((n) => !/^(?:loop|ram|zram|dm-|md\d|sr\d|fd\d)/.test(n)),
  };
  return systemInfo;
}
export class Monitor {
  constructor(dir) {
    this.history = dir ? join(dir, 'history.ndjson') : null;
    this.live = [];
    this.current = null;
    this.minute = 0;
  }
  start() {
    const tick = () => this.sample().catch(() => {});
    tick();
    this.timer = setInterval(tick, 3000);
    this.timer.unref();
  }
  stop() {
    clearInterval(this.timer);
  }
  sample() {
    if (this.current && performance.now() - this.current.tick < 1900) return Promise.resolve(this.current);
    if (!this.pending)
      this.pending = this.collect().finally(() => {
        this.pending = null;
      });
    return this.pending;
  }
  async collect() {
    const [stat, mem, netRaw, diskRaw, sys, disk, rootDisk] = await Promise.all([
      proc('stat'),
      proc('meminfo'),
      proc('net/dev'),
      proc('diskstats'),
      system(),
      // Node 22.18 can abort in statfs when passed a file URL instead of a path.
      disks(import.meta.dirname),
      disks(linux ? '/' : import.meta.dirname),
    ]);
    const { time, physical, ...base } = sys,
      at = Date.now(),
      tick = performance.now(),
      elapsed = (tick - (this.current?.tick || tick)) / 1000;
    const cpu = cpuTimes(stat),
      delta = cpuDiff(cpu.cpu, this.lastCPU?.cpu),
      perCore = Object.keys(cpu)
        .filter((k) => k !== 'cpu')
        .map((k) => cpuDiff(cpu[k], this.lastCPU?.[k])?.percent ?? null);
    const networks = objects(netRaw, 2, 0, [9, 1]),
      io = objects(diskRaw, 0, 2, [5, 9, 3, 7]);
    const names = Object.keys(networks).filter(
      (n) => n !== 'lo' && !/^(veth|br-|docker|virbr|cni|flannel)/.test(n)
    );
    sumCounters(networks, names.length ? names : Object.keys(networks).filter((k) => k !== 'lo'));
    const keep = new Set(physical);
    for (const name of Object.keys(io)) if (!keep.has(name)) delete io[name];
    for (const v of Object.values(io)) {
      v[0] *= 512;
      v[1] *= 512;
    }
    sumCounters(io, Object.keys(io));
    const net = rates(networks, this.networks, elapsed),
      ioRate = rates(io, this.io, elapsed);
    const meminfo = Object.fromEntries(
      lines(mem).map((line) => {
        const [k, v] = line.split(/:\s+/);
        return [k, parseInt(v) * 1024];
      })
    );
    const total = meminfo.MemTotal || os.totalmem(),
      free = meminfo.MemAvailable ?? os.freemem();
    const memory = total ? [Math.max(0, total - free), total] : null;
    const interfaces = Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
      list.map((x) => ({
        name,
        address: x.address,
        internal: x.internal,
        cidr: x.cidr,
        mac: x.mac,
        family: x.family,
      }))
    );
    const loads = linux ? os.loadavg() : null,
      uptime = os.uptime();
    this.current = {
      ...base,
      name: os.hostname(),
      at,
      tick,
      uptime,
      boot: at - uptime * 1000,
      panel: process.uptime(),
      load: loads ? [loads[0], base.cores] : null,
      loads,
      cpu: delta?.percent ?? null,
      perCore,
      cpuDetail: delta?.details ?? null,
      memory,
      swap: meminfo.SwapTotal ? [meminfo.SwapTotal - meminfo.SwapFree, meminfo.SwapTotal] : null,
      cached: meminfo.Cached || 0,
      disk,
      rootDisk,
      interfaces,
      net,
      io: ioRate,
      netTotals: networks,
      ioTotals: io,
      aggregate: names,
    };
    this.lastCPU = cpu;
    this.networks = networks;
    this.io = io;
    try {
      this.usage?.observe(this.current);
    } catch {
      this.usage?.markError();
    }
    const point = samplePoint(this.current);
    this.live.push(point);
    if (this.live.length > 300) this.live.shift();
    if (this.history && this.live.length > 1 && this.minute !== Math.floor(at / 60000)) {
      this.minute = Math.floor(at / 60000);
      const aggregate = { ...point, net: { '*': net['*'] }, io: { '*': ioRate['*'] } };
      try {
        logLine(this.history, aggregate);
      } catch {}
    }
    return this.current;
  }
  async series(range) {
    one(range, ['live', 'hour', 'day', 'week']);
    await this.sample();
    if (range === 'live' || !this.history) return this.live.slice(-180);
    const start = Date.now() - { hour: 3600000, day: 86400000, week: 604800000 }[range];
    const raw = lastBytes(this.history + '.1', 2 ** 21 + 1024) + lastBytes(this.history, 2 ** 21 + 1024);
    return raw.split('\n').flatMap((s) => {
      try {
        const v = JSON.parse(s);
        return v.at >= start ? [v] : [];
      } catch {
        return [];
      }
    });
  }
}
export async function processList() {
  if (!linux) return [];
  const out = await run(
    '/usr/bin/ps',
    ['-eo', 'pid=,ppid=,user:32=,pcpu=,pmem=,rss=,stat=,etimes=,comm=', '--sort=-pcpu'],
    { cap: 4194304 }
  );
  return lines(out)
    .slice(0, 1500)
    .flatMap((line) => {
      const [pid, ppid, user, cpu, memory, rss, state, age, ...name] = line.trim().split(/\s+/);
      return !pid
        ? []
        : [
            {
              pid: +pid,
              ppid: +ppid,
              user,
              cpu: +cpu,
              memory: +memory,
              rss: +rss * 1024,
              state,
              age: +age,
              name: name.join(' ').slice(0, 80),
            },
          ];
    });
}
export async function diskList() {
  if (!linux) return [];
  const raw = await proc('self/mountinfo');
  const mounts = [],
    seen = new Set();
  for (const line of lines(raw)) {
    const [a, b] = line.split(' - ');
    if (!b) continue;
    const [, , dev, , rawPath] = a.split(' '),
      [type, source] = b.split(' ');
    const path = rawPath.replace(/\\([0-7]{3})/g, (_, n) => String.fromCharCode(parseInt(n, 8)));
    if (
      seen.has(dev) ||
      (!source.startsWith('/dev/') && path !== '/') ||
      /^\/(?:run|sys|proc|dev|etc|var\/lib\/docker)(?:\/|$)/.test(path)
    )
      continue;
    seen.add(dev);
    mounts.push({ path, source, type });
    if (mounts.length >= 60) break;
  }
  return Promise.all(
    mounts.map(async (item) => {
      const info = await fs.statfs(item.path).catch(() => null);
      return {
        ...item,
        usage: usage(info),
        inodes: info?.files > 0 ? [info.files - info.ffree, info.files] : null,
      };
    })
  );
}
export async function networkInfo() {
  const interfaces = Object.entries(os.networkInterfaces()).map(([name, items]) => ({
    name,
    ips: items.map((i) => i.cidr),
    mac: items[0]?.mac,
  }));
  for (const row of interfaces) {
    if (!linux || !/^[\w.:-]+$/.test(row.name)) continue;
    const dir = '/sys/class/net/' + row.name + '/';
    row.state = (await read(dir + 'operstate')).trim();
    row.mtu = +(await read(dir + 'mtu'));
    row.rx = +(await read(dir + 'statistics/rx_bytes'));
    row.tx = +(await read(dir + 'statistics/tx_bytes'));
  }
  const dns = lines(await read('/etc/resolv.conf'))
    .filter((v) => v.startsWith('nameserver'))
    .map((v) => v.split(/\s+/)[1]);
  const routes = linux
    ? await run('ip', ['-j', 'route', 'show'], { timeout: 4000 })
        .then(JSON.parse)
        .catch(() => [])
    : [];
  return { interfaces, dns, routes };
}

// Counters are kept only for interfaces explicitly selected by the administrator.
const bucket = (cycle, stamp) => {
  const time = new Date(stamp);
  return [time.getFullYear(), time.getMonth() + 1, ...(cycle === 'day' ? [time.getDate()] : [])]
    .map((v) => String(v).padStart(2, '0'))
    .join('-');
};
export class UsageRules {
  constructor(store) {
    this.store = store;
    this.rows = store.get('usage');
    this.last = 0;
    this.error = false;
  }
  markError() {
    this.error = true;
  }
  save(rows = this.rows) {
    this.store.set('usage', rows);
    this.rows = rows;
    this.last = Date.now();
    this.error = false;
  }
  observe(sample) {
    if (!this.rows.length) return;
    if (this.measure(sample, this.rows) && Date.now() - this.last >= 60000) this.save();
  }
  measure(sample, rows) {
    let changed = false;
    for (const row of rows) {
      if (row.type !== 'network') continue;
      const now = sample.netTotals?.[row.target];
      if (!now || !now.every(Number.isFinite)) continue;
      const period = bucket(row.cycle, sample.at);
      if (period !== row.period) {
        row.period = period;
        row.totals = [0, 0];
        row.since = sample.at;
        row.values = null;
      }
      const boot = Math.round(sample.boot / 1000);
      const sameBoot = row.values && Math.abs(row.boot - boot) < 5;
      if (sameBoot) {
        for (let i = 0; i < 2; i++) if (now[i] >= row.values[i]) row.totals[i] += now[i] - row.values[i];
      }
      row.values = now.slice(0, 2);
      row.boot = boot;
      row.at = sample.at;
      changed = true;
    }
    return changed;
  }
  describe() {
    return this.rows.map((r) => {
      if (r.type !== 'network') return { ...r };
      const current =
        r.direction === 'both' ? r.totals[0] + r.totals[1] : r.totals[r.direction === 'tx' ? 0 : 1];
      return { ...r, current, percent: round((100 * current) / r.limit) };
    });
  }
  async handle(op, p, sample) {
    if (op === 'list') return { rows: this.describe(), error: this.error };
    if (op === 'delete') {
      const x = record(this.rows, p.id);
      this.save(this.rows.filter((r) => r !== x));
      return {};
    }
    if (op === 'reset') {
      const x = record(this.rows, p.id);
      ensure(x.type === 'network', '请选择流量规则。');
      const reset = { ...x, totals: [0, 0], since: sample.at, values: null };
      this.measure(sample, [reset]);
      this.save(this.rows.map((r) => (r === x ? reset : r)));
      return {};
    }
    ensure(op === 'save', '用量设置不可用。');
    const type = one(p.type, ['disk', 'network']),
      target = text(p.target, 512, '目标');
    const threshold = number(p.threshold, 1, 100, '告警阈值');
    let settings;
    if (type === 'disk') {
      const mount = (await diskList()).find((x) => x.path === target);
      ensure(mount?.usage, '挂载点暂时不可用。');
      settings = {
        device: mount.source,
        limit: threshold,
        threshold,
        inode: number(p.inode || 90, 1, 100, 'inode 阈值'),
      };
    } else {
      ensure(
        target !== '*' && target !== 'lo' && Object.hasOwn(sample.netTotals || {}, target),
        '请选择有效的网卡。'
      );
      const limit = number(p.gib, 1, 1000000, '流量额度') * 2 ** 30;
      settings = {
        cycle: one(p.cycle, ['day', 'month']),
        limit,
        threshold,
        direction: one(p.direction, ['tx', 'rx', 'both']),
      };
    }
    const old = this.rows.find((r) => r.type === type && r.target === target);
    ensure(old || this.rows.length < 48, '最多设置 48 项用量提醒。');
    const item = { id: old?.id || id(), type, target, ...settings };
    if (type === 'network') {
      Object.assign(
        item,
        old?.cycle === item.cycle
          ? {
              period: old.period,
              totals: old.totals.slice(),
              values: old.values,
              boot: old.boot,
              at: old.at,
              since: old.since,
            }
          : { period: bucket(item.cycle, sample.at), totals: [0, 0], values: null, since: sample.at }
      );
    }
    // Only expose a manual edit after it has been persisted successfully.
    this.measure(sample, [item]);
    this.save(old ? this.rows.map((r) => (r === old ? item : r)) : [item, ...this.rows]);
    return item;
  }
  async alerts(sample, missing = []) {
    const result = [],
      list = this.describe();
    const volumes = list.some((r) => r.type === 'disk') ? await diskList() : [];
    for (const row of list) {
      if (row.type === 'disk') {
        const mount = volumes.find((x) => x.path === row.target && x.source === row.device);
        const alert = (detail) =>
          result.push({
            key:
              'disk-' +
              row.id +
              '-' +
              (detail.startsWith('inode') ? 'inode' : detail.startsWith('空间') ? 'bytes' : 'absent'),
            topic: '挂载点',
            detail: row.target + ' ' + detail,
            link: 'disks',
          });
        if (!mount?.usage) {
          missing.push('disk-' + row.id + '-bytes', 'disk-' + row.id + '-inode');
          alert('挂载点不存在、设备已变更或无法读取。');
          continue;
        }
        const percent = round((100 * mount.usage[0]) / mount.usage[1]);
        if (percent >= row.threshold) alert('空间使用率达到 ' + percent + '%。');
        if (mount.inodes) {
          const ratio = round((100 * mount.inodes[0]) / mount.inodes[1]);
          if (ratio >= row.inode) alert('inode 使用率达到 ' + ratio + '%。');
        } else missing.push('disk-' + row.id + '-inode');
      } else {
        const alert = (detail) =>
          result.push({
            key: 'network-' + row.id + '-' + (detail.startsWith('未') ? 'absent' : 'bytes'),
            topic: '流量',
            detail: row.target + ' ' + detail,
            link: 'network',
          });
        if (!sample.netTotals?.[row.target]?.every(Number.isFinite)) {
          missing.push('network-' + row.id + '-bytes');
          alert('未检测到被监测的网卡。');
        } else if (row.percent >= row.threshold)
          alert('已使用' + (row.cycle === 'month' ? '本月' : '今日') + '额度的 ' + row.percent + '%。');
      }
    }
    if (this.error) result.push({ topic: '用量', detail: '用量记录未能写入磁盘。', link: 'network' });
    return result;
  }
}
