import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Store } from '../lib/base.mjs';
import { Sites } from '../lib/sites.mjs';
import { Files } from '../lib/files.mjs';

const root = fs.mkdtempSync(join(tmpdir(), 'web-check-'));
const store = new Store(join(root, 'store'));
const files = new Files(root, store);
const web = new Sites(root, store, files, { port: 27547, host: 'manager.test' });
function startGateway() {
  const proc = spawn(process.argv[2] || 'caddy', ['run', '--config', web.conf, '--adapter', 'caddyfile'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      PATH: process.env.PATH,
      HOME: root,
      XDG_DATA_HOME: root + '/gateway/state',
      XDG_CONFIG_HOME: root + '/runtime',
    },
  });
  proc.stderr.on('data', (d) => {
    if (process.env.VERBOSE) process.stderr.write(d);
  });
  return proc;
}
let child = startGateway();
async function stopGateway() {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const stopped = once(child, 'exit');
  child.kill('SIGTERM');
  await stopped;
}
async function waitForGateway() {
  for (let i = 0; i < 80 && !(await web.ready()); i++) await wait(150);
  assert.ok(await web.ready(), 'Caddy Unix socket');
}
let forwarded;
const origin = http.createServer((req, res) => {
  forwarded = { method: req.method, path: req.url };
  res.end('from-upstream');
});
function request(port, host = 'landing.test', ca, path = '/', method = 'GET') {
  return new Promise((resolve, reject) => {
    (ca ? https : http)
      .get(
        {
          method,
          hostname: '127.0.0.1',
          headers: { host: host + ':' + port },
          port,
          path,
          ca,
          servername: host,
          agent: false,
          timeout: 3000,
        },
        (res) => {
          let body = '';
          const fingerprint = ca ? res.socket.getPeerCertificate().fingerprint256 : undefined;
          res.on('data', (d) => (body += d));
          res.on('end', () => resolve([res.statusCode, body, res.headers, fingerprint]));
        },
      )
      .on('error', reject);
  });
}
try {
  origin.listen(19189, '127.0.0.1');
  await once(origin, 'listening');
  await waitForGateway();
  console.log('PASS website engine ready');
  const site = { name: 'landing', domains: 'landing.test', port: 19180, type: 'static' };
  const a = await web.sites('save', site);
  assert.equal((await request(19180))[0], 200);
  await files.handle('create', { path: 'sites/landing', name: 'ready.txt', data: 'ready' });
  assert.equal((await request(19180, 'landing.test', null, '/ready.txt'))[1], 'ready');
  console.log('PASS static file and site root');
  const routes = [
    { path: '/api', target: '127.0.0.1:19189', strip: true },
    { path: '/services/v1', target: 'http://127.0.0.1:19189', strip: false },
  ];
  await web.sites('save', { ...site, id: a.id, routes });
  assert.equal((await request(19180, 'landing.test', null, '/api?limit=2'))[1], 'from-upstream');
  assert.deepEqual(forwarded, { method: 'GET', path: '/?limit=2' });
  assert.equal((await request(19180, 'landing.test', null, '/api/'))[1], 'from-upstream');
  assert.equal(forwarded.path, '/');
  assert.equal((await request(19180, 'landing.test', null, '/services/v1'))[1], 'from-upstream');
  assert.equal(forwarded.path, '/services/v1');
  assert.equal((await request(19180, 'landing.test', null, '/apix'))[0], 404);
  assert.equal((await request(19180, 'landing.test', null, '/ready.txt'))[1], 'ready');
  assert.match((await request(19180))[1], /landing\.test/);
  await web.sites('save', { ...site, id: a.id, routes: [] });
  assert.equal((await request(19180, 'landing.test', null, '/api'))[0], 404);
  console.log('PASS exact and nested path proxy, query, segment boundary, static files and rule removal');
  await assert.rejects(web.sites('save', { ...site, name: 'conflict', port: 19189 }));
  assert.equal((await request(19180))[0], 200);
  assert.equal(web.list().length, 1);
  console.log('PASS occupied port preserves live configuration');
  const c = await web.cert('generate', { domain: 'landing.test', name: 'landing' });
  await web.sites('save', { ...site, id: a.id, tls: 'manual', cert: c.id, port: 19443 });
  const cert = await web.cert('download', { id: c.id });
  assert.equal((await request(19443, 'landing.test', cert))[0], 200);
  console.log('PASS HTTPS, SNI and certificate');
  await web.sites('save', {
    ...site,
    id: a.id,
    tls: 'manual',
    cert: c.id,
    port: 19443,
    force: true,
    plainPort: 19180,
    spa: true,
    routes,
  });
  const moved = await request(19180, 'landing.test', null, '/nested/abc?view=one');
  assert.equal(moved[0], 308);
  assert.equal(moved[2].location, 'https://landing.test:19443/nested/abc?view=one');
  await assert.rejects(web.sites('save', { ...site, name: 'collision' }));
  assert.equal((await request(19443, 'landing.test', cert, '/not-found'))[0], 200);
  assert.equal((await request(19443, 'landing.test', cert, '/.env'))[0], 403);
  console.log('PASS force HTTPS preserves URI, port conflict refused, protection before SPA');
  const secure = (path, method) => request(19443, 'landing.test', cert, path, method);
  const redirect = await request(19180, 'landing.test', null, '/api/list?page=2');
  assert.equal(redirect[0], 308);
  assert.equal(redirect[2].location, 'https://landing.test:19443/api/list?page=2');
  assert.equal((await secure('/api/users/list?page=2&tag=test', 'POST'))[1], 'from-upstream');
  assert.deepEqual(forwarded, { method: 'POST', path: '/users/list?page=2&tag=test' });
  assert.equal((await secure('/services/v1/info?view=long'))[1], 'from-upstream');
  assert.equal(forwarded.path, '/services/v1/info?view=long');
  assert.match((await secure('/apix'))[1], /landing\.test/);
  assert.match((await secure('/services/v10'))[1], /landing\.test/);
  assert.equal((await secure('/ready.txt'))[1], 'ready');
  console.log('PASS HTTPS path proxy before SPA, keep and strip prefixes, query and method preservation');
  await web.sites('policy', {
    id: a.id,
    addresses: '127.0.0.1/32',
    mode: 'allow',
    paths: '/reports /unpublished /api/blocked',
    limit: 3,
    readonly: true,
  });
  assert.equal((await request(19443, 'landing.test', cert, '/reports/last'))[0], 403);
  assert.equal((await request(19443, 'landing.test', cert, '/reports1'))[0], 200);
  assert.equal((await request(19443, 'landing.test', cert, '/', 'POST'))[0], 405);
  forwarded = undefined;
  assert.equal((await secure('/api/blocked/item'))[0], 403);
  assert.equal((await secure('/api/.env'))[0], 403);
  assert.equal((await secure('/api/orders', 'POST'))[0], 405);
  await web.sites('policy', { id: a.id, mode: 'deny', addresses: '127.0.0.1' });
  assert.equal((await request(19443, 'landing.test', cert))[0], 403);
  assert.equal((await secure('/api/health'))[0], 403);
  assert.equal(forwarded, undefined);
  await web.sites('policy', { id: a.id });
  assert.equal((await request(19443, 'landing.test', cert))[0], 200);
  console.log('PASS IP lists, path prefixes, read-only HTTP methods, restore defaults');
  const peer = await web.sites('save', {
    ...site,
    name: 'peer',
    port: 19444,
    tls: 'manual',
    cert: c.id,
  });
  const listed = async (id) => (await web.cert('list', {})).rows.find((x) => x.id === id);
  const renewal = {
    id: c.id,
    name: 'landing-renewed',
    scope: (await listed(c.id)).scope,
    mode: 'generate',
    confirm: true,
  };
  await web.sites('toggle', { id: peer.id });
  await assert.rejects(web.cert('replace', renewal), /绑定范围/);
  const current = await listed(c.id);
  assert.equal(current.bindings.length, 2);
  const renewed = await web.cert('replace', { ...renewal, scope: current.scope });
  const renewedPem = await web.cert('download', { id: renewed.id });
  assert.notEqual(renewed.fingerprint, c.fingerprint);
  assert.equal((await request(19443, 'landing.test', renewedPem))[3], renewed.fingerprint);
  assert.equal((await listed(c.id)).bindings.length, 0);
  assert.equal((await listed(renewed.id)).bindings.filter((s) => !s.active).length, 1);
  assert.equal(await web.cert('download', { id: c.id }), cert);
  await web.sites('toggle', { id: peer.id });
  assert.equal((await request(19444, 'landing.test', renewedPem))[3], renewed.fingerprint);
  console.log('PASS self-signed renewal, stale scope refusal, hot TLS switch and stopped-site binding');
  const imported = await web.cert('replace', {
    id: renewed.id,
    scope: (await listed(renewed.id)).scope,
    name: 'landing-imported',
    confirm: true,
    mode: 'import',
    certificate: cert,
    privateKey: fs.readFileSync(web.certificate(c.id).pem, 'utf8'),
  });
  const checkBoth = async () => {
    for (const port of [19443, 19444]) {
      assert.equal((await request(port, 'landing.test', cert))[3], imported.fingerprint);
    }
  };
  await checkBoth();
  // Simulate interruption between a live load and the management state commit.
  await web.send(web.format([]));
  await web.reconcile();
  await checkBoth();
  await stopGateway();
  child = startGateway();
  await waitForGateway();
  await checkBoth();
  assert.equal((await listed(imported.id)).bindings.length, 2);
  assert.equal((await request(19443, 'landing.test', cert, '/api/health'))[1], 'from-upstream');
  await web.sites('delete', { id: peer.id });
  console.log(
    'PASS PEM update for two active sites, served fingerprints, reconciliation and gateway restart',
  );
  await web.sites('save', { ...site, id: a.id, type: 'proxy', targets: '127.0.0.1:19189' });
  assert.equal((await request(19180))[1], 'from-upstream');
  console.log('PASS live proxy request');
  const primary = http.createServer((req, res) => res.end('from-primary'));
  primary.listen(19190, '127.0.0.1');
  await once(primary, 'listening');
  try {
    await web.sites('save', {
      ...site,
      id: a.id,
      type: 'proxy',
      targets: '127.0.0.1:19190,127.0.0.1:19189',
      balance: 'first',
      health: '/ready',
    });
    assert.equal((await request(19180))[1], 'from-primary');
  } finally {
    primary.close();
    primary.closeAllConnections();
  }
  assert.equal((await request(19180))[1], 'from-upstream');
  console.log('PASS active health configuration and fallback to second upstream');
  await web.sites('save', { ...site, id: a.id, type: 'redirect', redirect: 'https://example.org' });
  assert.equal((await request(19180))[2].location, 'https://example.org/');
  console.log('PASS redirect');
  await web.sites('save', { ...site, id: a.id });
  await web.sites('baseline', { id: a.id });
  await web.sites('lock', { id: a.id });
  await assert.rejects(files.handle('delete', { path: 'sites/landing/ready.txt' }));
  await web.sites('lock', { id: a.id });
  await files.handle('delete', { path: 'sites/landing/ready.txt' });
  assert.equal((await web.sites('integrity', { id: a.id })).length, 1);
  await files.handle('restore', { id: (await files.handle('trash', {}))[0].id });
  assert.equal((await web.sites('integrity', { id: a.id })).length, 0);
  console.log('PASS file recovery and integrity');
  await request(19180, 'landing.test', null, '/ready.txt?private-marker');
  await wait(400);
  const log = fs.readFileSync(join(web.gateway, a.id + '.json'), 'utf8');
  assert.ok(!log.includes('private-marker') && (await web.sites('logs', {})).length);
  console.log('PASS access statistics without query data');
  await web.sites('toggle', { id: a.id });
  assert.equal(web.list()[0].active, false);
  await web.sites('toggle', { id: a.id });
  assert.equal((await request(19180))[0], 200);
  await web.sites('delete', { id: a.id });
  assert.ok(fs.existsSync(join(files.root, 'sites', 'landing', 'index.html')));
  console.log('PASS stop, start, remove without deleting files');
} finally {
  origin.close();
  await stopGateway();
  fs.rmSync(root, { recursive: true, force: true });
}
