// Real local requests to fixed loopback only. No network service is required.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { id } from '../lib/base.mjs';
import { Manager } from '../lib/manage.mjs';

const root = mkdtempSync(join(tmpdir(), 'mypanel-availability-'));
const calls = [];
let response = 200;
const server = createServer((req, res) => {
  calls.push([req.method, req.url, req.headers.host]);
  res.writeHead(response, response === 302 ? { Location: '/other' } : {}).end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const site = {
  id: id(),
  type: 'static',
  name: 'sample',
  domains: ['demo.test'],
  active: true,
  port: server.address().port,
  tls: 'off',
};
const other = { ...site, id: id(), name: 'other', domains: ['other.test'] };
const manager = new Manager(
  { host: 'admin.test', port: 53461, x509: { validTo: new Date(Date.now() + 86400000 * 300).toISOString() } },
  { dir: root },
);
const op = (op, input = {}, elevated = true) => manager.dispatch({ op, input }, { elevated, owner: 'local' });
const tasks = manager.tasks;
const definition = {
  kind: 'check',
  target: site.id,
  name: 'Sample health',
  cycle: 'interval',
  every: 5,
  singleCheck: true,
};
try {
  manager.store.set('sites', [site, other]);
  const t = await op('tasks.save', definition);
  await assert.rejects(op('tasks.save', definition), (e) => e.status === 409);
  await assert.rejects(op('tasks.run', { id: t.id }, false), (e) => e.status === 428);
  const ref = { id: t.id, expected: t };
  const summary = async () => (await op('tasks.availability', {}, false)).rows[0];
  assert.equal((await summary()).n, 0);
  for (const status of [200, 302, 503]) {
    response = status;
    if (status === 503) await assert.rejects(op('tasks.run', ref), /HTTP 503/);
    else await op('tasks.run', ref);
  }
  assert.deepEqual(
    calls,
    Array.from({ length: 3 }, () => ['HEAD', '/', 'demo.test:' + site.port]),
  );
  const initial = await summary();
  assert.equal(initial.n, 3);
  assert.equal(initial.failures, 1);
  assert.equal(initial.hours.length, 24);
  assert.deepEqual(initial.hours.at(-1), [3, 1]);
  assert.equal(initial.last.status, 503);
  assert.equal(initial.last.manual, true);
  assert.ok(initial.p95 >= 0);
  assert.equal(initial.next, t.next);
  const recent = (await op('tasks.availability', ref)).samples;
  assert.deepEqual(
    recent.map((s) => s.status),
    [503, 302, 200],
  );
  console.log(
    'PASS local HEAD and Host, redirects not followed, success and error counts, independent schedule',
  );
  const item = manager.store.get('tasks')[0];
  manager.store.set('tasks', [{ ...item, next: 1 }]);
  response = 204;
  await tasks.tick();
  const scheduled = await summary();
  assert.equal(scheduled.n, 4);
  assert.equal(scheduled.last.status, 204);
  assert.equal(scheduled.last.manual, false);
  assert.ok(scheduled.next > Date.now());
  await op('tasks.save', { ...definition, id: t.id, name: 'renamed' });
  assert.equal((await summary()).n, 4);
  manager.store.set('sites', [{ ...site, active: false }, other]);
  await assert.rejects(op('tasks.run', ref), /停用/);
  assert.equal((await summary()).failures, 2);
  assert.equal((await summary()).last.status, undefined);
  console.log('PASS scheduled sample, paused site and manual failure, retain history across rename');
  const now = Date.now();
  const samples = [
    { at: now - 86400000, ok: false },
    { at: now - 86399000, ok: true, httpMs: 12 },
    { at: now - 3600100, ok: false, httpMs: 29 },
  ];
  manager.store.set(tasks.probeKey(t), { site: site.id, samples });
  const b = tasks.availability([t], {}).rows[0];
  assert.equal(b.n, 2);
  assert.equal(b.p95, 29);
  assert.deepEqual(b.hours[0], [1, 0]);
  assert.deepEqual(b.hours[22], [1, 1]);
  manager.store.set(tasks.probeKey(t), {
    site: site.id,
    samples: Array.from({ length: 720 }, (_, i) => ({ at: now - 900 + i, ok: true })),
  });
  tasks.saveProbe(t, { at: Date.now(), ok: false, manual: true });
  const limited = await summary();
  assert.equal(limited.capped, true);
  assert.equal(limited.n, 720);
  assert.equal(limited.failures, 1);
  console.log('PASS rolling 24 hours, actual response percentiles and bounded history');
  await op('tasks.save', { ...definition, id: t.id, target: other.id });
  assert.equal((await summary()).n, 0);
  await assert.rejects(op('tasks.availability', ref), (e) => e.status === 409);
  await op('tasks.run', { id: t.id });
  assert.equal((await summary()).last.domain, 'other.test');
  assert.equal(existsSync(manager.store.file(tasks.probeKey(t))), true);
  await op('tasks.delete', { id: t.id });
  assert.equal(existsSync(manager.store.file(tasks.probeKey(t))), false);
  assert.deepEqual((await op('tasks.availability')).rows, []);
  console.log('PASS target changes are isolated, stale requests rejected, history cleaned on deletion');
} finally {
  manager.close();
  server.close();
  rmSync(root, { recursive: true, force: true });
}
