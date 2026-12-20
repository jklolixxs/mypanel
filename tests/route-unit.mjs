import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/base.mjs';
import { Files } from '../lib/files.mjs';
import { Sites } from '../lib/sites.mjs';

// The Linux service requires OpenSSL 3. On Windows an existing Git install
// often provides it without adding it to the global PATH.
if (process.platform === 'win32' && process.env.ProgramFiles) {
  const bin = join(process.env.ProgramFiles, 'Git', 'usr', 'bin');
  if (fs.existsSync(join(bin, 'openssl.exe'))) process.env.PATH += ';' + bin;
}

// Exercise the actual configuration writer and store without opening any sockets.
const root = fs.mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), '.route-'));
const dir = join(root, 'data');
const store = new Store(join(dir, 'state'));
const files = new Files(dir, store);
const web = new Sites(dir, store, files, { host: 'manager.test', port: 27547 });
let loads = 0;
web.send = async () => {
  loads++;
};
const config = () => fs.readFileSync(web.conf, 'utf8');
const site = { name: 'landing', domains: 'landing.test', port: 19180, type: 'static', spa: true };
const api = { path: '/api', target: '127.0.0.1:19189', strip: true };
const keep = { path: '/v1.0/items', target: 'http://127.0.0.1:19190/' };
const save = (data) => web.sites('save', { ...site, ...data });
try {
  const empty = config();
  const folder = join(files.root, 'sites', 'fresh');
  const originalSend = web.send;
  const originalSet = store.set;
  let live = empty;
  store.set = function (name, data) {
    if (name === 'sites') throw Error('synthetic site write failure');
    return originalSet.call(this, name, data);
  };
  try {
    const create = () => save({ name: 'fresh', domains: 'fresh.test' });
    web.send = async (body) => {
      live = body;
    };
    await assert.rejects(create(), /site write failure/);
    assert.equal(live, empty);
    assert.equal(fs.existsSync(folder), false);
    web.send = async (body) => {
      if (body === empty) throw Error('synthetic rollback failure');
      live = body;
    };
    await assert.rejects(create(), { status: 503, keepFiles: true, message: /回退未能确认/ });
    assert.ok(live.includes(folder));
    assert.equal(config(), empty);
    assert.deepEqual(web.list(), []);
    assert.match(fs.readFileSync(join(folder, 'index.html'), 'utf8'), /fresh\.test/);
  } finally {
    web.send = originalSend;
    store.set = originalSet;
  }
  console.log('PASS new site files are removed only after confirmed rollback');

  const { id } = await save({});
  const before = config();
  assert.doesNotMatch(before, /sitePath|reverse_proxy|strip_prefix/);
  const page = join(files.root, 'sites', site.name, 'index.html');
  const original = fs.readFileSync(page);
  const withRoutes = (routes) => save({ id, routes });
  await web.sites('baseline', { id });
  const baseline = web.list()[0].baseline;
  fs.appendFileSync(page, 'changed');
  const added = await withRoutes([api, keep, { ...api, path: '/apix' }]);
  assert.deepEqual(await web.sites('integrity', { id }), [{ path: '/index.html', change: '改动' }]);
  assert.equal(added.baseline, baseline);
  fs.writeFileSync(page, original);
  assert.deepEqual(await web.sites('integrity', { id }), []);
  console.log('PASS editing site routes preserves the original file baseline and pending changes');
  assert.deepEqual(added.routes[0], { ...api, target: 'http://127.0.0.1:19189' });
  assert.deepEqual(added.routes[1], { ...keep, target: 'http://127.0.0.1:19190', strip: false });
  const first = config();
  assert.match(first, /@sitePath0 path \/api \/api\/\*\n/);
  assert.match(
    first,
    /handle @sitePath0 \{\n +uri strip_prefix \/api\n +reverse_proxy http:\/\/127.0.0.1:19189/,
  );
  assert.match(first, /handle @sitePath1 \{\n +reverse_proxy http:\/\/127.0.0.1:19190/);
  assert.ok(first.indexOf('respond @private') < first.indexOf('handle @sitePath0'));
  assert.ok(first.indexOf('handle @sitePath2') < first.indexOf('try_files'));
  assert.deepEqual((await save({ id })).routes, added.routes);
  assert.equal(config(), first);
  await web.sites('policy', { id, readonly: true, paths: '/api/internal' });
  const guarded = config();
  assert.match(guarded, /@blockedPath path \/api\/internal \/api\/internal\/\*/);
  assert.ok(guarded.indexOf('respond @write 405') < guarded.indexOf('uri strip_prefix'));
  assert.equal(await web.sites('config', { id }), guarded);
  await web.sites('policy', { id });
  console.log('PASS static and SPA config, ordered site guards, exact path boundaries and legacy edits');

  const checkpoint = loads;
  for (const path of [
    '',
    '/',
    'api',
    '/api/',
    '///',
    '/api//x',
    '/api/*',
    '/a?b',
    '/a#b',
    '/a%20b',
    '/a b',
    '/api/.',
    '/api/../x',
    '/a\\b',
    '/x\ny',
    '/api/{x}',
    '/' + 'a'.repeat(160),
  ]) {
    await assert.rejects(withRoutes([{ ...api, path }]), /路径/);
  }
  for (const routes of [
    null,
    {},
    'api',
    [null],
    [api, api],
    [api, { ...api, path: '/API' }],
    [api, { ...api, path: '/api/v1' }],
    [{ ...api, path: '/api/v1' }, api],
    [{ ...api, strip: 'false' }],
    Array.from({ length: 9 }, (_, i) => ({ ...api, path: '/app' + i })),
  ]) {
    await assert.rejects(withRoutes(routes), /路径/);
  }
  for (const target of [
    '',
    '127.0.0.1:80',
    '127.0.0.1:27547',
    '127.0.0.1:19180',
    'http://other.test:8080',
    '127.0.0.1:3000/app',
    'http://127.0.0.1:3000/?a=1',
    '127.0.0.1:3000#x',
    'ftp://127.0.0.1:3000',
  ]) {
    await assert.rejects(withRoutes([{ ...api, target }]), /目标|上游/);
  }
  await assert.rejects(save({ id, type: 'proxy', routes: [api], targets: keep.target }), /静态网站/);
  assert.equal(loads, checkpoint);
  assert.equal(config(), first);
  console.log('PASS reject ambiguous paths, overlap, bad targets and invalid rule shapes before reload');

  const other = { name: 'other', domains: 'other.test', type: 'static', port: 19189 };
  await assert.rejects(save(other), /监听端口/);
  await withRoutes([]);
  assert.equal(config(), before);
  assert.deepEqual(fs.readFileSync(join(files.root, 'sites', site.name, 'index.html')), original);
  const peer = await save(other);
  await assert.rejects(withRoutes([api]), /监听端口/);
  await web.sites('toggle', { id: peer.id });
  await withRoutes([api]);
  await assert.rejects(web.sites('toggle', { id: peer.id }), /监听端口/);
  assert.equal(web.list().find((s) => s.id === peer.id).active, false);
  await web.sites('delete', { id: peer.id });
  const tls = { id, domains: 'landing.example.org', port: 443, tls: 'auto', force: true };
  await assert.rejects(save({ ...tls, plainPort: 19189 }), /监听端口/);
  await save({ ...tls, plainPort: 80 });
  assert.match(config(), /redir https:\/\/landing.example.org\{uri\} 308/);
  assert.match(config(), /https:\/\/landing.example.org:443 \{[\s\S]*handle @sitePath0/);
  console.log('PASS conflict checks on both sites, re-enable and HTTP redirect ports, safe rule removal');

  fs.mkdirSync(join(root, 'etc'));
  fs.writeFileSync(
    join(root, 'etc', 'upstreams.json'),
    JSON.stringify(['https://engine.test:8443', 'http://127.0.0.1', 'https://127.0.0.1']),
  );
  for (const target of ['http://127.0.0.1:80', 'https://127.0.0.1:443']) {
    await assert.rejects(save({ ...tls, plainPort: 80, routes: [{ ...api, target }] }), /监听端口/);
  }
  const approved = await withRoutes([{ path: '/service', target: 'https://engine.test:8443' }]);
  assert.equal(approved.routes[0].target, 'https://engine.test:8443');
  await assert.rejects(withRoutes([{ ...api, target: 'https://engine.test:8444' }]), /上游/);
  const last = config();
  const send = web.send;
  web.send = async () => {
    throw Error('synthetic reload failure');
  };
  await assert.rejects(withRoutes([]), /reload failure/);
  assert.equal(config(), last);
  assert.deepEqual(web.list()[0].routes, approved.routes);
  web.send = send;
  await save({ id, type: 'proxy', targets: api.target });
  assert.doesNotMatch(config(), /sitePath|strip_prefix|try_files/);
  await save({ id });
  assert.equal(config(), before);
  assert.equal(web.list()[0].baseline, baseline);
  console.log('PASS approved origins, failed reload, whole-site proxy and return to static mode');

  const cert = (op, data = {}) => web.handle('certs', op, data);
  const listed = async (id) => (await cert('list')).rows.find((item) => item.id === id);
  const fixture = async (domain) => cert('generate', { name: domain, domain });
  const originalCert = await fixture('landing.test');
  const different = await fixture('other.test');
  // Re-sign a certificate from an earlier release which only saved the SANs.
  const legacy = store.get('certs');
  delete legacy.find((item) => item.id === originalCert.id).domain;
  store.set('certs', legacy);
  assert.equal((await listed(originalCert.id)).domain, 'landing.test');
  const bind = { tls: 'manual', cert: originalCert.id };
  await save({ ...bind, id, domains: 'localhost' });
  const dormant = await save({ ...bind, name: 'dormant', port: 19181 });
  const proposal = async (id) => ({
    id,
    name: 'renewed',
    mode: 'generate',
    confirm: true,
    scope: (await listed(id)).scope,
  });
  const previous = await proposal(originalCert.id);
  await web.sites('toggle', { id: dormant.id });
  await assert.rejects(cert('replace', previous), /绑定范围/);
  await web.sites('lock', { id: dormant.id });
  await assert.rejects(cert('replace', await proposal(originalCert.id)), /写保护/);
  await web.sites('lock', { id: dormant.id });
  const next = await proposal(originalCert.id);
  await assert.rejects(cert('replace', { ...next, confirm: false }), /确认/);
  await assert.rejects(cert('replace', { ...next, scope: null }), /绑定范围/);
  const pair = async (item) => ({
    certificate: await cert('download', { id: item.id }),
    privateKey: fs.readFileSync(web.certificate(item.id).pem, 'utf8'),
  });
  const originalPem = await pair(originalCert);
  const wrongDomain = await pair(different);
  const replacement = { ...next, mode: 'import', ...originalPem };
  const snapshot = () => ({
    sites: web.list(),
    certs: store.get('certs'),
    folders: fs.readdirSync(web.certs).sort(),
    body: config(),
  });
  const unchanged = snapshot();
  const beforeLoad = loads;
  await assert.rejects(cert('replace', { ...replacement, ...wrongDomain }), /dormant/);
  await assert.rejects(cert('replace', { ...replacement, privateKey: wrongDomain.privateKey }), /私钥/);
  await assert.rejects(
    cert('replace', { ...replacement, certificate: originalPem.certificate + wrongDomain.certificate }),
    /证书链/,
  );
  const now = Date.now;
  try {
    for (const time of [originalCert.from - 1000, originalCert.until + 1000]) {
      Date.now = () => time;
      await assert.rejects(cert('replace', replacement), /已过期或尚未生效/);
    }
  } finally {
    Date.now = now;
  }
  assert.equal(loads, beforeLoad);
  assert.deepEqual(snapshot(), unchanged);
  console.log(
    'PASS scope confirmation, write protection, stopped-site coverage, key, chain and lifetime checks',
  );

  web.send = async () => {
    throw Error('synthetic reload rejection');
  };
  await assert.rejects(cert('replace', next), /reload rejection/);
  assert.deepEqual(snapshot(), unchanged);
  const attempts = [];
  web.send = async (body) => {
    attempts.push(body);
  };
  const set = store.set;
  store.set = function (name, data) {
    if (name === 'sites') throw Error('synthetic state write failure');
    return set.call(this, name, data);
  };
  try {
    await assert.rejects(cert('replace', next), /state write failure/);
  } finally {
    store.set = set;
    web.send = send;
  }
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[0], unchanged.body);
  assert.equal(attempts[1], unchanged.body);
  assert.deepEqual(snapshot(), unchanged);
  console.log(
    'PASS rejected Caddy config and post-load state write rollback preserve all old bindings and files',
  );

  const results = await Promise.allSettled([cert('replace', next), cert('replace', next)]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].status, 'rejected');
  assert.match(results[1].reason.message, /绑定范围/);
  const renewed = results[0].value;
  assert.notEqual(renewed.id, originalCert.id);
  assert.notEqual(renewed.fingerprint, originalCert.fingerprint);
  assert.equal(renewed.domain, 'landing.test');
  assert.equal(loads, beforeLoad + 1);
  assert.equal((await listed(originalCert.id)).bindings.length, 0);
  assert.equal((await listed(renewed.id)).bindings.length, 2);
  assert.equal(web.list().filter((s) => s.active).length, 1);
  assert.ok(web.list().every((s) => s.cert === renewed.id));
  assert.ok(config().includes(web.certificate(renewed.id).crt));
  assert.equal(config(), web.format(web.list()));
  assert.ok((await pair(originalCert)).privateKey === originalPem.privateKey);
  await web.sites('toggle', { id });
  const pausedLoads = loads;
  const imported = await cert('replace', {
    ...(await proposal(renewed.id)),
    ...originalPem,
    mode: 'import',
    name: 'imported',
  });
  assert.equal(loads, pausedLoads);
  assert.ok(web.list().every((s) => !s.active && s.cert === imported.id));
  assert.equal(imported.fingerprint, originalCert.fingerprint);
  await assert.rejects(cert('replace', await proposal(imported.id)), /自签证书/);
  await assert.rejects(cert('delete', { id: imported.id }), /已绑定/);
  await web.sites('toggle', { id });
  assert.equal(config(), web.format(web.list()));
  assert.ok(config().includes(web.certificate(imported.id).pem));
  const responses = [renewed, imported, await cert('list'), await cert('download', { id: imported.id })];
  assert.ok(!JSON.stringify(responses).includes('PRIVATE KEY'));
  assert.ok(!JSON.stringify(responses).includes('privateKey'));
  console.log(
    'PASS serialized replacement, old-key retention, offline rebind, activation and public-only data',
  );

  const reserved = await save({ name: 'reserved', domains: 'reserved.test', port: 19189 });
  await web.sites('toggle', { id: reserved.id });
  const peerSite = { name: 'plain', domains: 'plain.test', port: 19182 };
  const manual = { tls: 'manual', cert: imported.id };
  for (const proxy of [{ routes: [api] }, { type: 'proxy', targets: api.target }]) {
    const current = await save({ id, ...manual, ...proxy });
    try {
      Date.now = () => imported.from - 1000;
      await assert.rejects(save(peerSite), /尚未生效/);
      Date.now = () => imported.until + 1000;
      const plain = await save(peerSite);
      await save({ ...peerSite, id: plain.id, gzip: false });
      await web.sites('toggle', { id: plain.id });
      assert.ok((await web.sites('toggle', { id: plain.id })).active);
      assert.deepEqual(web.list().find((s) => s.id === id), current);
      const beforeRejects = loads;
      await assert.rejects(save({ ...peerSite, id: plain.id, port: 19189 }), /监听端口/);
      await assert.rejects(web.sites('toggle', { id: reserved.id }), /监听端口/);
      await assert.rejects(save({ ...peerSite, name: 'duplicate' }), /同一域名和端口/);
      await assert.rejects(save({ ...manual, name: 'newbinding', port: 19445, allowExpired: true }), /已过期/);
      await assert.rejects(save({ ...manual, id, ...proxy, gzip: false }), /已过期/);
      await assert.rejects(web.sites('toggle', { id: dormant.id }), /已过期/);
      assert.equal(loads, beforeRejects);
      await web.sites('delete', { id: plain.id });
    } finally {
      Date.now = now;
    }
  }
  console.log('PASS expired proxies permit unrelated sites while binding and port checks stay active');

  const activeCrt = web.certificate(imported.id).crt;
  const activePem = fs.readFileSync(activeCrt);
  try {
    // A different valid certificate for the same domain is not the original binding.
    fs.copyFileSync(web.certificate(renewed.id).crt, activeCrt);
    await assert.rejects(save({ ...manual, name: 'newbinding', port: 19445 }), /指纹/);
    await assert.rejects(save(peerSite), /指纹/);
  } finally {
    fs.writeFileSync(activeCrt, activePem);
  }
  console.log('PASS a changed certificate cannot be bound or treated as an unchanged proxy');
} finally {
  web.stop();
  fs.rmSync(root, { recursive: true, force: true });
}
