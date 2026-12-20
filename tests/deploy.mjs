import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Docker } from '../lib/docker.mjs';
import { makeZip } from '../lib/resources.mjs';
import { digest } from '../lib/base.mjs';
assert.equal(hostname(), 'mypanel-lab');
const d = new Docker('/root/docker-fixture'),
  name = 'check-deploy-' + randomBytes(4).toString('hex'),
  port = 18489;
const api = (op, p = {}) => d.handle(op, p);
const ok = (s) => console.log('PASS ' + s);
const owner = randomBytes(20).toString('hex');
async function chunks(kind, buffer) {
  const { ref, block } = await api('bundle', { action: 'begin', kind, owner, size: buffer.length });
  const args = { ref, owner };
  await assert.rejects(
    () => api('bundle', { ...args, action: 'chunk', owner: 'other', offset: 0, data: '' }),
    /失效/
  );
  await assert.rejects(() => api('bundle', { ...args, action: 'chunk', offset: 4, data: 'aGk=' }), /偏移/);
  for (let offset = 0; offset < buffer.length; offset += block) {
    const data = buffer.subarray(offset, offset + block);
    const result = await api('bundle', { ...args, action: 'chunk', offset, data: data.toString('base64') });
    assert.equal(result.offset, offset + data.length);
  }
  return args;
}
const bytes = randomBytes(6 * 1024 * 1024 + 1547);
const test = await chunks('backup', bytes);
const row = d.db.saveBackup({ id: 'test', name, engine: 'mysql' }, 'sample', d.bundles.take(test, 'backup'));
const parts = [];
let offset = 0;
while (offset < row.size) {
  const res = await api('db.download', { backup: row.id, offset });
  offset = res.offset;
  parts.push(Buffer.from(res.data, 'base64'));
}
assert.equal(digest(Buffer.concat(parts)), digest(bytes));
await api('db.deleteBackup', { backup: row.id });
ok('6 MiB segmented transfer, owner isolation, digest, cleanup');
const c = await api('install', { app: 'python', name, port });
const op = (action, p = {}) => api('runtime', { action, id: c.id, ...p });
const act = (action, p = {}) => api('activity', { action, id: c.id, ...p });
async function read() {
  let e;
  for (let i = 0; i < 45; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/', { signal: AbortSignal.timeout(1200) });
      if (r.ok) return r.text();
    } catch (err) {
      e = err;
    }
    await delay(500);
  }
  throw e || Error('not ready');
}
try {
  const html = await read();
  await act('update', { restart: 'no', cpus: 1.25, memory: 192 });
  const cfg = await act('detail');
  assert.equal(cfg.cpu, 1250000000);
  assert.equal(cfg.memory, 192 * 1048576);
  assert.equal(cfg.restart, 'no');
  ok('adjust CPU and memory quota, restart policy, inspect');
  const { content, filename } = await op('read');
  async function publish(string) {
    const zip = await makeZip([
      { name: filename, data: Buffer.from(string) },
      { name: 'index.html', data: Buffer.from('hello-runtime') },
      { name: 'assets/data.bin', data: bytes.subarray(0, 2 * 1024 * 1024) },
    ]);
    return op('publish', await chunks('runtime', zip));
  }
  assert.equal((await publish(content)).checked, true);
  assert.equal(await read(), 'hello-runtime');
  assert.equal((await op('read')).previous, true);
  ok('Python project archive, HTTP response, version ready');
  await assert.rejects(() => publish('raise SystemExit(7)\n'), /已恢复上一版/);
  assert.equal(await read(), 'hello-runtime');
  ok('unhealthy runtime automatically restored and service reachable');
  await op('rollback');
  assert.equal(await read(), html);
  await op('rollback');
  assert.equal(await read(), 'hello-runtime');
  ok('manual rollback and roll forward');
  await op('save', { content: content + '\n# version 3\n' });
  assert.equal(await read(), 'hello-runtime');
  await assert.rejects(() =>
    api('create', { name: name + '-collision', image: 'nginx:alpine', ports: port + ':80' })
  );
  assert.ok(!(await api('containers')).some((x) => x.name === name + '-collision'));
  ok('edit entry preserves assets, conflict leaves no created container');
} finally {
  await act('stop').catch(() => {});
  await act('remove');
}
