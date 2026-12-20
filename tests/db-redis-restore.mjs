// Manual integration test for a disposable mypanel-lab guest only. No published ports or existing data.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Docker } from '../lib/docker.mjs';
import { id } from '../lib/base.mjs';

assert.equal(process.platform, 'linux');
assert.equal(hostname(), 'mypanel-lab');
const dir = fs.mkdtempSync(join(tmpdir(), 'mp-redis-check-'));
const docker = new Docker(dir);
const owner = id();
const label = 'io.mypanel.redis-test';
const conf = join(dir, 'conf');
const row = { id: id(), name: 'qa' + owner, engine: 'redis' };
const api = (op, p) => docker.db.handle(op, { id: row.id, ...p });
const query = (db, ...args) => docker.db.redis(row, db, args);
try {
  const password = randomBytes(24).toString('hex');
  fs.mkdirSync(conf);
  fs.chmodSync(conf, 0o755);
  for (const [name, value] of [['password', password], ['redis.conf', 'requirepass ' + password]]) {
    fs.writeFileSync(join(conf, name), value + '\n', { flag: 'wx' });
    fs.chmodSync(join(conf, name), 0o444);
  }
  row.container = await docker.cmd([
    'create', '--pull=never', '--network=none', '--name', row.name, '--label', label + '=' + owner,
    '--mount', 'type=bind,src=' + conf + ',dst=/run/mypanel,readonly',
    '--mount', 'type=volume,dst=/data', 'redis:7-alpine', 'redis-server', '/run/mypanel/redis.conf',
  ]);
  assert.match(row.container, /^[a-f0-9]{64}$/);
  docker.store.set('databases', [row]);
  await docker.cmd(['start', row.container]);
  for (let i = 0; i < 30 && (await query(0, 'PING').catch(() => null)) !== 'PONG'; i++) await wait(250);
  assert.equal(await query(0, 'DBSIZE'), 0);
  assert.equal(await query(0, 'SET', 'permanent', 'data'), 'OK');
  assert.equal(await query(0, 'SET', 'boundary', 'expires'), 'OK');
  const small = await api('backup', { name: '0' });
  const data = JSON.parse(fs.readFileSync(join(docker.db.backups, small.id)));
  const duplicate = docker.db.saveBackup(row, '0', Buffer.from(JSON.stringify([data[0], data[0]])));
  const bad = await api('restore', { name: '1', backup: duplicate.id }).then(() => false, () => true);
  const left = await query(1, 'DBSIZE');
  console.log('Duplicate rejected', bad, 'writes', left);
  const expiry = data.find(([key]) => key === Buffer.from('boundary').toString('hex'));
  expiry[1] = 0;
  const timed = await api('import', { name: '0', data: Buffer.from(JSON.stringify(data)).toString('base64') });
  await api('restore', { name: '2', backup: timed.id });
  await wait(100);
  const remaining = await query(2, 'PTTL', 'boundary');
  const permanent = await query(2, 'PTTL', 'permanent');
  console.log('Restored TTLs', remaining, permanent);
  for (const key of ['one', 'two', 'three']) {
    const command = 'export REDISCLI_AUTH="$(cat /run/mypanel/password)"; exec redis-cli -n 3 -x SET "$1"';
    const ok = await docker.cmd(['exec', '-i', row.container, 'sh', '-c', command, 'test', key],
      { input: randomBytes(768 * 1024) });
    assert.equal(ok, 'OK');
  }
  const large = await api('backup', { name: '3' });
  assert.ok(large.size > 4 * 1024 * 1024 && large.size <= 64 * 1024 * 1024);
  await api('restore', { name: '4', backup: large.id });
  assert.equal(await query(4, 'DBSIZE'), 3);
  for (const key of ['one', 'two', 'three']) {
    const checksum = (db) => query(db, 'EVAL', "return redis.sha1hex(redis.call('GET',KEYS[1]))", '1', key);
    assert.equal(await checksum(3), await checksum(4));
  }
  assert.equal(bad, true);
  assert.equal(left, 0);
  assert.equal(remaining, -2);
  assert.equal(permanent, -1);
  console.log('PASS duplicate preflight, expiration, permanent key and >4 MiB binary round trip');
} finally {
  if (row.container && /^[a-f0-9]{64}$/.test(row.container)) {
    const actual = await docker.cmd(['inspect', '--type', 'container', '--format',
      '{{index .Config.Labels "io.mypanel.redis-test"}}', row.container]);
    assert.equal(actual, owner);
    await docker.cmd(['rm', '--force', '--volumes', row.container], { timeout: 40000 });
  }
  docker.bundles.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('CLEANUP OK');
}
