// Snapshot publication and scheduled retention use private temporary directories only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Store, id } from '../lib/base.mjs';
import { Files } from '../lib/files.mjs';
import { Tasks } from '../lib/tasks.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'mypanel-snapshot-'));
  const store = new Store(join(dir, 'state'));
  const files = new Files(dir, store);
  const site = { id: id(), type: 'static', name: 'gallery' };
  const path = join(files.root, 'sites', site.name);
  fs.mkdirSync(path);
  fs.writeFileSync(join(path, 'index.html'), 'previous');
  const tasks = new Tasks({ dir, files, store, web: { list: () => [site] }, audit() {} });
  t.after(() => {
    tasks.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const snapshot = (op, input = {}) => tasks.snapshots(op, { id: site.id, ...input });
  return { site, path, store, tasks, snapshot };
}

for (const op of ['create', 'import']) {
  test('Failed snapshot index update leaves only the previous snapshot after ' + op, async (t) => {
    const { store, tasks, snapshot } = fixture(t);
    const previous = await snapshot('create');
    const bytes = fs.readFileSync(join(tasks.dir, previous.id));
    const input = { name: 'copy' };
    if (op === 'import') {
      const upload = (action, p) => snapshot('upload', { owner: 'qa', kind: 'snapshot', action, ...p });
      const { ref } = await upload('begin', { size: bytes.length });
      await upload('chunk', { ref, offset: 0, data: bytes.toString('base64') });
      Object.assign(input, { ref, owner: 'qa' });
    }
    const failure = Object.assign(Error('disk full'), { code: 'ENOSPC' });
    const write = store.set.bind(store);
    store.set = (key, values) => {
      if (key === 'snapshots') throw failure;
      return write(key, values);
    };
    await assert.rejects(snapshot(op, input), (e) => e === failure);
    assert.deepEqual(await snapshot('list'), [previous]);
    assert.deepEqual(fs.readdirSync(tasks.dir), [previous.id]);
    assert.deepEqual(fs.readFileSync(join(tasks.dir, previous.id)), bytes);
    store.set = write;
    const { dest } = await snapshot('restore', { id: previous.id, name: 'check' });
    assert.equal(fs.readFileSync(join(tasks.m.files.root, dest, 'index.html'), 'utf8'), 'previous');
  });
}

for (const kind of ['snapshot', 'database']) {
  test(kind + ' retention counts available copies and never deletes an unrelated backup', async (t) => {
    const { site, tasks, store, snapshot } = fixture(t);
    const dbCopies = [];
    if (kind === 'database') {
      tasks.m.call = async (_, op, input) => {
        if (op === 'db.list') return { rows: [{ id: site.id, name: 'db', state: 'running' }] };
        if (op === 'db.backups') return structuredClone(dbCopies);
        if (op === 'db.backup') {
          const copy = { id: id(), size: 100 };
          dbCopies.unshift(copy);
          return copy;
        }
        assert.equal(op, 'db.deleteBackup');
        const index = dbCopies.findIndex((copy) => copy.id === input.backup);
        assert.notEqual(index, -1);
        dbCopies.splice(index, 1);
      };
    }
    const create = () => kind === 'snapshot' ? snapshot('create') : tasks.m.call('docker', 'db.backup');
    const ids = () => (kind === 'snapshot' ? store.get('snapshots') : dbCopies).map((x) => x.id);
    const other = await create();
    const job = await tasks.handle('save', {
      kind, target: site.id, name: 'daily', database: 'example', cycle: 'daily', time: '13:00', keep: 2,
    });
    const run = async () => (await tasks.handle('run', { id: job.id })).artifact;
    const first = await run();
    const second = await run();
    if (kind === 'snapshot') await snapshot('delete', { id: second });
    else await tasks.m.call('docker', 'db.deleteBackup', { backup: second });
    const third = await run();
    assert.deepEqual(ids(), [third, first, other.id]);
    assert.deepEqual(store.get('tasks')[0].artifacts, [third, first]);
    const fourth = await run();
    assert.deepEqual(ids(), [fourth, third, other.id]);
    assert.deepEqual(store.get('tasks')[0].artifacts, [fourth, third]);
  });
}

test('Missing new database backup never causes the only remaining copy to be pruned', async (t) => {
  const { tasks, store } = fixture(t);
  const db = { id: id(), name: 'db', state: 'running' };
  const old = { id: id(), size: 200 };
  const removed = [];
  let next = old;
  tasks.m.call = async (_, op, input) => {
    if (op === 'db.list') return { rows: [db] };
    if (op === 'db.backup') return next;
    if (op === 'db.backups') return [old];
    assert.equal(op, 'db.deleteBackup');
    removed.push(input.backup);
  };
  const job = await tasks.handle('save', {
    kind: 'database', target: db.id, name: 'daily', database: 'example', cycle: 'daily', time: '13:00', keep: 1,
  });
  const run = () => tasks.handle('run', { id: job.id });
  await run();
  next = { id: id(), size: 201 };
  await assert.rejects(run(), { status: 422 });
  assert.deepEqual(removed, []);
  assert.deepEqual(store.get('tasks')[0].artifacts, [old.id]);
});
