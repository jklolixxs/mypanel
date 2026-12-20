import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { Docker } from '../lib/docker.mjs';
assert.equal(hostname(), 'mypanel-lab');
const docker = new Docker('/root/docker-cms-tests');
const api = (op, p = {}) => docker.handle(op, p);
const name = 'cms-check',
  dbName = 'wpfixture',
  site = 'project.test',
  port = 18445;
const log = (s) => console.log('PASS ' + s);
const adminPassword = randomBytes(20).toString('hex');
const secret = () => randomBytes(24).toString('hex');
const page = (path) =>
  new Promise((resolve, reject) => {
    http
      .get(
        {
          host: '127.0.0.1',
          port,
          path,
          headers: { Host: site },
          agent: false,
          signal: AbortSignal.timeout(50000),
        },
        (res) => {
          const chunks = [];
          res.on('data', (b) => chunks.push(b));
          res.on('end', () => resolve([res.statusCode, Buffer.concat(chunks).toString()]));
        }
      )
      .on('error', reject);
  });
let row = (await api('db.list')).rows.find((x) => x.name === 'wp-mysql');
if (!row)
  row = await api('db.install', { engine: 'mysql', name: 'wp-mysql', port: 19446, password: secret() });
const db = (op, p = {}) => api('db.' + op, { id: row.id, ...p });
let ready = false;
for (let i = 0; i < 90; i++) {
  try {
    await db('sync');
    ready = true;
    break;
  } catch {
    await wait(3200);
  }
}
assert.ok(ready);
log('MySQL instance ready for CMS');
const contents = { admin: 'siteadmin', adminPassword, title: '测试博客', email: 'admin@example.invalid' };
const app = () => api('containers').then((rows) => rows.find((x) => x.name === name));
const initial = await app();
if (!initial)
  await api('install', {
    name,
    app: 'wordpress',
    port,
    mysql: row.id,
    database: dbName,
    url: 'http://' + site,
    ...contents,
  });
else if (!initial.application?.ready) await api('setup', { id: initial.id, ...contents });
const installed = await app();
assert.ok(installed.application.ready);
assert.ok(!JSON.stringify(installed).includes(adminPassword));
log('WordPress installation on a private MySQL network');
const [status, login] = await page('/wp-login.php');
assert.ok(status === 200 && login.includes('loginform'), 'Login form unavailable, HTTP ' + status);
const [code, html] = await page('/');
assert.ok(code === 200 && html.includes('测试博客'), 'Homepage unavailable, HTTP ' + code);
const tables = await db('inspect', { name: dbName });
assert.ok(tables.includes('wp_posts') && tables.includes('wp_users'));
const sample = await docker.db.sql(
  row,
  "SELECT option_value FROM wp_options WHERE option_name='siteurl';",
  dbName
);
assert.equal(sample, 'http://' + site);
log('public home, login page, actual WordPress database tables and configured site URL');
await assert.rejects(() => db('drop', { name: dbName }), /使用/);
await assert.rejects(() => db('userRemove', { user: installed.application.username }), /应用/);
await assert.rejects(() => db('remove'), /依赖/);
const b = await db('backup', { name: dbName });
assert.ok(b.size > 1000);
await db('deleteBackup', { backup: b.id });
log('database and user dependencies, application backup');
const act = (id, action) => api('activity', { id, action });
await act(installed.id, 'stop');
await act(installed.id, 'remove');
assert.ok((await db('sync')).includes(dbName));
assert.ok((await api('volumes')).some((x) => x.Name === installed.application.volume));
log('uninstall retained WordPress data and database');
await api('volumeRemove', { name: installed.application.volume });
await db('userRemove', { user: installed.application.username });
await db('drop', { name: dbName });
await act(row.container, 'stop');
await db('remove');
await api('volumeRemove', { name: row.volume });
log('isolated scaffold cleanup');
