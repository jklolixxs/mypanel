// Disposable Linux guest only. Never imports a system Xray config or uses the system configuration directory.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { issue } from '../security.mjs';
import { digest, id, Notice } from '../lib/base.mjs';
import { Edge, initialRevision } from '../lib/edge.mjs';
import { eventClass } from '../lib/edge-runtime.mjs';
import { profile, summary, xrayConfig } from '../lib/edge-profile.mjs';
assert.equal(process.argv[2], '--isolated', 'Use a disposable Linux guest with dedicated loopback TCP 443.');
assert.equal(process.platform, 'linux');
assert(process.getuid() > 0, 'Use an unprivileged service account.');
process.umask(0o077);
const root = mkdtempSync(join(tmpdir(), 'edge-'));
const service = new Edge(root);
const config = {
  domain: 'portal.test',
  bind: 'local',
  webPort: 28443,
  xhttpPort: 28081,
  certId: id(),
  originSite: '',
  loglevel: 'warning',
  path: '/fixture-v1',
  visionId: randomUUID(),
  xhttpId: randomUUID(),
  shortId: randomBytes(8).toString('hex'),
};
let revision = initialRevision;
const invoke = async (op, input = {}) => {
  const result = await service.handle(op, { revision, ...input });
  revision = result.revision;
  return result;
};
async function reject(action, status) {
  await assert.rejects(action, (e) => e.status === status);
  assert.equal(service.status().revision, revision);
}
const pass = (s) => console.log('PASS', s);
try {
  // For tests in a minimal initramfs the harness provisions a fresh CA and a temporary server cert.
  let tls;
  if (process.argv[3] === '--fixture') {
    tls = {
      chain: readFileSync('/lab/site.pem', 'utf8') + readFileSync('/lab/ca.pem', 'utf8'),
      key: readFileSync('/lab/site.key', 'utf8'),
    };
  } else {
    issue(root, config.domain);
    tls = {
      chain: readFileSync(join(root, 'server.crt'), 'utf8'),
      key: readFileSync(join(root, 'server.key'), 'utf8'),
    };
  }
  await service.initialize();
  const entry = { config, tls, originPort: 0 };
  assert.equal(service.status().state, 'empty');
  await reject(() => invoke('start'), 409);
  await reject(() => invoke('validate', { ...entry, config: { ...config, domain: 'alternate.test' } }), 422);
  for (const bad of [
    { path: '/bad;return' },
    { path: '/x\nbad' },
    { bind: 'all' },
    { privateKey: 'bad' },
    { loglevel: 'debug' },
    { cmd: 'uname' },
    { shortId: '1' },
    { domain: 'a.test\nserver' },
    { webPort: '80' },
    { decryption: 'invalid' },
  ])
    await reject(() => invoke('apply', { ...entry, config: { ...config, ...bad } }), 400);
  await reject(() => invoke('apply', { ...entry, config: { ...config, webPort: config.xhttpPort } }), 409);
  await reject(() => service.handle('exec', {}), 400);
  assert.equal(readdirSync(join(root, 'versions')).length, 0);
  const p = profile(config);
  const rendered = xrayConfig(p);
  assert.equal(rendered.inbounds.length, 2);
  assert.equal(rendered.inbounds[0].streamSettings.realitySettings.xver, 1);
  assert.equal(rendered.inbounds[1].listen, '127.0.0.1');
  const hidden = [config.path, config.visionId, config.xhttpId, config.shortId, p.privateKey, tls.key];
  const checkRedaction = (value) => {
    const s = JSON.stringify(value);
    for (const v of hidden) assert(!s.includes(v), 'sensitive data returned');
  };
  checkRedaction(summary(p));
  checkRedaction(eventClass('error ' + hidden.join(' ')));
  pass('allowlists, identity and certificate checks, empty state, isolated inbounds and redaction');
  const pending = invoke('validate', entry);
  await reject(() => invoke('apply', entry), 409);
  assert.equal((await pending).valid, true);
  assert.equal(readdirSync(join(root, 'versions')).length, 0);
  const collision = createServer();
  collision.listen(config.xhttpPort, '127.0.0.1');
  await once(collision, 'listening');
  try {
    await reject(() => invoke('apply', entry), 409);
  } finally {
    collision.close();
    await once(collision, 'close');
  }
  const oldRevision = revision;
  await invoke('apply', entry);
  await reject(() => service.handle('start', { revision: oldRevision }), 409);
  assert.equal(service.status().state, 'stopped');
  const first = service.status().version;
  const firstDir = service.base(first);
  assert.equal(statSync(join(firstDir, 'xray.json')).mode & 0o077, 0);
  assert.equal(statSync(join(firstDir, 'site.key')).mode & 0o077, 0);
  pass('lock, port conflict, compare-and-swap revision, private version files and stopped apply');
  await invoke('start');
  assert.equal(service.status().state, 'running');
  const before = service.status().processes;
  const edit = { ...entry, config: { ...config, visionId: '', xhttpId: '', shortId: '', path: '/fixture-v2' } };
  await invoke('apply', edit);
  const next = service.status();
  assert.notEqual(next.processes.xray.pid, before.xray.pid);
  assert.equal(next.processes.web.pid, before.web.pid);
  assert.equal(service.load(first).p.privateKey, service.load(next.version).p.privateKey);
  const history = await service.handle('config', {});
  checkRedaction(history);
  assert.equal(history.previous.version, first);
  await invoke('rollback');
  assert.equal(service.status().version, first);
  pass('verified REALITY listener, gateway reload, identity retention, redacted config and explicit rollback');
  const raw = join(service.base(next.version), 'nginx.conf');
  const prior = readFileSync(raw);
  writeFileSync(raw, 'invalid');
  await reject(() => invoke('rollback'), 409);
  writeFileSync(raw, prior);
  const rt = service.runtime;
  const test = rt.test;
  rt.test = async () => {
    throw new Notice('fixture permission error', 403);
  };
  await reject(() => invoke('apply', edit), 403);
  rt.test = test;
  // Real race between preflight and reload. nginx -t accepts the syntax, but the master
  // cannot bind this port on SIGHUP. The old workers must not count as an acknowledgement.
  const ports = rt.ports.bind(rt);
  const taken = createServer((conn) => conn.destroy());
  rt.ports = async (candidate, active) => {
    await ports(candidate, active);
    taken.listen(candidate.p.webPort, '127.0.0.1');
    await once(taken, 'listening');
  };
  try {
    await reject(() => invoke('apply', { ...edit, config: { ...edit.config, webPort: 31443 } }), 504);
    assert.equal(service.status().state, 'running');
    assert.equal(await rt.generation(), first);
    assert.equal(service.status().version, first);
  } finally {
    rt.ports = ports;
    taken.close();
  }
  pass('actual OpenResty bind failure after syntax check restores the committed generation');
  const configure = rt.configure.bind(rt);
  let injected = true;
  rt.configure = async (g) => {
    await configure(g);
    if (injected) {
      injected = false;
      throw new Notice('fixture failed after reload', 502);
    }
  };
  await reject(() => invoke('apply', edit), 502);
  assert.equal(service.status().state, 'running');
  assert.equal(service.status().version, first);
  assert.equal(await rt.generation(), first);
  assert.equal(readdirSync(join(root, 'versions')).length, 2);
  pass(
    'tampering rejected, permission error simulated, failed post-reload health check restores previous disk and live state',
  );
  const original = service.status().processes.xray.pid;
  await invoke('restart');
  assert.notEqual(service.status().processes.xray.pid, original);
  const dead = rt.children.xray;
  const exited = once(dead, 'exit');
  dead.kill('SIGKILL');
  await exited;
  assert.equal(service.status().state, 'degraded');
  await invoke('restart');
  assert.equal(service.status().state, 'running');
  pass('unexpected child exit changes status and confirmed restart restores the instance');
  await service.close();
  await service.initialize();
  assert.equal(service.status().state, 'running');
  await invoke('stop');
  assert.equal(service.status().state, 'stopped');
  await reject(() => invoke('stop'), 409);
  const log = await service.handle('logs', {});
  assert(log.rows.some((x) => x.kind === 'restored'));
  checkRedaction(log);
  pass('restart, supervisor recovery, stop and categorized logs');
  await invoke('start');
  await service.close();
  for (const mismatch of [{ hostHash: digest(config.domain) }, { port: config.webPort }]) {
    const reserved = new Edge(root, undefined, '', mismatch);
    await reserved.initialize();
    assert.equal(reserved.status().state, 'degraded');
    assert(reserved.status().panelConflict);
    assert(!reserved.status().processes.xray.running && !reserved.status().processes.web.running);
    await reserved.close();
  }
  await service.initialize();
  assert.equal(service.status().state, 'running');
  pass('offline management address changes cannot reopen a conflicting listener during recovery');
  const last = service.status().version;
  await invoke('apply', edit);
  const broken = join(service.base(service.status().version), 'profile.json');
  writeFileSync(broken, '{');
  const view = await service.handle('config', {});
  assert.equal(view.activeUnavailable, true);
  assert.equal(view.previous.version, last);
  await reject(() => invoke('restart'), 409);
  await invoke('stop');
  await invoke('rollback');
  assert.equal(service.status().version, last);
  assert((await service.handle('config', {})).previousUnavailable);
  await invoke('start');
  await invoke('apply', edit);
  await service.close();
  writeFileSync(service.current, '{');
  const recovered = new Edge(root);
  try {
    await recovered.initialize();
    const state = recovered.status();
    assert.equal(state.state, 'stopped');
    assert.equal(state.version, last);
    assert.equal(state.recovered, true);
    assert.equal(readdirSync(join(root, 'versions')).length, 2);
    const fresh = await recovered.handle('start', { revision: state.revision });
    assert.equal(recovered.status().state, 'running');
    assert.equal(recovered.status().recovered, false);
    await recovered.handle('stop', { revision: fresh.revision });
    rmSync(recovered.current);
    await recovered.initialize();
    assert.equal(recovered.status().state, 'stopped');
    assert.equal(recovered.status().recovered, true);
    assert.equal(recovered.status().version, last);
  } finally {
    await recovered.close();
  }
  pass('unreadable active profile still allows stop and rollback, corrupt or missing pointer restores stopped');
} finally {
  await service.close();
  rmSync(root, { recursive: true, force: true });
}
