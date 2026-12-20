// Offline task integration tests. The manager only knows the inventories defined below.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, id } from '../lib/base.mjs';
import { Tasks, nextTime } from '../lib/tasks.mjs';

const dir = fs.mkdtempSync(join(tmpdir(), 'mypanel-tasks-'));
const store = new Store(join(dir, 'state'));
const original = { id: '1'.repeat(64), name: 'web' };
const replacement = { id: '2'.repeat(64), name: 'web' };
const other = { id: '3'.repeat(64), name: 'unrelated' };
const site = { id: id(), name: 'shop', type: 'static' };
const db = { id: id(), name: 'mysql', state: 'running' };
let containers = [other, original];
let offline = false;
const writes = [];
const manager = {
  dir,
  store,
  audit() {},
  web: { list: () => store.get('sites') },
  async call(service, op, p) {
    assert.equal(service, 'docker');
    if (op === 'containers' || op === 'db.list') {
      if (offline) throw Error('offline');
      return op === 'containers' ? containers : { rows: [db] };
    }
    writes.push({ op, ...p });
    if (op === 'db.backup') return { id: id(), size: 100 };
    assert.equal(op, 'activity');
    assert.equal(p.action, 'restart');
  },
};
const tasks = new Tasks(manager);
const call = (op, p = {}) => tasks.handle(op, p);
const get = (ref) => store.get('tasks').find((x) => x.id === ref);
const due = (...refs) =>
  store.set(
    'tasks',
    store.get('tasks').map((x) => (refs.includes(x.id) ? { ...x, next: 1 } : x)),
  );
const daily = { cycle: 'daily', time: '03:45' };
const restart = { ...daily, name: '重启网站', kind: 'restart', target: original.id };
const oldZone = process.env.TZ;
try {
  process.env.TZ = 'UTC';
  const before = Date.parse('2026-05-01T03:44:00Z');
  assert.equal(new Date(nextTime(daily, before)).toISOString(), '2026-05-01T03:45:00.000Z');
  assert.equal((await call('list')).zone, 'UTC');
  process.env.TZ = 'Asia/Shanghai';
  assert.equal(new Date(nextTime(daily, before)).toISOString(), '2026-05-01T19:45:00.000Z');
  process.env.TZ = 'America/New_York';
  // A missing hour this Sunday must not shift Monday's or next Sunday's wall time.
  const gap = new Date(2026, 2, 8, 12).getTime();
  for (const [cycle, day, date] of [
    ['daily', null, 9],
    ['weekly', 1, 9],
    ['weekly', 0, 15],
  ]) {
    const next = nextTime({ cycle, day, time: '02:30' }, gap);
    assert.equal(next, +new Date(2026, 2, date, 2, 30));
  }
  console.log('PASS server timezone, daily and weekly schedules across daylight saving time');

  const saved = await call('save', restart);
  const [view] = (await call('list')).rows;
  assert.equal(view.targetName, original.name);
  assert.equal(view.targetStatus, 'ready');
  await call('run', { id: saved.id, expected: view });
  due(saved.id);
  await tasks.tick();
  assert.deepEqual(
    writes.splice(0).map((x) => x.id),
    [original.id, original.id],
  );
  assert.deepEqual(
    (await call('logs')).map((x) => x.manual),
    [false, true],
  );
  containers = [other, replacement];
  const [missing] = (await call('list')).rows;
  assert.equal(missing.targetStatus, 'missing');
  assert.equal(missing.target, original.id);
  await assert.rejects(call('save', { ...missing, name: '只改名' }), /目标已失效/);
  await assert.rejects(call('save', { ...missing, target: '' }), /请选择容器/);
  await assert.rejects(call('run', { id: saved.id }), /目标已失效/);
  due(saved.id);
  await tasks.tick();
  assert.equal(get(saved.id).last.ok, false);
  assert.ok(get(saved.id).next > Date.now());
  const [failure] = await call('logs');
  assert.equal(failure.target, original.id);
  assert.equal(failure.manual, false);
  assert.match(failure.detail, /目标已失效/);
  assert.deepEqual(writes, []);
  await call('toggle', { id: saved.id });
  await assert.rejects(call('toggle', { id: saved.id }), /目标已失效/);
  assert.equal(get(saved.id).enabled, false);
  const chosen = await call('save', { ...get(saved.id), target: replacement.id });
  assert.equal(chosen.enabled, false);
  await call('toggle', { id: saved.id });
  await assert.rejects(call('run', { id: saved.id, expected: view }), /重新核对/);
  await assert.rejects(call('toggle', { id: saved.id, expected: view }), /重新核对/);
  await assert.rejects(call('delete', { id: saved.id, expected: view }), /重新核对/);
  await assert.rejects(call('save', { ...chosen, expected: view, target: other.id }), /重新核对/);
  await call('run', { id: saved.id });
  assert.deepEqual(writes.splice(0), [{ op: 'activity', id: replacement.id, action: 'restart' }]);
  console.log('PASS exact container identity, failed runs, explicit reselection and stale confirmations');

  store.set('sites', [site]);
  const snapshot = await call('save', { ...daily, kind: 'snapshot', target: site.id, name: '站点快照' });
  store.set('sites', [{ ...site, type: 'proxy' }]);
  await assert.rejects(call('run', { id: snapshot.id }), /目标已失效/);
  store.set('sites', [{ ...site, id: id() }]);
  await assert.rejects(call('save', snapshot), /目标已失效/);
  const backup = await call('save', {
    ...daily,
    kind: 'database',
    target: db.id,
    database: 'orders',
    name: '数据库备份',
  });
  await call('run', { id: backup.id });
  assert.deepEqual(writes.splice(0), [{ op: 'db.backup', id: db.id, name: 'orders' }]);
  const changed = await call('save', { ...backup, database: 'products' });
  assert.equal(changed.artifacts, undefined);
  await assert.rejects(call('run', { id: backup.id, expected: backup }), /重新核对/);
  db.state = 'missing';
  await assert.rejects(call('run', { id: backup.id }), /目标已失效/);
  assert.deepEqual(writes, []);
  console.log(
    'PASS deleted sites, changed site type, missing database instance and logical database identity',
  );

  offline = true;
  await call('import', { items: [{ ...view, targetName: 'untrusted' }] });
  const [imported] = (await call('list')).rows;
  assert.equal(imported.targetName, '');
  assert.equal(imported.targetStatus, 'unavailable');
  assert.equal(imported.enabled, false);
  assert.equal(imported.target, original.id);
  await assert.rejects(call('toggle', { id: imported.id }), /无法核对/);
  await assert.rejects(call('run', { id: saved.id }), /无法核对/);
  await call('toggle', { id: saved.id });
  await call('delete', { id: imported.id });
  assert.equal(get(imported.id), undefined);
  assert.deepEqual(writes, []);
  console.log('PASS unavailable inventory, disabled imports and safe pause/delete while offline');

  offline = false;
  const [paused, moved, manual] = await Promise.all(
    ['停用', '改期', '手动'].map((name) => call('save', { ...restart, target: other.id, name })),
  );
  const first = await call('save', { ...daily, kind: 'report', name: '巡检' });
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  manager.report = async () => {
    started.resolve();
    await release.promise;
    return { lines: ['ok'] };
  };
  due(first.id, paused.id, moved.id, manual.id);
  const pending = tasks.tick();
  await started.promise;
  await call('toggle', { id: paused.id });
  await call('save', { ...moved, target: replacement.id });
  await call('run', { id: manual.id });
  release.resolve();
  await pending;
  assert.deepEqual(writes, [{ op: 'activity', id: other.id, action: 'restart' }]);
  assert.equal(get(paused.id).enabled, false);
  assert.equal(get(moved.id).target, replacement.id);
  assert.equal(get(first.id).last.ok, true);
  assert.equal(get(manual.id).last.ok, true);
  console.log('PASS concurrent saves and queued tasks paused, rescheduled or run manually during a tick');
} finally {
  if (oldZone === undefined) delete process.env.TZ;
  else process.env.TZ = oldZone;
  tasks.stop();
  fs.rmSync(dir, { recursive: true, force: true });
}
