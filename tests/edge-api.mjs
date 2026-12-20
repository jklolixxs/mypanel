import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fixture, sample } from './edge-fixture.mjs';
import { client } from './client.mjs';
import { initialRevision } from '../lib/edge.mjs';
import { id } from '../lib/base.mjs';
const pass = (s) => console.log('PASS ' + s);
const { r, c, password, advance, manager, certificate, collected } = await fixture();
try {
  const get = client(c);
  async function login() {
    const response = await get('api/login', { body: { user: c.auth.user, password } });
    assert.equal(response.code, 200);
    return {
      Cookie: response.headers['set-cookie'][0].split(';')[0],
      'X-CSRF-Token': JSON.parse(response.bytes).csrf,
    };
  }
  const h = await login(),
    other = await login();
  const config = sample(certificate.id);
  const sensitive = [password, config.visionId, config.xhttpId, config.shortId, config.path];
  const safe = (v) => {
    for (const s of sensitive) assert(!v.includes(s), 'secret disclosure');
  };
  const op = async (name, input = {}, code = 200, headers = h) => {
    const res = await get('api/action', {
      body: { op: name.includes('.') ? name : 'xray.' + name, input },
      headers,
    });
    safe(res.bytes.toString());
    assert.equal(res.code, code, name + ' HTTP ' + res.code);
    return res.bytes.length ? JSON.parse(res.bytes).result : undefined;
  };
  await op('status', {}, 401, {});
  await op('status', {}, 403, { Cookie: h.Cookie });
  await op('config', {}, 403, { ...h, Origin: 'https://wrong.test' });
  await op('logs', {}, 403, { ...h, 'X-Mypanel': '0' });
  await op('shell', {}, 404);
  await op('status', { name: 'fake' }, 400);
  manager.edge.enabled = false;
  assert.equal((await op('status')).state, 'disabled');
  await op('start', {}, 503);
  manager.edge.enabled = true;
  let revision = initialRevision;
  assert.equal((await op('status')).state, 'empty');
  assert.equal((await op('config')).certificates[0].id, certificate.id);
  pass('authenticated API, same origin, CSRF, operation allowlist and disabled state');
  const bad = (values, code) => op('validate', { revision, config: { ...config, ...values } }, code);
  await bad({ name: 'arg' }, 400);
  await bad({ webPort: c.port }, 409);
  await bad({ domain: 'unrelated.test' }, 422);
  await bad({ originSite: id() }, 409);
  await bad({ decryption: 'x'.repeat(17000) }, 413);
  await bad({ shortId: 'x' }, 400);
  await op('validate', { revision, config, tls: {} }, 400);
  assert.equal((await op('validate', { revision, config })).valid, true);
  advance(301000);
  await op('validate', { revision, config }, 428);
  await op('prepare', { revision, action: 'start' }, 428);
  assert.equal((await get('api/verify', { headers: h, body: { password } })).code, 200);
  assert.equal((await get('api/verify', { headers: other, body: { password } })).code, 200);
  pass('server-owned certificate, admin port, origin, expiry, re-verification and field checks');
  const prepare = async (action, args = {}) => (await op('prepare', { action, revision, ...args })).ticket;
  const args = { config };
  await op('apply', { revision, ...args }, 409);
  let ticket = await prepare('apply', args);
  await op('apply', { revision, ...args, ticket }, 409, other);
  await op('apply', { revision, config: { ...config, webPort: 32999 }, ticket }, 409);
  await op('apply', { revision, ...args, ticket }, 409);
  ticket = await prepare('apply', args);
  await op('stop', { revision, ticket }, 409);
  ticket = await prepare('apply', args);
  advance(60001);
  await op('apply', { revision, ...args, ticket }, 409);
  assert(!collected.includes('apply'));
  pass('session-bound, single-use, expiring and request-bound mutation tickets');
  const site = { name: 'example', type: 'static', domains: config.domain, port: 39819 };
  await op('sites.save', { ...site, loopback: 'true' }, 400);
  await op('sites.save', { ...site, loopback: true, port: 80 }, 400);
  const s = await op('sites.save', { ...site, loopback: true });
  await op('sites.save', { ...site, name: 'another', domains: 'second.test' }, 400);
  const conf = await op('sites.config', { id: s.id });
  assert.match(conf, /bind 127\.0\.0\.1/);
  assert.match(conf, /trusted_proxies static 127\.0\.0\.1/);
  config.originSite = s.id;
  await op('validate', { revision, config });
  const mutate = async (action, args = {}) => {
    const ticket = await prepare(action, args);
    const result = await op(action, { revision, ...args, ticket });
    revision = result.revision;
    return ticket;
  };
  ticket = await mutate('apply', args);
  await op('apply', { revision, ...args, ticket }, 409);
  assert.equal(collected.filter((o) => o === 'apply').length, 1);
  assert.equal((await op('config')).active.originPort, site.port);
  const publicBinding = { certId: certificate.id, originSite: s.id, domain: config.domain };
  assert.deepEqual((await op('sites.list')).edge, publicBinding);
  assert.deepEqual((await op('certs.list')).edge, publicBinding);
  await op('sites.toggle', { id: s.id }, 409);
  await op('sites.delete', { id: s.id }, 409);
  await op('sites.save', { ...site, id: s.id, loopback: false }, 409);
  await op('sites.save', { ...site, id: s.id, port: 31789 }, 409);
  await op(
    'sites.save',
    { ...site, id: s.id, routes: [{ path: '/bad', target: '127.0.0.1:' + config.xhttpPort }] },
    409,
  );
  await op('certs.delete', { id: certificate.id }, 409);
  pass('loopback-only origin, guard against deletion, unexpected rebinding, upstream loops and exposure');
  const logPath = manager.log;
  manager.log = manager.dir;
  try {
    const confirmation = await prepare('start');
    await op('start', { revision, ticket: confirmation }, 503);
    assert(!collected.includes('start'));
  } finally {
    manager.log = logPath;
  }
  pass('failed audit writes prevent a confirmed control operation from being sent');
  await mutate('start');
  assert.equal((await op('status')).state, 'running');
  const originalCall = manager.call;
  const normal = manager.config;
  manager.config = { ...normal, proxied: true };
  const incident = (key) => manager.alerts.rows.find((x) => !x.resolved && x.key === key);
  try {
    manager.call = async (...args) => {
      const result = await originalCall(...args);
      if (args[1] === 'status') return { ...result, state: 'degraded' };
      return result;
    };
    await manager.alerts.scan();
    const item = incident('edge-process');
    assert.equal(item.link, 'xray');
    manager.call = async () => {
      throw Error('fixture unavailable');
    };
    await manager.alerts.scan();
    assert(incident('edge-service'));
    assert.equal(incident('edge-process')?.id, item.id);
    assert((await op('certs.list')).edge.unavailable);
    manager.call = originalCall;
    await manager.alerts.scan();
    assert(!incident('edge-service') && !incident('edge-process'));
    pass('linked website and certificate inventory, process incident, missing sample and recovery');
  } finally {
    manager.config = normal;
    manager.call = originalCall;
  }
  await mutate('restart');
  await mutate('apply', { config: { ...config, originSite: '', path: '' } });
  await mutate('rollback');
  await mutate('stop');
  assert.equal((await op('status')).state, 'stopped');
  assert((await op('logs')).rows.length >= 5);
  const audit = await op('logs.panel');
  for (const name of [
    'status',
    'config',
    'validate',
    'start',
    'restart',
    'apply',
    'rollback',
    'stop',
    'logs',
    'prepare',
  ])
    assert(audit.some((row) => row.op === 'xray.' + name && row.ok));
  assert(audit.some((row) => row.op === 'xray.apply' && !row.ok));
  assert(audit.some((row) => row.op === 'xray.start' && row.scope === 'intent'));
  safe(fs.readFileSync(manager.log, 'utf8'));
  assert(!fs.readFileSync(manager.log, 'utf8').includes(ticket));
  pass('all control paths, positive and negative audit entries without submitted secrets');
  advance(61000);
  manager.edge.enabled = false;
  await op('sites.delete', { id: s.id });
  manager.edge.enabled = true;
  assert.match((await op('config')).bindingIssue, /网站来源/);
  await op('start', { revision, ticket: await prepare('start') }, 409);
  const unrelated = await op('sites.save', { ...site, name: 'second', domains: 'second.test' });
  await op('sites.delete', { id: unrelated.id });
  await mutate('apply', { config: { ...config, originSite: '' } });
  assert.equal((await op('config')).bindingIssue, '');
  assert.match((await op('config')).previousIssue, /网站来源/);
  await op('rollback', { revision, ticket: await prepare('rollback') }, 409);
  assert.equal((await op('status')).state, 'stopped');
  pass('stale origin after re-authorization blocks restart and rollback but permits unrelated website repairs');
  advance(61000);
  for (let i = 0; i < 90; i++) await op('status');
  await op('status', {}, 429);
  await op('status', {}, 200, other);
  advance(61000);
  await op('status');
  assert.equal((await get('api/logout', { headers: h, body: {} })).code, 204);
  await op('status', {}, 401);
  pass('per-session rate limit, renewal and logout');
} finally {
  await r.cleanup();
}
