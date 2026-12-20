// Manual lab check: node tests/db-mongo-restore.mjs
// Requires a local mongo:7 image. No pulls, published ports, or existing volumes.
import fs from 'node:fs';
import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

if (process.platform !== 'linux' || hostname() !== 'mypanel-lab') {
  console.error('SKIP: disposable mypanel-lab guest required');
  process.exit(2);
}
const { Docker } = await import('../lib/docker.mjs');
const root = fs.mkdtempSync('/tmp/mypanel-mongo-repro-');
const docker = new Docker(root);
const tag = randomBytes(12).toString('hex');
const label = 'io.mypanel.mongo-repro';
const own = ['ps', '-aq', '--no-trunc', '--filter', 'label=' + label + '=' + tag];
let cleanupAllowed = false;
let stage = 'local-image';
const check = (ok) => {
  if (!ok) throw Error('fixture check failed');
};
const call = (row, op, input = {}) => docker.db.handle(op, { id: row.id, ...input });
async function removeOwned() {
  const ids = (await docker.cmd(own)).split('\n').filter(Boolean);
  for (const id of ids) {
    check(/^[a-f0-9]{64}$/.test(id));
    const owner = await docker.cmd([
      'inspect', '--type', 'container', '--format', '{{index .Config.Labels "io.mypanel.mongo-repro"}}', id,
    ]);
    check(owner === tag);
    await docker.cmd(['rm', '--force', '--volumes', id], { timeout: 40000 });
  }
}
async function fresh(kind) {
  stage = kind + '-create';
  const config = join(root, kind);
  fs.mkdirSync(config);
  fs.chmodSync(config, 0o755);
  const password = randomBytes(20).toString('hex');
  for (const [file, body] of [['password', password], ['mongo.yml', 'password: "' + password + '"']]) {
    fs.writeFileSync(join(config, file), body + '\n', { flag: 'wx', mode: 0o444 });
    fs.chmodSync(join(config, file), 0o444);
  }
  const name = 'mp-mongotest-' + tag + '-' + kind;
  const container = await docker.cmd([
    'create', '--pull=never', '--network=none', '--name', name, '--label', label + '=' + tag,
    '--mount', 'type=volume,dst=/data/db', '--mount', 'type=volume,dst=/data/configdb',
    '--mount', 'type=bind,src=' + config + ',dst=/run/mypanel,readonly',
    '-e', 'MONGO_INITDB_ROOT_USERNAME=root',
    '-e', 'MONGO_INITDB_ROOT_PASSWORD_FILE=/run/mypanel/password', 'mongo:7',
  ]);
  check(/^[a-f0-9]{64}$/.test(container));
  await docker.cmd(['start', container]);
  const row = { id: randomBytes(12).toString('hex'), name, container, engine: 'mongo' };
  docker.store.set('databases', [row]);
  stage = kind + '-ready';
  for (let attempt = 0; attempt < 100; attempt++) {
    const names = await call(row, 'sync').catch(() => undefined);
    if (names) {
      check(names.length === 0);
      return row;
    }
    await wait(1200);
  }
  throw Error('fixture not ready');
}
try {
  await docker.cmd(['image', 'inspect', '--format', '{{.Id}}', 'mongo:7']);
  check((await docker.cmd(own)) === '');
  cleanupAllowed = true;
  const src = await fresh('source');
  stage = 'source-archive';
  await call(src, 'create', { name: 'original' });
  await call(src, 'browse', { name: 'original', table: 'records', action: 'insert', value: '{"ok":true}' });
  const original = await call(src, 'backup', { name: 'original' });
  const { data } = await call(src, 'download', { backup: original.id });
  await removeOwned();
  const dst = await fresh('destination');
  stage = 'mismatched-source';
  const bad = await call(dst, 'import', { name: 'incorrect', data });
  const accepted = await call(dst, 'restore', { name: 'intended', backup: bad.id }).then(
    () => true,
    () => false,
  );
  const after = await call(dst, 'sync');
  const recorded = docker.store.get('dbmeta').some((x) => x.instance === dst.id && x.name === 'intended');
  stage = 'valid-control';
  const good = await call(dst, 'import', { name: 'original', data });
  await call(dst, 'restore', { name: 'verified', backup: good.id });
  const result = await call(dst, 'browse', { name: 'verified', table: 'records', action: 'page' });
  const validControl = result.rows.length === 1 && result.rows[0].ok === true;
  console.log(JSON.stringify({
    accepted,
    recorded,
    createdTarget: after.includes('intended'),
    createdOriginal: after.includes('original'),
    changedAnyDatabase: after.length !== 0,
    validControl,
  }));
  if (!validControl || accepted || recorded || after.length) process.exitCode = 1;
} catch (e) {
  console.error('ERROR: fixture failed at ' + stage + ' (' + (e.status || 'local') + ')');
  process.exitCode = 2;
} finally {
  try {
    if (cleanupAllowed) await removeOwned();
    docker.bundles.close();
    fs.rmSync(root, { recursive: true, force: true });
    console.log('CLEANUP OK');
  } catch {
    console.error('ERROR: isolated fixture cleanup failed');
    process.exitCode = 2;
  }
}
