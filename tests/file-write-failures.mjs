import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Store } from '../lib/base.mjs';
import { Files } from '../lib/files.mjs';
import { archiveAction } from '../lib/resources.mjs';

for (const op of ['create', 'upload', 'copy', 'pack']) {
  test(op + ' removes only a new partial file after a disk write failure', async (t) => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'mypanel-short-write-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const store = new Store(join(dir, 'state'));
    const files = new Files(dir, store);
    const src = join(files.root, 'uploads', 'src');
    fs.mkdirSync(src);
    fs.writeFileSync(join(src, 'test'), 'sample');
    const name = 'created' + (op === 'pack' ? '.zip' : '');
    const dest = join(files.root, 'uploads', name);
    const write = () => {
      if (op === 'pack') return archiveAction({ store, files }, op, { path: 'uploads/src', name: 'created' });
      if (op === 'copy') return files.handle(op, { path: 'uploads/src/test', to: 'uploads/' + name });
      const data = op === 'upload' ? Buffer.from('sample').toString('base64') : 'sample';
      return files.handle(op, { name, path: 'uploads', data });
    };
    const direct = fs.writeFileSync;
    const full = Object.assign(Error('no space left'), { code: 'ENOSPC' });
    const fault = t.mock.method(fs, 'writeFileSync', (path, data, options) => {
      direct(path, data.subarray(0, 1), options);
      throw full;
    });
    await assert.rejects(write(), (err) => err === full);
    fault.mock.restore();
    assert.equal(fs.existsSync(dest), false);
    assert.equal(fs.readFileSync(join(src, 'test'), 'utf8'), 'sample');
    await write();
    const saved = fs.readFileSync(dest);
    assert.ok(saved.length > 1);
    await assert.rejects(write(), /目标已存在/);
    assert.deepEqual(fs.readFileSync(dest), saved);
  });
}
