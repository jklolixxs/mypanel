import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { Store } from '../lib/base.mjs';
import { Sites } from '../lib/sites.mjs';

// Entirely local synthetic logs. No Caddy process, sockets or HTTP requests.
const root = fs.mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), '.analytics-'));
const store = new Store(join(root, 'state'));
const a = { id: 'a'.repeat(24), name: 'landing', domains: ['landing.test'], targets: [], active: true };
const b = { id: 'b'.repeat(24), name: 'docs', domains: ['docs.test'], targets: [], active: false };
const open = () => new Sites(root, store, {}, {});
let web = open();
const log = (site) => join(web.gateway, site.id + '.json');
const snapshot = (site) => join(root, 'analytics', site.id + '.json');
const query = (minutes = 60, id = a.id) => web.sites('analytics', { id, minutes });
const realNow = Date.now;
let now = Date.UTC(2026, 11, 16, 12, 0, 8);
const row = (status = 200, ms = 20, age = 1000, size = 5) =>
  JSON.stringify({
    ts: (now - age) / 1000,
    status,
    duration: ms === null ? null : ms / 1000,
    size,
    request: { method: 'GET', uri: '/synthetic-only', host: '仅用于测试' },
  }) + '\n';
function check(stats, count, errors) {
  assert.equal(stats.points.length, 60);
  assert.equal(stats.points.at(-1).at, stats.at);
  assert.equal(stats.total.n, count);
  assert.equal(stats.total.errors, errors);
  assert.equal(
    stats.rows.reduce((n, r) => n + r.n, 0),
    count
  );
  assert.equal(
    stats.statuses.reduce((n, r) => n + r.n, 0),
    count
  );
  assert.equal(
    stats.codes.reduce((n, k) => n + k, 0),
    count
  );
  assert.equal(
    stats.latency.reduce((n, r) => n + r.n, 0),
    stats.total.timed
  );
  for (const [i, n] of [count, errors].entries()) {
    assert.equal(
      stats.points.reduce((n, p) => n + p.web['*'][i], 0),
      n
    );
  }
  assert.equal(
    stats.points.reduce((n, p) => n + p.bytes, 0),
    stats.total.bytes
  );
  assert.ok(!JSON.stringify(stats).includes('synthetic-only'));
}
try {
  Date.now = () => now;
  check(await query(60, ''), 0, 0);
  store.set('sites', [a, b]);
  fs.writeFileSync(log(b), '');
  const initial = await query(60, '');
  assert.equal(initial.rows.length, 2);
  assert.equal(initial.rows[1].unavailable, false);
  assert.equal(initial.total.p95, null);
  await assert.rejects(query(11));
  await assert.rejects(query(60, 'c'.repeat(24)));
  const first = row(200, 10).repeat(4800) + row(404, 250).repeat(100) + row(502, 1500).repeat(100);
  fs.writeFileSync(
    log(a),
    first + row(301, 1, 11 * 60000) + row(201, 1, 2 * 3600000) + row(500, 1, 26 * 3600000)
  );
  fs.writeFileSync(log(b), row(403, null) + row(204, 0.4));
  const short = await query(10);
  check(short, 5000, 200);
  assert.equal(short.list.length, 2);
  assert.equal(short.rows.length, 1);
  assert.equal(short.step, 10000);
  assert.equal(short.total.bytes, 25000);
  assert.equal(short.total.p50, 10);
  assert.equal(short.total.p95, 10);
  assert.equal(short.total.p99, 1500);
  assert.equal(short.total.ms, 44.6);
  assert.equal(short.total.slow, 100);
  assert.deepEqual(short.codes, [0, 0, 4800, 0, 100, 100]);
  assert.ok((await web.sites('logs', { id: a.id })).length <= 800);
  check(await query(), 5001, 200);
  check(await query(1440), 5002, 200);
  const all = await query(60, '');
  check(all, 5003, 201);
  assert.equal(all.total.timed, 5002);
  assert.equal(all.rows[1].ms, 0.4);
  assert.equal((await web.sites('stats', {}))[0].n, 5001);
  assert.ok(fs.statSync(snapshot(a)).size < 4096);
  assert.doesNotMatch(fs.readFileSync(snapshot(a), 'utf8'), /synthetic-only|仅用于测试|request|landing/);
  console.log(
    'PASS complete logs, scoped windows, status codes, latency, chart and compact private snapshots'
  );

  const partial = Buffer.from(row(503, 52)),
    split = partial.indexOf(Buffer.from('仅')) + 1;
  fs.appendFileSync(log(a), partial.subarray(0, split));
  check(await query(), 5001, 200);
  web = open();
  check(await query(), 5001, 200);
  fs.appendFileSync(log(a), partial.subarray(split));
  await Promise.all(Array.from({ length: 5 }, async () => check(await query(), 5002, 201)));
  fs.appendFileSync(log(a), 'null\n{broken\n{}\n{"ts":0}\n' + 'x'.repeat(70000));
  assert.ok((await query()).rows[0].invalid);
  for (const input of [{ id: a.id }, {}]) {
    const logs = await web.sites('logs', input);
    assert.ok(logs.some((line) => line.name === a.name && line.status === 503));
    assert.ok(logs.every((line) => Number.isFinite(line.at) && line.at > 0));
    if (!input.id) assert.ok(logs.some((line) => line.name === b.name));
  }
  console.log('PASS invalid log records do not hide valid entries for one or all sites');
  web = open();
  fs.appendFileSync(log(a), 'junk\n' + row(201, 12));
  check(await query(), 5003, 201);
  console.log('PASS partial UTF-8 across restart, malformed lines, long records and simultaneous reads');

  const roll = (k) => join(web.gateway, a.id + '-2026-12-16T12-00-0' + k + '.000.json');
  fs.appendFileSync(log(a), row(403, 12));
  fs.renameSync(log(a), roll(1));
  fs.writeFileSync(log(a), row(200, 11));
  check(await query(), 5005, 202);
  fs.writeFileSync(roll(1) + '.gz', gzipSync(fs.readFileSync(roll(1))));
  fs.unlinkSync(roll(1));
  web = open();
  check(await query(), 5005, 202);
  fs.appendFileSync(log(a), row(500, 1001));
  fs.writeFileSync(roll(2) + '.gz', gzipSync(fs.readFileSync(log(a))));
  fs.unlinkSync(log(a));
  fs.writeFileSync(roll(3) + '.gz', gzipSync(row(404, 18) + row()));
  fs.writeFileSync(log(a), row(206, 1));
  web = open();
  check(await query(), 5009, 204);
  for (const k of [1, 2, 3]) fs.unlinkSync(roll(k) + '.gz');
  web = open();
  check(await query(), 5009, 204);
  fs.writeFileSync(log(a), row(500, 40) + row(500, 40));
  const after = await query();
  check(after, 5011, 206);
  assert.ok(after.rows[0].gap);
  fs.truncateSync(log(a));
  check(await query(), 5011, 206);
  fs.appendFileSync(log(a), row(201, 4));
  check(await query(), 5012, 206);
  console.log('PASS rotation before and after gzip, deleted archives, same-inode truncation and regrowth');

  // The compressor can be writing a new archive while the next file is live.
  const series = join(web.gateway, b.id + '.json.'),
    old = fs.readFileSync(log(b));
  fs.writeFileSync(series + '1.gz', Buffer.from([31, 139, 8]));
  fs.writeFileSync(log(b), row(302, 11));
  const during = await query(10, b.id);
  check(during, 3, 1);
  assert.ok(during.rows[0].unavailable);
  fs.writeFileSync(series + '1.gz', gzipSync(Buffer.concat([old, Buffer.from(row(400, 8))])));
  web = open();
  const complete = await query(10, b.id);
  check(complete, 4, 2);
  assert.ok(!complete.rows[0].unavailable);
  fs.renameSync(series + '1.gz', series + '2.gz');
  fs.appendFileSync(log(b), row(201, 2));
  fs.renameSync(log(b), series + '1');
  fs.writeFileSync(log(b), row(401, 3));
  check(await query(10, b.id), 6, 3);
  web = open();
  check(await query(10, b.id), 6, 3);
  console.log('PASS retry incomplete gzip without losing the new file and recognize renumbered backups');

  web.start();
  web.start();
  await web.traffic.queue;
  fs.appendFileSync(log(a), row(401, 8));
  check(await query(), 5013, 207);
  web.stop();
  fs.unlinkSync(log(a));
  web = open();
  check(await query(), 5013, 207);
  now += 2 * 3600000;
  check(await query(), 0, 0);
  check(await query(1440), 5014, 207);
  now += 24 * 3600000;
  check(await query(1440), 0, 0);
  assert.equal(JSON.parse(fs.readFileSync(snapshot(a), 'utf8')).groups.length, 0);
  fs.writeFileSync(snapshot(a), '{');
  fs.writeFileSync(log(a), row(200, 0));
  web = open();
  const recovered = await query();
  check(recovered, 1, 0);
  assert.ok(recovered.rows[0].gap);
  const edge = new Array(2)
    .fill(0)
    .map((_, i) => row(204, 2, 600000 - i))
    .join('');
  fs.appendFileSync(log(a), edge + row(404, 1, 60000 * 60 + 60000) + row(401, 2, 86400000 + 60000));
  const boundary = await query(10);
  check(boundary, 3, 0);
  assert.ok(boundary.rows[0].edge);
  now += 10000;
  check(await query(10), 1, 0);
  fs.appendFileSync(log(a), row(403, 42).repeat(80000));
  let backlog = await query(10);
  assert.ok(backlog.rows[0].pending);
  web = open();
  backlog = await query(10);
  assert.ok(!backlog.rows[0].pending);
  check(backlog, 80001, 80000);
  assert.ok(fs.statSync(snapshot(a)).size < 4096);
  console.log('PASS boundary warning, bounded backlog and continuation from a saved byte position');
  web.apply = async (rows) => store.set('sites', rows);
  await web.sites('delete', { id: a.id });
  assert.ok(!fs.existsSync(snapshot(a)));
  assert.ok(fs.existsSync(log(a)));
  console.log('PASS sampler lifecycle, compaction, expiry, corrupt snapshot recovery and site deletion');

  // Simulate an unwritable checkpoint location without changing permissions.
  const dir = join(root, 'offline'),
    blocked = join(dir, 'analytics');
  web = new Sites(dir, store, {}, {});
  fs.writeFileSync(blocked, 'temporary fixture');
  fs.writeFileSync(log(b), row(304, 0.1));
  web.start();
  await web.traffic.queue;
  fs.unlinkSync(log(b));
  const live = await query(60, b.id);
  check(live, 1, 0);
  assert.ok(live.rows[0].unsaved);
  fs.unlinkSync(blocked);
  assert.equal((await query(60, b.id)).rows[0].unsaved, false);
  web.stop();
  web = new Sites(dir, store, {}, {});
  check(await query(60, b.id), 1, 0);
  console.log('PASS background collection without page visits, live fallback and persistence recovery');
} finally {
  Date.now = realNow;
  web.stop();
  fs.rmSync(root, { force: true, recursive: true });
}
