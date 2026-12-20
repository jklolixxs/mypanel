// Offline tests of the state transitions shared by the UI, the scheduler and backups.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Manager } from '../lib/manage.mjs';
import { digest, id } from '../lib/base.mjs';
import { nextTime } from '../lib/tasks.mjs';
const root = fs.mkdtempSync(join(tmpdir(), 'mypanel-operations-'));
const m = new Manager(
  {
    host: 'manager.test',
    port: 38003,
    x509: { validTo: new Date(Date.now() + 365 * 86400000).toISOString() },
  },
  { dir: root }
);
const session = { owner: 'user-a', elevated: true, alive: () => true };
const op = (op, input = {}, s = session) => m.dispatch({ op, input }, s, '127.0.0.1');
const ok = (s) => console.log('PASS ' + s);
try {
  await assert.rejects(op('unused.action'), (e) => e.status === 404);
  await assert.rejects(op('tasks.save', {}, { ...session, elevated: false }), (e) => e.status === 428);
  await assert.rejects(op('docker.db.create', {}, { ...session, elevated: false }), (e) => e.status === 428);
  assert.deepEqual(await op('snapshots.list', {}, {}), []);
  ok('operation catalog and required write confirmation');
  const end = new Date(2026, 2, 4, 21, 51).getTime();
  assert.equal(nextTime({ cycle: 'interval', every: 8 }, end), end + 480000);
  assert.equal(nextTime({ cycle: 'daily', time: '21:50' }, end), new Date(2026, 2, 5, 21, 50).getTime());
  const next = new Date(nextTime({ cycle: 'weekly', day: 1, time: '06:00' }, end));
  assert.equal(next.getDay(), 1);
  assert.equal(next.getHours(), 6);
  const site = {
    id: id(),
    name: 'landing',
    type: 'static',
    active: true,
    domains: ['site.test'],
    tls: 'off',
  };
  m.store.set('sites', [site]);
  const path = join(root, 'files', 'sites', 'landing');
  fs.mkdirSync(path);
  for (const name of ['a', 'b']) fs.writeFileSync(join(path, name + '.dat'), randomBytes(2900100));
  fs.writeFileSync(join(path, 'index.html'), '站点迁移');
  fs.writeFileSync(join(path, 'empty.txt'), '');
  const files = fs.readdirSync(path);
  const task = await op('tasks.save', {
    kind: 'snapshot',
    name: '站点迁移备份',
    target: site.id,
    cycle: 'interval',
    every: 10,
    keep: 2,
  });
  for (let i = 0; i < 2; i++) await op('tasks.run', { id: task.id });
  const batch = await op('tasks.list');
  const prev = (await op('snapshots.list'))[1].id;
  m.store.set(
    'tasks',
    batch.rows.map((x) => ({ ...x, next: Date.now() - 30000 }))
  );
  await m.tasks.tick();
  const records = await op('snapshots.list');
  assert.equal(records.length, 2);
  assert.ok(!records.some((r) => r.id === prev));
  const logs = await op('tasks.logs');
  assert.equal(logs[0].manual, false);
  assert.equal(logs[0].ok, true);
  await op('tasks.toggle', { id: task.id });
  assert.equal((await op('tasks.list')).rows[0].enabled, false);
  await op('tasks.import', { items: [task] });
  assert.ok((await op('tasks.list')).rows.every((x) => !x.enabled));
  ok('daily, weekly and interval schedules, automatic tick, retention and disabled imports');
  const archive = records[0];
  assert.ok(archive.size > 4 * 1024 * 1024);
  const parts = [];
  let offset = 0;
  while (offset < archive.size) {
    const part = await op('snapshots.download', { id: archive.id, offset });
    parts.push(Buffer.from(part.data, 'base64'));
    offset = part.offset;
  }
  const data = Buffer.concat(parts);
  assert.equal(digest(data), archive.sha);
  const upload = async (cancel = false) => {
    const { ref, block } = await op('snapshots.upload', {
      action: 'begin',
      kind: 'snapshot',
      size: data.length,
    });
    let offset = 0;
    while (offset < data.length) {
      const chunk = data.subarray(offset, offset + block).toString('base64');
      const part = await op('snapshots.upload', { action: 'chunk', ref, offset, data: chunk });
      offset = part.offset;
      if (cancel) {
        await op('snapshots.upload', { action: 'abort', ref });
        break;
      }
    }
    return ref;
  };
  await upload(true);
  assert.equal(m.tasks.uploads.transfers.size, 0);
  await assert.rejects(op('snapshots.import', { ref: await upload(), name: 'bad', sha: '0'.repeat(64) }));
  assert.equal((await op('snapshots.list')).length, 2);
  const imported = await op('snapshots.import', { ref: await upload(), name: 'copy', sha: archive.sha });
  assert.equal(imported.sha, archive.sha);
  const { dest } = await op('snapshots.restore', { id: imported.id, name: 'restored' });
  for (const file of files) {
    assert.ok(fs.readFileSync(join(path, file)).equals(fs.readFileSync(join(root, 'files', dest, file))));
  }
  await assert.rejects(op('snapshots.restore', { id: imported.id, name: 'restored' }));
  await op('snapshots.delete', { id: imported.id });
  ok(
    'portable segmented snapshots, cancel, reject mismatched digest, new folder, empty/UTF-8/binary equality'
  );
} finally {
  m.close();
  fs.rmSync(root, { recursive: true, force: true });
}
