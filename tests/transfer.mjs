import fs from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { Manager } from '../lib/manage.mjs';
import { localFingerprint } from '../lib/terminal.mjs';
import { id } from '../lib/base.mjs';
import { writeTree } from '../lib/resources.mjs';
assert.equal(hostname(), 'mypanel-lab');
const root = fs.mkdtempSync(join(tmpdir(), 'mp-sync-'));
const m = new Manager({ host: '127.0.0.1', port: 29510 }, { dir: root }),
  session = { alive: () => true, elevated: true, owner: 'lab' };
const call = (op, input) => m.dispatch({ op, input }, session, '127.0.0.1');
const remote = 'transfer-' + id(),
  remotePath = join('/home/example', remote);
assert.equal(fs.existsSync(remotePath), false);
try {
  const node = await call('hosts.save', {
    host: '127.0.0.1',
    port: 22,
    pin: localFingerprint()[0].value,
    username: 'example',
    name: 'test node',
  });
  const site = { id: id(), name: 'localtest', type: 'static' };
  m.store.set('sites', [site]);
  const data = [
    { name: 'index.html', data: Buffer.from('SFTP 文件核对') },
    { name: '子目录/assets/data', data: Buffer.from([0, 1, 2, 3, 255]) },
    { name: 'empty.txt', data: Buffer.alloc(0) },
  ];
  writeTree(join(m.files.root, 'sites', site.name), data);
  const info = {
    hostId: node.id,
    remote,
    site: site.id,
    privateKey: fs.readFileSync('/root/.ssh/mypanel_test', 'utf8'),
  };
  const sent = await call('sync.push', info);
  assert.equal(sent.count, data.length);
  for (const d of data) assert.ok(d.data.equals(fs.readFileSync(join(remotePath, d.name))));
  console.log('PASS SFTP push + readback, nested, Unicode, empty and binary files');
  await assert.rejects(call('sync.push', info), /远端目标已存在/);
  const received = await call('sync.pull', { ...info, name: 'received' });
  assert.equal(received.size, sent.size);
  for (const d of data)
    assert.ok(d.data.equals(fs.readFileSync(join(m.files.root, 'uploads', 'received', d.name))));
  await assert.rejects(call('sync.pull', { ...info, name: 'received' }), /目标已存在/);
  console.log('PASS pull + no overwrite in both directions');
  const records = await call('sync.list', {});
  assert.equal(records.length, 4);
  assert.ok(!JSON.stringify(records).includes('PRIVATE KEY'));
  console.log('PASS sync activity history');
} finally {
  m.close();
  if (
    remotePath.startsWith('/home/example/transfer-') &&
    fs.lstatSync(remotePath, { throwIfNoEntry: false })?.isDirectory()
  )
    fs.rmSync(remotePath, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
}
