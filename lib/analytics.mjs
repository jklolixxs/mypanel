import fs from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { atomic, digest, key, mkdir, one, record } from './base.mjs';

const second = 1000,
  minute = 60000,
  hour = 60 * minute,
  day = 24 * hour,
  MiB = 1024 * 1024;
const snapshotLimit = 2 * MiB,
  readLimit = 8 * MiB,
  lineLimit = 65536;
const floor = (t, step) => Math.floor(t / step) * step;
const add = (map, k, n = 1) => map.set(k, (map.get(k) || 0) + n);
const group = () => ({
  n: 0,
  bytes: 0,
  us: 0,
  timed: 0,
  max: 0,
  first: Infinity,
  last: 0,
  status: new Map(),
  latency: new Map(),
});
function merge(to, from) {
  for (const k of ['n', 'bytes', 'us', 'timed']) to[k] += from[k];
  to.max = Math.max(to.max, from.max);
  to.first = Math.min(to.first, from.first);
  to.last = Math.max(to.last, from.last);
  for (const [k, n] of from.status) add(to.status, k, n);
  for (const [k, n] of from.latency) add(to.latency, k, n);
}
// Sparse upper bounds in milliseconds. Two significant digits above 100 ms.
function bound(ms) {
  if (ms <= 100) return ms;
  const width = 10 ** (Math.floor(Math.log10(ms)) - 1);
  return Math.ceil(ms / width) * width;
}
function observe(state, line, now) {
  let log;
  try {
    log = JSON.parse(line);
  } catch {
    state.invalid = now;
    return;
  }
  if (!Number.isFinite(log?.ts) || log.ts <= 0) {
    state.invalid = now;
    return;
  }
  const at = Math.floor(log.ts * second);
  if (at <= now - day) return;
  if (at > now) {
    state.invalid = now;
    return;
  }
  const start = floor(at, at >= floor(now - hour, minute) ? 10000 : minute);
  let g = state.groups.get(start);
  if (!g) {
    g = group();
    state.groups.set(start, g);
  }
  g.n++;
  g.first = Math.min(at, g.first);
  g.last = Math.max(at, g.last);
  add(g.status, Number.isInteger(log.status) && log.status >= 100 && log.status < 600 ? log.status : 0);
  if (Number.isSafeInteger(log.size) && log.size >= 0) g.bytes += log.size;
  if (Number.isFinite(log.duration) && log.duration >= 0 && log.duration <= 86400) {
    const us = Math.round(log.duration * 1e6);
    g.timed++;
    g.us += us;
    g.max = Math.max(g.max, us);
    add(g.latency, bound(Math.ceil(us / 1000)));
  }
}
// A single copy of each observation. Fold old 10 s groups into minute groups.
function compact(state, now) {
  if (state.minute === floor(now, minute)) return;
  state.minute = floor(now, minute);
  for (const [start, g] of state.groups) {
    if (g.last <= now - day) {
      state.groups.delete(start);
      state.dirty = true;
      continue;
    }
    if (start % minute && start < state.minute - hour) {
      const t = floor(start, minute),
        to = state.groups.get(t);
      if (to) merge(to, g);
      else state.groups.set(t, g);
      state.groups.delete(start);
      state.dirty = true;
    }
  }
}
function summary(g) {
  const times = [...g.latency].sort((a, b) => a[0] - b[0]);
  const percentile = (f) => {
    let rank = Math.ceil(g.timed * f);
    for (const [upper, n] of times) if ((rank -= n) <= 0) return Math.min(upper, Math.ceil(g.max / 1000));
    return null;
  };
  const codes = Array(6).fill(0);
  for (const [status, n] of g.status) codes[Math.floor(status / 100)] += n;
  return {
    n: g.n,
    bytes: g.bytes,
    errors: codes[4] + codes[5],
    codes,
    timed: g.timed,
    ms: g.timed ? Math.round(g.us / g.timed / 10) / 100 : null,
    max: g.timed ? g.max / 1000 : null,
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    slow: times.reduce((sum, [upper, n]) => sum + (upper > 1000 ? n : 0), 0),
  };
}
function report(all, mins, at) {
  const step = mins * second,
    base = at - 60 * step,
    total = group();
  const bins = Array.from({ length: 60 }, group),
    rows = [];
  function site({ id, name, domains }, state) {
    const g = group();
    let overlap = 0;
    for (const item of state.groups.values()) {
      if (item.last <= base || item.first > at) continue;
      if (item.first <= base) overlap = Math.max(overlap, Math.ceil((base - item.first + 1) / 1000));
      merge(g, item);
      merge(bins[Math.min(59, Math.ceil((item.last - base) / step) - 1)], item);
    }
    merge(total, g);
    rows.push({
      id,
      name,
      domain: domains[0],
      ...summary(g),
      edge: overlap > 0,
      overlap,
      first: g.first === Infinity ? null : g.first,
      last: g.last || null,
      gap: state.gap > base || state.retired.some((c) => c.at > base),
      invalid: state.invalid > base,
      unavailable: !!state.unavailable,
      pending: !!state.pending,
      unsaved: !!state.unsaved,
    });
  }
  function finish() {
    const points = bins.map((g, i) => {
      const { n, errors, bytes, ms, p95 } = summary(g);
      return { at: base + (i + 1) * step, web: { '*': [n, errors] }, bytes, ms, p95 };
    });
    const statuses = [...total.status]
      .map(([status, n]) => ({ status, n }))
      .sort((a, b) => b.n - a.n || a.status - b.status);
    const latency = [10, 50, 100, 250, 500, 1000, null].map((max) => ({ max, n: 0 }));
    for (const [ms, n] of total.latency) latency.find((x) => x.max === null || ms <= x.max).n += n;
    const result = summary(total);
    return {
      at,
      step,
      list: all.map(({ id, name }) => ({ id, name })),
      rows,
      points,
      codes: result.codes,
      total: result,
      statuses,
      latency,
    };
  }
  return { site, finish };
}

// Caddy rolls <id>.json to <id>-YYYY-MM-DDTHH-MM-SS.mmm.json[.gz].
// Prefer the original until compression has completed. Never read another site's log.
function archives(gateway) {
  const files = new Map();
  for (const name of fs.readdirSync(gateway)) {
    const match = /^([a-f0-9]{24})(?:-[\dT_.+-]{10,40}\.json|\.json\.\d{1,3})(\.gz)?$/.exec(name);
    if (!match) continue;
    const id = match[1],
      base = name.replace(/\.gz$/, '');
    if (!files.has(id)) files.set(id, new Map());
    if (!match[2] || !files.get(id).has(base)) files.get(id).set(base, name);
  }
  return files;
}
function block(fd, offset, len) {
  const data = Buffer.allocUnsafe(len);
  for (let read = 0; read < len;) {
    const n = fs.readSync(fd, data, read, len - read, offset + read);
    if (!n) throw Error('log changed');
    read += n;
  }
  return data;
}
// Check the consumed prefix even if the inode is reused or the log was
// truncated and grew past the old offset between two reads.
function fingerprint(read, offset) {
  const n = Math.min(128, offset);
  return digest(Buffer.concat([read(0, n), read(offset - n, n)]));
}
async function consume(state, buffer, now, skip) {
  let pos = 0,
    lastYield = 0;
  for (;;) {
    const end = buffer.indexOf(10, pos);
    if (end < 0) break;
    if (skip || end - pos > lineLimit) state.invalid = now;
    else if (end > pos) observe(state, buffer.toString('utf8', pos, end), now);
    pos = end + 1;
    skip = false;
    if (pos - lastYield >= 131072) {
      lastYield = pos;
      await yieldTurn();
    }
  }
  // Retry a partial UTF-8 line from disk, never persist raw request fields.
  if (skip || buffer.length - pos > lineLimit) {
    pos = buffer.length;
    skip = true;
    state.invalid = now;
  }
  return { pos, skip };
}
async function scanFile(state, file, archive) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) {
    if (archive) throw Error('rolling');
    return;
  }
  if (!stat.isFile()) throw Error('invalid log');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let data,
    identity,
    offset = 0,
    skip = false,
    signature,
    matched,
    size;
  try {
    const info = fs.fstatSync(fd, { bigint: true });
    identity = info.dev + '-' + info.ino;
    size = Number(info.size);
    const gzip = file.endsWith('.gz');
    let read = (pos, len) => block(fd, pos, len);
    if (archive && size > readLimit) throw Error('archive size');
    if (gzip) {
      const raw = gunzipSync(read(0, size), { maxOutputLength: readLimit });
      size = raw.length;
      read = (pos, len) => raw.subarray(pos, pos + len);
    }
    // Numbered backups can move from .1 to .2 while .1 is reused. Caddy's
    // timestamped names are immutable and already checked before opening.
    if (archive && /\.json\.\d+$/.test(archive)) {
      archive = 'rotated-' + size + '-' + fingerprint(read, size);
      if (state.done.includes(archive)) return;
    }
    for (const c of archive ? [...state.retired, state.cursor] : [state.cursor]) {
      if (
        c &&
        (archive || c.identity === identity) &&
        size >= c.offset &&
        fingerprint(read, c.offset) === c.signature
      ) {
        matched = c;
        offset = c.offset;
        skip = c.skip;
        break;
      }
    }
    if (!archive && matched && offset === size) {
      state.pending = false;
      return;
    }
    if (!archive && !size && !state.cursor) return;
    data = read(offset, Math.min(size - offset, readLimit));
    // Anchor exactly where parsing will stop. The file can rotate while we yield.
    const last = data.lastIndexOf(10) + 1;
    const consumed = data.length - last > lineLimit || (!last && skip) ? data.length : last;
    if (!archive && matched && !consumed) {
      state.pending = false;
      return;
    }
    signature = fingerprint(read, offset + consumed);
  } finally {
    fs.closeSync(fd);
  }
  const now = Date.now(),
    result = await consume(state, data, now, skip);
  if (archive) {
    if (matched === state.cursor) state.cursor = null;
    else if (matched) state.retired = state.retired.filter((c) => c !== matched);
    if (result.pos < data.length) state.invalid = now;
    state.done.push(archive);
    state.done = state.done.slice(-12);
    state.rotated = true;
  } else {
    if (state.cursor && !matched) {
      state.retired.push({ ...state.cursor, at: now });
      if (state.retired.length > 4) {
        state.retired.shift();
        state.gap = now;
      }
    }
    state.cursor = { identity, offset: offset + result.pos, skip: result.skip, signature };
    state.pending = offset + data.length < size;
  }
  state.dirty = true;
}

// Keep cursors and counters in a single atomic checkpoint. Rotated files can
// disappear after ingestion, so an offset without its counters is insufficient.
function load(file) {
  const fresh = { groups: new Map(), cursor: null, retired: [], done: [], weight: 0 };
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return fresh;
    if (!stat.isFile() || stat.size > snapshotLimit) throw Error();
    const { version, groups, cursor, retired, done, gap, invalid } = JSON.parse(
      fs.readFileSync(file, 'utf8')
    );
    if (
      version !== 1 ||
      !Array.isArray(groups) ||
      !Array.isArray(retired) ||
      retired.length > 4 ||
      !Array.isArray(done) ||
      done.length > 12 ||
      !done.every((name) => typeof name === 'string')
    )
      throw Error();
    const map = new Map(groups);
    for (const [t, g] of map) {
      if (
        !Number.isSafeInteger(t) ||
        !['first', 'last', 'n', 'bytes', 'us', 'timed', 'max'].every(
          (k) => Number.isFinite(g[k]) && g[k] >= 0
        )
      )
        throw Error();
      if (g.first > g.last || g.timed > g.n) throw Error();
      for (const field of ['status', 'latency']) {
        g[field] = new Map(g[field]);
        let count = 0;
        for (const [k, n] of g[field]) {
          if (!Number.isSafeInteger(k) || k < 0 || !Number.isSafeInteger(n) || n <= 0) throw Error();
          if (field === 'status' && k !== 0 && (k < 100 || k >= 600)) throw Error();
          count += n;
        }
        if (count !== (field === 'status' ? g.n : g.timed)) throw Error();
      }
    }
    if (!retired.every((c) => Number.isSafeInteger(c?.at))) throw Error();
    for (const c of [...retired, cursor])
      if (c && (!Number.isSafeInteger(c.offset) || c.offset < 0 || typeof c.signature !== 'string'))
        throw Error();
    return { ...fresh, groups: map, cursor, retired, done, gap, invalid };
  } catch {
    return { ...fresh, gap: Date.now(), dirty: true };
  }
}
function save(state, file) {
  if (!state.dirty || state.reading) return;
  try {
    const { groups, cursor, retired, done, gap, invalid } = state;
    const json = JSON.stringify({ version: 1, groups, cursor, retired, done, gap, invalid }, (_, v) =>
      v instanceof Map ? [...v] : v
    );
    if (Buffer.byteLength(json) > snapshotLimit) throw Error();
    atomic(file, json);
    state.dirty = false;
    state.rotated = false;
    state.unsaved = false;
    state.saved = Date.now();
  } catch {
    state.unsaved = true;
  }
}
function weigh(state) {
  // Bound both the number of active sites in memory and sparse histogram entries.
  const cost = (g) => 12 + g.status.size + g.latency.size;
  let weight = 16;
  for (const g of state.groups.values()) weight += cost(g);
  // Under heavy load consolidate older minutes into the day chart's 24 min
  // intervals before dropping data. Keep the full resolution of the last hour.
  if (weight > 140000) {
    const step = 24 * minute,
      until = floor(Date.now() - hour, step);
    for (const [start, g] of state.groups) {
      if (start >= until || start % step === 0) continue;
      const t = floor(start, step),
        to = state.groups.get(t);
      if (to) {
        weight -= cost(to) + cost(g);
        merge(to, g);
        weight += cost(to);
      } else state.groups.set(t, g);
      state.groups.delete(start);
      state.dirty = true;
    }
  }
  if (weight > 140000) {
    for (const t of [...state.groups.keys()].sort((a, b) => a - b)) {
      weight -= cost(state.groups.get(t));
      state.groups.delete(t);
      state.gap = Date.now();
      if (weight < 130000) break;
    }
  }
  return weight;
}
export class SiteAnalytics {
  constructor(dir, gateway, list) {
    this.dir = join(dir, 'analytics');
    this.gateway = gateway;
    this.list = list;
    this.cache = new Map();
    this.weight = 0;
    this.queue = Promise.resolve();
  }
  file(id) {
    return join(this.dir, key(id) + '.json');
  }
  enqueue(fn) {
    const job = this.queue.then(fn);
    this.queue = job.catch(() => {});
    return job;
  }
  start() {
    if (this.timer) return;
    const tick = () => {
      if (this.running) return;
      this.running = true;
      this.enqueue(() => this.collect(this.list()))
        .catch(() => {})
        .finally(() => {
          this.running = false;
        });
    };
    this.timer = setInterval(tick, 5000);
    this.timer.unref();
    tick();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = null;
    for (const [id, state] of this.cache) save(state, this.file(id));
  }
  remove(id) {
    return this.enqueue(() => {
      this.weight -= this.cache.get(id)?.weight || 0;
      this.cache.delete(id);
      try {
        fs.rmSync(this.file(id), { force: true });
      } catch {}
    });
  }
  query(p = {}) {
    const mins = one(Number(p.minutes ?? 60), [10, 60, 1440], '统计时段');
    return this.enqueue(async () => {
      const all = this.list(),
        sites = p.id ? [record(all, p.id)] : all;
      const view = report(all, mins, Date.now());
      await this.collect(sites, view);
      return view.finish();
    });
  }
  async collect(sites, view) {
    if (!sites.length) return;
    try {
      mkdir(this.dir);
    } catch {} // Keep live counters available if the disk is full.
    let files;
    try {
      files = archives(this.gateway);
    } catch {}
    for (const site of sites) {
      const id = key(site.id),
        file = this.file(id),
        state = this.cache.get(id) || load(file);
      this.cache.delete(id);
      this.weight -= state.weight;
      state.unavailable = !files;
      state.reading = true;
      try {
        const rolled = files?.get(id) || new Map(),
          names = [...rolled.keys()].sort((a, b) => {
            const left = Number(a.split('.json.')[1]),
              right = Number(b.split('.json.')[1]);
            return right - left || a.localeCompare(b);
          });
        if (names.length > 4) state.gap = Date.now();
        for (const name of names.slice(-4)) {
          if (state.done.includes(name)) continue;
          try {
            await scanFile(state, join(this.gateway, rolled.get(name)), name);
          } catch {
            state.unavailable = true;
          }
        }
        await scanFile(state, join(this.gateway, id + '.json'), false);
      } catch {
        state.unavailable = true;
      } finally {
        state.reading = false;
      }
      const now = Date.now();
      compact(state, now);
      state.retired = state.retired.filter((c) => c.at > now - day);
      state.weight = weigh(state);
      this.weight += state.weight;
      this.cache.set(id, state);
      if (!this.timer || state.rotated || !state.saved || now - state.saved >= 30000) save(state, file);
      view?.site(site, state);
      while (this.weight > 350000 || this.cache.size > 512) {
        const [old, entry] = this.cache.entries().next().value;
        save(entry, this.file(old));
        this.weight -= entry.weight;
        this.cache.delete(old);
      }
      if (sites.length > 1) await yieldTurn();
    }
  }
}
