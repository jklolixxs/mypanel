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
