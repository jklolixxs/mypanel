import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { Manager } from '../lib/manage.mjs';
import { id } from '../lib/base.mjs';
import { writeTree } from '../lib/resources.mjs';
import { samplePoint, seriesValues, thin } from '../ui/statistics.js';
const root = fs.mkdtempSync(join(tmpdir(), 'mp-file-'));
const m = new Manager({ host: '127.0.0.1', port: 29510 }, { dir: root });
const session = { alive: () => true, elevated: true, owner: 'test' },
  api = (op, input = {}) => m.dispatch({ op, input }, session, '127.0.0.1');
try {
  const site = { id: id(), type: 'static', name: 'sample' };
  m.store.set('sites', [site]);
  const data = [
    { name: 'index.html', data: Buffer.from('网站打包验证') },
    { name: '子目录/test.bin', data: randomBytes(1200000) },
    { name: 'empty.txt', data: Buffer.alloc(0) },
  ];
  writeTree(join(m.files.root, 'sites', site.name), data);
  const folder = 'sites/sample',
    dest = 'uploads/export.zip';
  const pack = await api('archive.pack', { path: folder, name: 'export' });
  assert.equal(pack.count, 3);
  assert.equal(pack.dest, dest);
  const extract = await api('archive.extract', { path: dest, name: 'test' });
  for (const d of data) assert.ok(d.data.equals(fs.readFileSync(join(m.files.root, extract.dest, d.name))));
  console.log('PASS ZIP roundtrip with Unicode paths, empty and binary data, CRC and size checks');
  const html = await api('files.read', { path: extract.dest + '/index.html' });
  await api('files.write', { path: extract.dest + '/index.html', hash: html.hash, data: 'current' });
  const published = await api('archive.publish', { path: extract.dest, site: site.id });
  assert.equal((await api('files.read', { path: folder + '/index.html' })).data, 'current');
  assert.equal((await api('files.read', { path: published.prior + '/index.html' })).data, html.data);
  await api('archive.publish', { path: published.prior, site: site.id });
  assert.equal((await api('files.read', { path: folder + '/index.html' })).data, html.data);
  await api('sites.lock', { id: site.id });
  await assert.rejects(api('archive.publish', { path: extract.dest, site: site.id }), /未锁定/);
  console.log('PASS publish, keep previous tree, roll back content, respect site locks');
  for (const size of [0, 1, 1048576, 5 * 1048576 + 77]) {
    const file = randomBytes(size),
      path = 'uploads/file-' + size;
    const task = await api('transfer.begin', { upload: true, path, size });
    let offset = 0;
    while (offset < file.length) {
      const result = await api('transfer.chunk', {
        ref: task.ref,
        offset,
        data: file.subarray(offset, offset + task.block).toString('base64'),
      });
      offset = result.offset;
    }
    assert.ok(!fs.existsSync(join(m.files.root, path)));
    await api('transfer.finish', { ref: task.ref, offset });
    assert.ok(fs.readFileSync(join(m.files.root, path)).equals(file));
    const down = await api('transfer.begin', { upload: false, path }),
      parts = [];
    for (offset = 0; offset < down.size;) {
      const response = await api('transfer.chunk', { ref: down.ref, offset });
      parts.push(Buffer.from(response.data, 'base64'));
      offset = response.offset;
    }
    await api('transfer.finish', { ref: down.ref, offset });
    assert.ok(Buffer.concat(parts).equals(file));
  }
  console.log('PASS zero-byte, one-byte, exact and multi-chunk upload/download');
  const stage = await api('transfer.begin', { upload: true, path: 'uploads/cancelled', size: 15 });
  await api('transfer.abort', { ref: stage.ref });
  assert.equal(fs.readdirSync(join(root, 'incoming')).length, 0);
  console.log('PASS cancelled upload removes temporary file');
  const sample = samplePoint({
    at: 1,
    cores: 4,
    cpu: 11,
    loads: [2],
    memory: [240, 480],
    rootDisk: [100, 400],
  });
  assert.deepEqual(seriesValues(sample, 'load'), [50, 25]);
  assert.deepEqual(seriesValues(sample, 'cpu'), [11, 50]);
  const raw = Array.from({ length: 10080 }, (_, i) => [i, i === 77 ? 800 : 0, i === 4598 ? 900 : 0]);
  const reduced = thin(raw);
  assert.ok(reduced.some((r) => r[1] === 800) && reduced.some((r) => r[2] === 900) && reduced.length <= 480);
  console.log('PASS live and historical units and peak preservation');
} finally {
  m.close();
  fs.rmSync(root, { recursive: true, force: true });
}
