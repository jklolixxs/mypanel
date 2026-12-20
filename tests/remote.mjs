/* Only ever provisions unique --rm containers on mypanel-lab. No real remote accounts. */
import fs from 'node:fs';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { setDefaultResultOrder } from 'node:dns';
import assert from 'node:assert/strict';
import { Store, id, run, mkdir } from '../lib/base.mjs';
import { remoteQuery } from '../lib/remote.mjs';
import { issue } from '../security.mjs';
assert.equal(hostname(), 'mypanel-lab');
setDefaultResultOrder('ipv4first');
const root = fs.mkdtempSync(join(tmpdir(), 'remote-db-'));
const store = new Store(join(root, 'state'));
const cmd = (args) => run('/usr/bin/docker', args, { timeout: 40000 });
const test = async (engine, port, image, username, args) => {
  const name = 'tls-' + id().slice(0, 9),
    dir = mkdir(join(root, name)),
    password = randomBytes(20).toString('hex');
  issue(dir, 'localhost');
  fs.chmodSync(dir, 0o755);
  const file = (name, body) => {
    const path = join(dir, name);
    fs.writeFileSync(path, body);
    fs.chmodSync(path, 0o444);
  };
  file('password', password + '\n');
  const ca = fs.readFileSync(join(dir, 'server.crt'), 'utf8');
  fs.chmodSync(join(dir, 'server.crt'), 0o444);
  fs.chmodSync(join(dir, 'server.key'), 0o444);
  if (engine === 'postgres') {
    fs.chownSync(join(dir, 'server.key'), 70, 70);
    fs.chmodSync(join(dir, 'server.key'), 0o600);
  }
  if (engine === 'mongo') file('server.pem', ca + fs.readFileSync(join(dir, 'server.key'), 'utf8'));
  if (engine === 'redis')
    file(
      'redis.conf',
      'port 0\ntls-port 6379\ntls-cert-file /cert/server.crt\ntls-key-file /cert/server.key\ntls-ca-cert-file /cert/server.crt\ntls-auth-clients no\nrequirepass ' +
        password +
        '\n'
    );
  const row = { id: id(), name, engine, port, host: 'localhost', username };
  store.set('links', [row]);
  const secret = { id: row.id, ca, password };
  let container;
  try {
    const [env, ...options] = args;
    container = await cmd([
      'run',
      '-d',
      '--rm',
      '--name',
      name,
      '--mount',
      'type=bind,src=' + dir + ',dst=/cert,readonly',
      '--publish',
      '127.0.0.1:' + port + ':' + { postgres: 5432, redis: 6379, mysql: 3306, mongo: 27017 }[engine],
      ...env,
      image,
      ...options,
    ]);
    assert.match(container, /^[0-9a-f]{64}$/);
    let responded, err;
    for (let i = 0; i < 95; i++) {
      const proc = await cmd(['exec', container, 'cat', '/proc/1/comm']).catch(() => null);
      if (!proc) throw new Error('container not running ' + engine);
      try {
        if (!['redis-server', 'mongod', 'postgres', 'mysqld'].includes(proc)) throw Error('initializing');
        responded = await remoteQuery(store, secret);
        break;
      } catch (e) {
        err = e;
        await wait(2100);
      }
    }
    if (!responded) throw err;
    assert.ok(responded.version);
    console.log('PASS', engine, 'TLS connection, database version and catalog');
    const database = { mysql: 'mysql', redis: '0', postgres: 'postgres', mongo: 'admin' }[engine];
    const view = await remoteQuery(store, { ...secret, database });
    assert.ok(Array.isArray(view.rows));
    assert.ok(!JSON.stringify(view).includes(password));
    console.log('PASS', engine, 'read-only metadata with per-request credential');
  } finally {
    if (container && /^[a-f0-9]{64}$/.test(container))
      await cmd(['stop', '--time', '10', container]).catch(() => {});
  }
};
const tests = {
  redis: [22379, 'redis:7-alpine', 'default', [[], 'redis-server', '/cert/redis.conf']],
  postgres: [
    22432,
    'postgres:16-alpine',
    'postgres',
    [
      ['-e', 'POSTGRES_PASSWORD_FILE=/cert/password'],
      'postgres',
      '-c',
      'ssl=on',
      '-c',
      'ssl_cert_file=/cert/server.crt',
      '-c',
      'ssl_key_file=/cert/server.key',
    ],
  ],
  mysql: [
    22306,
    'mysql:8.4',
    'root',
    [
      ['-e', 'MYSQL_ROOT_PASSWORD_FILE=/cert/password', '-e', 'MYSQL_ROOT_HOST=%'],
      '--ssl-cert=/cert/server.crt',
      '--ssl-key=/cert/server.key',
      '--require-secure-transport=ON',
    ],
  ],
  mongo: [
    22017,
    'mongo:7',
    'root',
    [
      ['-e', 'MONGO_INITDB_ROOT_USERNAME=root', '-e', 'MONGO_INITDB_ROOT_PASSWORD_FILE=/cert/password'],
      'mongod',
      '--tlsMode',
      'requireTLS',
      '--tlsCertificateKeyFile',
      '/cert/server.pem',
      '--tlsCAFile',
      '/cert/server.crt',
      '--tlsAllowConnectionsWithoutCertificates',
      '--bind_ip_all',
    ],
  ],
};
try {
  for (const key of Object.keys(tests))
    if (!process.argv[2] || process.argv[2] === key) await test(key, ...tests[key]);
} finally {
  fs.rmSync(root, { force: true, recursive: true });
}
