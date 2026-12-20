import fs from 'node:fs';
import { join } from 'node:path';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import {
  text,
  number,
  match,
  one,
  ensure,
  record,
  id,
  key,
  slug,
  digest,
  logLine,
  readLines,
  mkdir,
  message,
  Notice,
} from './base.mjs';
import { parts, inside, walkStatus } from './files.mjs';
import { PrivateTransfers, partOf, saveBundle } from './bundles.mjs';
import { writeTree } from './resources.mjs';
const pack = promisify(gzip),
  unpack = promisify(gunzip);
const LABELS = {
  check: '网站可用性',
  integrity: '站点文件比对',
  snapshot: '站点文件快照',
  database: '备份数据库',
  restart: '重启容器',
  report: '主机巡检',
};
const sameTarget = (a, b) =>
  a.kind === b.kind && a.target === b.target && (a.database || '') === (b.database || '');
function checkExpected(task, expected) {
  if (expected)
    ensure(
      sameTarget(task, expected) && task.enabled === expected.enabled,
      '任务目标或启用状态已改变，请刷新并重新核对。',
      409,
    );
}
const normalize = (p) => {
  const kind = one(p.kind, Object.keys(LABELS));
  const target =
    kind === 'report'
      ? ''
      : kind === 'restart'
        ? match(p.target, /^[a-f0-9]{64}$/, '请选择容器。')
        : key(p.target);
  const cycle = one(p.cycle, ['interval', 'daily', 'weekly']);
  return {
    name: text(p.name, 60, '任务名称'),
    kind,
    target,
    cycle,
    database:
      kind === 'database' ? match(p.database, /^[a-z0-9_]{1,39}$/, '请输入库名或 Redis 逻辑库编号。') : '',
    every: cycle === 'interval' ? number(p.every, 5, 43200, '间隔分钟数') : null,
    time: cycle === 'interval' ? null : match(p.time, /^(?:[01]\d|2[0-3]):[0-5]\d$/, '时间格式为 HH:mm。'),
    day: cycle === 'weekly' ? number(p.day, 0, 6, '星期') : null,
    keep: number(p.keep || 7, 1, 90, '保留份数'),
    group: text(p.group || '默认分组', 36, '分组'),
  };
};
export function nextTime(task, now = Date.now()) {
  if (task.cycle === 'interval') return now + task.every * 60000;
  const t = new Date(now);
  const [h, m] = task.time.split(':').map(Number);
  // Resolve the requested wall time on the target date, including across DST boundaries.
  const at = (days) => +new Date(t.getFullYear(), t.getMonth(), t.getDate() + days, h, m);
  const weekly = task.cycle === 'weekly';
  const days = weekly ? (task.day - t.getDay() + 7) % 7 : 0;
  const next = at(days);
  return next > now ? next : at(days + (weekly ? 7 : 1));
}
export class Tasks {
  constructor(manager) {
    this.m = manager;
    this.store = manager.store;
    this.dir = mkdir(join(manager.dir, 'snapshots'));
    this.uploads = new PrivateTransfers(manager.dir, ['snapshot']);
    this.log = join(manager.dir, 'tasks.ndjson');
    this.running = new Set();
  }
  start() {
    this.timer = setInterval(() => this.tick().catch(() => {}), 30000);
    this.timer.unref();
  }
  stop() {
    clearInterval(this.timer);
    this.uploads.close();
  }
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const task of this.store.get('tasks')) {
        if (task.enabled && task.next <= Date.now() && !this.running.has(task.id))
          await this.execute(task.id, false, task).catch(() => {});
      }
    } finally {
      this.ticking = false;
    }
  }
  async targets(tasks) {
    // Read each needed inventory once. A failed lookup must not look like a deletion.
    const kinds = new Set(tasks.map((x) => x.kind));
    const index = async (needed, load) => {
      if (!needed) return null;
      try {
        return new Map((await load()).map((x) => [x.id, x]));
      } catch {
        return null;
      }
    };
    const [sites, databases, containers] = await Promise.all([
      index(
        ['check', 'snapshot', 'integrity'].some((k) => kinds.has(k)),
        () => this.m.web.list(),
      ),
      index(kinds.has('database'), async () => (await this.m.call('docker', 'db.list', {})).rows),
      index(kinds.has('restart'), () => this.m.call('docker', 'containers', {})),
    ]);
    return tasks.map(({ kind, target }) => {
      if (kind === 'report') return { targetName: '本机', targetStatus: 'ready' };
      const list = kind === 'restart' ? containers : kind === 'database' ? databases : sites;
      if (!list) return { targetName: '', targetStatus: 'unavailable' };
      const row = list.get(target);
      if (
        !row ||
        (kind === 'database' && row.state === 'missing') ||
        (['snapshot', 'integrity'].includes(kind) && row.type !== 'static')
      )
        return { targetName: '', targetStatus: 'missing' };
      return { targetName: row.name, targetStatus: 'ready' };
    });
  }
  async requireTarget(task) {
    const [target] = await this.targets([task]);
    ensure(target.targetStatus !== 'unavailable', '无法核对执行目标，请检查服务状态后重试。', 503);
    ensure(target.targetStatus === 'ready', '执行目标已失效，请编辑任务并重新选择。', 409);
    return target.targetName;
  }
  async decode(data) {
    let values;
    try {
      values = JSON.parse(await unpack(data, { maxOutputLength: 50331648 }));
    } catch {
      throw new Notice('请使用由 mypanel 导出的有效快照（.json.gz）。');
    }
    ensure(Array.isArray(values) && values.length <= 3000, '快照文件条数无效。');
    const files = [],
      seen = new Set();
    let total = 0;
    for (const entry of values) {
      ensure(Array.isArray(entry) && entry.length === 2, '快照格式无效。');
      const [name, encoded] = entry;
      const names = parts(name);
      ensure(names.length && names.join('/') === name && !seen.has(name), '文件名异常或有重复。');
      seen.add(name);
      ensure(typeof encoded === 'string' && encoded.length <= 5592408, '快照的单文件上限为 4 MiB。');
      const data = Buffer.from(encoded, 'base64');
      ensure(data.length <= 4194304 && data.toString('base64') === encoded, '文件内容无效。');
      total += data.length;
      ensure(total <= 33554432, '解压后的文件总量超过 32 MiB。');
      files.push({ name, data });
    }
    for (const name of seen) {
      let prefix = '';
      for (const part of parts(name).slice(0, -1)) {
        prefix += (prefix ? '/' : '') + part;
        ensure(!seen.has(prefix), '快照包含同名文件和目录。');
      }
    }
    return files;
  }
  async snapshots(op, p) {
    if (op === 'upload') return this.uploads.handle(p);
    return this.store.lock('web', async () => {
      const rows = this.store.get('snapshots');
      if (op === 'list') return rows;
      if (op === 'import') {
        const source = slug(p.name);
        const data = this.uploads.take(p, 'snapshot');
        if (p.sha) ensure(digest(data) === p.sha.toLowerCase(), '快照摘要不一致，未导入。');
        const files = await this.decode(data);
        const entry = {
          id: id(),
          source,
          imported: true,
          site: null,
          at: Date.now(),
          count: files.length,
          size: data.length,
          sha: digest(data),
        };
        saveBundle(join(this.dir, entry.id), data, () => this.store.set('snapshots', [entry, ...rows]));
        return entry;
      }
      if (op === 'create') {
        const site = record(this.m.web.list(), p.id);
        ensure(site.type === 'static', '请选择静态站点。');
        const source = inside(this.m.files.root, 'sites/' + site.name, { folder: true });
        const files = Object.keys(walkStatus(source)).map((name) => [
          name.slice(1),
          fs.readFileSync(inside(source, name), 'base64'),
        ]);
        const data = await pack(JSON.stringify(files)),
          entry = {
            id: id(),
            source: site.name,
            site: site.id,
            at: Date.now(),
            count: files.length,
            size: data.length,
            sha: digest(data),
          };
        saveBundle(join(this.dir, entry.id), data, () => this.store.set('snapshots', [entry, ...rows]));
        return entry;
      }
      const item = record(rows, p.id),
        path = join(this.dir, item.id);
      if (op === 'delete') {
        this.store.set(
          'snapshots',
          rows.filter((x) => x !== item),
        );
        fs.rmSync(path, { force: true });
        return {};
      }
      if (op === 'download' && p.offset !== undefined) return partOf(path, item.size, p.offset);
      const data = fs.readFileSync(path);
      ensure(digest(data) === item.sha, '快照校验失败。');
      if (op === 'download') {
        ensure(data.length < 4194304, '大于 4 MiB 的快照请从服务器取回。');
        return data.toString('base64');
      }
      ensure(op === 'restore', '快照操作不可用。');
      const dest = 'uploads/' + slug(p.name),
        out = inside(this.m.files.root, dest, { newFile: true });
      const files = await this.decode(data);
      if (files.length) writeTree(out, files);
      else mkdir(out);
      return { dest };
    });
  }

  // Observations belong to the exact scheduled check and site. The generic
  // operation log is independently rotated so a busy server can't hide samples.
  probeKey(task) {
    return 'probes-' + key(task.id);
  }
  probeHistory(task, at) {
    const log = this.store.get(this.probeKey(task), {});
    if (log.site !== task.target) return [];
    ensure(Array.isArray(log.samples), '无法读取探测记录。', 503);
    return log.samples.filter((s) => s.at > at - 86400000 && s.at <= at);
  }
  saveProbe(task, result) {
    const { at, ok, manual, detail, probe } = result;
    const samples = this.probeHistory(task, at);
    samples.push({ at, ok, manual, detail, ...probe });
    this.store.set(this.probeKey(task), { site: task.target, samples: samples.slice(-720) });
  }
  dropProbes(task) {
    if (task.kind !== 'check') return;
    try {
      fs.rmSync(this.store.file(this.probeKey(task)), { force: true });
    } catch {
      this.m.audit('tasks.samples', false, 'task');
    }
  }
  availability(tasks, p) {
    const at = Date.now();
    const checks = tasks.filter((t) => t.kind === 'check');
    if (p.id) {
      const t = record(checks, p.id);
      checkExpected(t, p.expected);
      return { at, samples: this.probeHistory(t, at).reverse() };
    }
    const sites = new Map(this.m.web.list().map((s) => [s.id, s]));
    const rows = checks.map((t) => {
      const site = sites.get(t.target);
      const row = {
        id: t.id,
        name: t.name,
        kind: t.kind,
        target: t.target,
        enabled: t.enabled,
        cycle: t.cycle,
        every: t.every,
        next: t.next,
        running: this.running.has(t.id),
        site: site?.name,
        domain: site?.domains?.[0],
        active: !!site?.active,
      };
      let records;
      try {
        records = this.probeHistory(t, at);
      } catch {
        return { ...row, unreadable: true };
      }
      const hours = Array.from({ length: 24 }, () => [0, 0]);
      const latency = [];
      let failures = 0;
      for (const s of records) {
        const bucket = hours[23 - Math.floor((at - s.at) / 3600000)];
        bucket[0]++;
        if (!s.ok) {
          failures++;
          bucket[1]++;
        }
        if (Number.isFinite(s.httpMs)) latency.push(s.httpMs);
      }
      latency.sort((a, b) => a - b);
      const p95 = latency.length ? latency[Math.ceil(latency.length * 0.95) - 1] : null;
      const last = records.at(-1);
      return { ...row, hours, p95, last, n: records.length, failures, capped: records.length === 720 };
    });
    return { at, rows };
  }
  async execute(ref, manual, expected) {
    const rows = this.store.get('tasks'),
      task = record(rows, ref);
    // Another task may have been running while this one was edited or paused.
    if (!manual && (!task.enabled || task.next > Date.now())) return;
    checkExpected(task, expected);
    ensure(!this.running.has(ref), '任务正在运行。', 409);
    this.running.add(ref);
    const at = Date.now();
    const result = {
      task: ref,
      name: task.name,
      kind: task.kind,
      target: task.target,
      database: task.database,
      manual,
      at,
      ok: false,
    };
    try {
      if (!manual || task.kind !== 'check' || task.next <= at) task.next = nextTime(task);
      this.store.set('tasks', rows);
      const input = { id: task.target };
      result.targetName = await this.requireTarget(task);
      let detail;
      if (task.kind === 'check') {
        result.probe = {};
        detail = await this.m.checkSite(task.target, result.probe);
      }
      if (task.kind === 'integrity') {
        const changed = await this.m.web.handle('sites', 'integrity', input);
        ensure(!changed.length, '发现 ' + changed.length + ' 个文件变化。');
        detail = '文件与基线一致';
      }
      if (task.kind === 'snapshot') {
        const b = await this.snapshots('create', input);
        result.artifact = b.id;
        detail = '已存储 ' + b.count + ' 个文件';
      }
      if (task.kind === 'database') {
        const b = await this.m.call('docker', 'db.backup', { ...input, name: task.database });
        result.artifact = b.id;
        detail = '备份大小 ' + b.size + ' B';
      }
      if (task.kind === 'restart') {
        await this.m.call('docker', 'activity', { ...input, action: 'restart' });
        detail = '容器已重启';
      }
      if (task.kind === 'report') {
        const report = await this.m.report();
        detail = report.lines.join(' / ');
      }
      if (result.artifact) {
        const updated = record(this.store.get('tasks'), ref),
          prev = updated.artifacts || [];
        // The user may have removed a recent copy since the last run.
        const copies = [result.artifact];
        if (prev.length) {
          // If inventory or pruning fails, retry with the newly created copy next time.
          result.kept = [result.artifact, ...prev];
          const inventory = task.kind === 'snapshot'
            ? this.store.get('snapshots')
            : await this.m.call('docker', 'db.backups', {});
          const available = new Set(inventory.map((x) => x.id));
          if (!available.has(result.artifact)) {
            result.kept = prev;
            throw new Notice('新备份已不在清单中，未清理旧副本。');
          }
          copies.push(...prev.filter((b) => available.has(b)));
          result.kept = copies;
        }
        for (const b of copies.slice(task.keep)) {
          if (task.kind === 'snapshot') await this.snapshots('delete', { id: b });
          else await this.m.call('docker', 'db.deleteBackup', { backup: b });
        }
        result.kept = copies.slice(0, task.keep);
      }
      result.ok = true;
      result.detail = detail;
    } catch (e) {
      result.detail = message(e);
    } finally {
      this.running.delete(ref);
      result.ms = Date.now() - at;
      const current = this.store.get('tasks'),
        item = current.find((x) => x.id === ref);
      if (item) {
        if (result.kept) item.artifacts = result.kept;
        if (task.kind === 'check' && sameTarget(item, task)) {
          try {
            this.saveProbe(task, result);
          } catch {
            this.m.audit('tasks.samples', false, 'task');
          }
        }
        item.last = { at, ok: result.ok };
        this.store.set('tasks', current);
      }
      logLine(this.log, result);
      this.m.audit('tasks.execute', result.ok, 'task');
    }
    if (!result.ok) throw new Notice(result.detail, 422);
    return result;
  }
  async handle(op, p) {
    let rows = this.store.get('tasks');
    if (op === 'list') {
      const targets = await this.targets(rows);
      return {
        rows: rows.map((x, i) => ({ ...x, ...targets[i], running: this.running.has(x.id) })),
        types: LABELS,
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
    }
    if (op === 'availability') return this.availability(rows, p);
    if (op === 'logs') return readLines(this.log).filter((x) => !p.id || x.task === p.id);
    if (op === 'save') {
      const definition = normalize(p);
      await this.requireTarget(definition);
      // Fetch fresh state after asynchronous lookups so other edits and run results survive.
      rows = this.store.get('tasks');
      const before = p.id ? record(rows, p.id) : null;
      if (before) checkExpected(before, p.expected);
      ensure(!this.running.has(p.id), '请等待任务结束。');
      const item = { id: before?.id || id(), ...definition, enabled: before?.enabled ?? true };
      if (before && sameTarget(item, before)) {
        item.artifacts = before.artifacts;
        item.last = before.last;
      }
      if (p.singleCheck === true && item.kind === 'check')
        ensure(
          !rows.some((x) => x.kind === 'check' && x.target === item.target && x.id !== item.id),
          '该网站已配置检查任务，请刷新后查看。',
          409,
        );
      item.next = nextTime(item);
      this.store.set('tasks', before ? rows.map((x) => (x === before ? item : x)) : [item, ...rows]);
      if (before && !sameTarget(item, before)) this.dropProbes(before);
      return item;
    }
    if (op === 'import') {
      ensure(Array.isArray(p.items) && p.items.length <= 50, '一次最多导入 50 条任务。');
      const batch = p.items.map((s) => ({ ...normalize(s), id: id(), enabled: false, next: 0 }));
      this.store.set('tasks', [...batch, ...rows]);
      return {};
    }
    let item = record(rows, p.id);
    checkExpected(item, p.expected);
    ensure(!this.running.has(item.id), '任务正在运行。');
    if (op === 'run') return this.execute(item.id, true, item);
    if (op === 'toggle') {
      if (!item.enabled) {
        await this.requireTarget(item);
        rows = this.store.get('tasks');
        const latest = record(rows, p.id);
        checkExpected(latest, item);
        ensure(!this.running.has(latest.id), '任务正在运行。');
        item = latest;
      }
      item.enabled = !item.enabled;
      item.next = nextTime(item);
      this.store.set('tasks', rows);
      return item;
    }
    if (op === 'delete') {
      this.store.set(
        'tasks',
        rows.filter((x) => x !== item),
      );
      this.dropProbes(item);
      return {};
    }
    throw new Notice('未知任务操作。');
  }
}
