// Run only on the disposable mypanel-lab VM, never on a user's Docker host.
import assert from 'node:assert/strict';
import { hostname } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { Docker } from '../lib/docker.mjs';
assert.equal(hostname(), 'mypanel-lab');
const docker = new Docker('/root/docker-fixture');
const api = (a, p = {}) => docker.handle(a, p);
const prefix = 'check';
const tag = process.argv[2] || 'all';
const ok = (s) => console.log('PASS ' + s);
async function ready(name, fn, attempts = 80) {
  let err;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      err = e;
      await wait(1800);
    }
  }
  console.error('FAIL waiting for ' + name);
  throw err;
}
async function engineChecks() {
  const overview = await api('overview');
  assert.ok(overview.version && overview.compose);
  const net = prefix + 'net',
    volume = prefix + 'data';
  await assert.rejects(api('networkCreate', { name: net, subnet: '10.15.20.0/24', gateway: '10.15.21.1' }));
  await api('networkCreate', { name: net, subnet: '10.90.116.0/24', gateway: '10.90.116.1' });
  await api('volumeCreate', { name: volume });
  try {
    const image = 'nginx:alpine';
    await api('imageTag', { image, to: 'checkimage:v1' });
    await api('imageRemove', { image: 'checkimage:v1' });
    const c = await api('create', {
      name: prefix + 'nginx',
      image,
      network: net,
      volume: 'mp-' + volume,
      target: '/data',
      ports: '18377:80',
      env: 'SITE=test',
    });
    const id = c.id;
    await ready('nginx', async () => {
      const r = await fetch('http://127.0.0.1:18377/');
      assert.equal(r.status, 200);
    });
    const info = await api('activity', { id, action: 'detail' });
    assert.equal(info.image, image);
    const bridge = await api('resource', { type: 'network', name: net });
    assert.equal(bridge.addresses[0].gateway, '10.90.116.1');
    assert.ok(bridge.containers.some((x) => x.id === id.slice(0, 12)));
    const storage = await api('resource', { type: 'volume', name: 'mp-' + volume });
    assert.ok(storage.containers.some((x) => x.id === id.slice(0, 12)));
    const imageData = await api('resource', { type: 'image', name: image });
    assert.ok(imageData.layers > 0 && imageData.containers.some((x) => x.id === id.slice(0, 12)));
    ok('image, bridge and volume usage, custom subnet and gateway validation');
    const stats = await api('activity', { id, action: 'stats' });
    assert.ok(stats.CPUPerc);
    const log = await api('activity', { id, action: 'logs' });
    assert.ok(log.includes('GET /'));
    for (const action of ['pause', 'unpause', 'stop', 'start', 'restart', 'stop', 'remove'])
      await api('activity', { id, action });
    ok(
      'Docker Engine overview, image tag, create, publish, detail, stats, logs, pause, restart, stop, remove'
    );
  } finally {
    await api('networkRemove', { name: net });
    await api('volumeRemove', { name: 'mp-' + volume });
  }
  ok('Docker network and volume lifecycle');
  const content = 'services:\n  web:\n    image: nginx:alpine\n    ports: ["18378:80"]\n';
  await api('compose.validate', { content });
  const { id } = await api('compose.save', { name: prefix + 'project', content });
  assert.ok((await api('compose.list')).some((x) => x.id === id));
  await ready('compose', async () => assert.equal((await fetch('http://127.0.0.1:18378')).status, 200));
  const current = await api('compose.read', { id });
  await api('compose.save', {
    id,
    at: current.at,
    content: content + '    restart: always\n',
    deploy: false,
  });
  const saved = await api('compose.read', { id });
  assert.equal(saved.previous.content, content);
  await assert.rejects(api('compose.restore', { id, at: current.at }));
  await api('compose.restore', { id, at: saved.at });
  assert.equal((await api('compose.read', { id })).content, content);
  assert.equal((await fetch('http://127.0.0.1:18378')).status, 200);
  ok('Compose saved previous definition, stale edit blocked, restore keeps live HTTP');
  for (const op of ['stop', 'start', 'restart', 'down', 'up', 'delete']) await api('compose.' + op, { id });
  ok('Compose validate, publish, get HTTP, start, stop, restart, down/up and remove');
  const py = await api('install', { app: 'python', name: prefix + 'py', port: 18379 });
  await ready('python', async () => assert.equal((await fetch('http://127.0.0.1:18379')).status, 200));
  const main = await api('runtime', { id: py.id, action: 'read' });
  await api('runtime', { id: py.id, action: 'save', content: main.content + '\n# updated\n' });
  await ready('runtime restart', async () =>
    assert.equal((await fetch('http://127.0.0.1:18379')).status, 200)
  );
  for (const action of ['stop', 'remove']) await api('activity', { action, id: py.id });
  ok('Application installation, Python runtime source edit and live HTTP');
}
async function dbChecks(engine) {
  const name = prefix + engine,
    port = { mysql: 19306, postgres: 19432, redis: 19379, mongo: 19017 }[engine];
  const install = { engine, name, port, password: randomBytes(20).toString('hex') };
  let row = (await api('db.list')).rows.find((r) => r.name === name);
  if (!row) row = await api('db.install', install);
  const db = (op, p = {}) => api('db.' + op, { id: row.id, ...p });
  await ready(name, () => db('sync'), engine === 'mysql' || engine === 'mongo' ? 100 : 35);
  ok(engine + ' startup and sync');
  const suffix = randomBytes(3).toString('hex');
  const source = engine === 'redis' ? '1' : 'src' + suffix,
    dest = engine === 'redis' ? '2' : 'dest' + suffix;
  const user = 'u' + suffix;
  if (engine !== 'redis') await db('create', { name: source });
  await db('userAdd', { user, name: source, password: randomBytes(20).toString('hex') });
  assert.ok((await db('users')).includes(user));
  await db('userPassword', { user, password: randomBytes(20).toString('hex') });
  await db('describe', { name: source, description: 'test info' });
  const data = await db('catalog'),
    meta = data.rows.find((x) => x.name === source);
  assert.equal(meta?.description, 'test info');
  assert.ok(data.version);
  if (engine !== 'redis') assert.ok(meta.users.includes(user) && meta.created);
  if (engine === 'redis') {
    await api('activity', { id: row.container, action: 'restart' });
    await ready('Redis ACL reload', async () => assert.ok((await db('users')).includes(user)), 12);
  }
  ok(
    engine +
      ' description, version, grant details, password rotation' +
      (engine === 'redis' ? ' and ACL persistence' : '')
  );
  await db('userRemove', { user });
  ok(engine + ' user add/list/remove');
  const values = { name: source, table: 'records', action: 'get', key: 'sample' };
  if (engine === 'redis') await db('browse', { ...values, action: 'set', value: 'healthy' });
  else if (engine === 'mongo')
    await db('browse', { ...values, action: 'insert', value: '{"result":"healthy"}' });
  else
    await docker.db.sql(
      row,
      "CREATE TABLE records (result varchar(32));\nINSERT INTO records VALUES ('healthy');",
      source
    );
  const inspect = await db('inspect', values);
  assert.ok(JSON.stringify(inspect).includes(engine === 'redis' ? 'sample' : 'records'));
  assert.ok(JSON.stringify(await db('browse', values)).includes('healthy'));
  const backup = await db('backup', { name: source });
  assert.ok(backup.size > 0);
  const dl = await db('download', { backup: backup.id });
  const copy = await db('import', { name: source, data: dl.data });
  assert.equal(copy.sha, backup.sha);
  await db('restore', { backup: copy.id, name: dest });
  assert.ok(JSON.stringify(await db('browse', { ...values, name: dest })).includes('healthy'));
  ok(engine + ' create, write, read, dump, export, import, restore into empty destination and data check');
  if (engine !== 'redis') for (const n of [source, dest]) await db('drop', { name: n });
  for (const b of [copy, backup]) await db('deleteBackup', { backup: b.id });
  await api('activity', { id: row.container, action: 'stop' });
  await db('remove');
  await api('volumeRemove', { name: row.volume });
  ok(engine + ' cleanup');
}
if (tag === 'all' || tag === 'engine') await engineChecks();
for (const kind of ['redis', 'mysql', 'postgres', 'mongo'])
  if (tag === kind || tag === 'all' || tag === 'db') await dbChecks(kind);
