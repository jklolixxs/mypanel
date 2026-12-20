// HTTP smoke tests for catalog applications in the disposable QEMU guest.
// Database engines, Nextcloud and WordPress have dedicated integration tests.
import assert from 'node:assert/strict';
import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Docker, catalog } from '../lib/docker.mjs';

assert.equal(hostname(), 'mypanel-lab');
const docker = new Docker('/root/app-catalog');
const api = (op, params) => docker.handle(op, params || {});
const selected = process.argv.slice(2);
const apps = catalog.filter((x) => x.category !== '数据库' && !['nextcloud', 'wordpress'].includes(x.key));
assert.ok(selected.every((k) => apps.some((x) => x.key === k)));
const results = [];
const path = { grafana: '/api/health', prometheus: '/-/ready', vaultwarden: '/alive' };
const match = {
  node: /Node\.js ready/,
  php: /PHP ready/,
  nginx: /nginx/i,
  caddy: /caddy/i,
  python: /main\.py/,
  httpd: /works/i,
  adminer: /Adminer/i,
  grafana: /database/i,
  prometheus: /ready/i,
};
async function healthy(key, port) {
  const origin = 'http://127.0.0.1:' + port;
  const end = Date.now() + 480000;
  let status = 'no-response';
  while (Date.now() < end) {
    try {
      let dest = new URL(path[key] || '/', origin);
      for (let tries = 0; tries < 5; tries++) {
        const res = await fetch(dest, { redirect: 'manual', signal: AbortSignal.timeout(12000) });
        status = res.status;
        if (status >= 300 && status < 400) {
          await res.body?.cancel();
          const next = new URL(res.headers.get('location'), dest);
          assert.equal(next.origin, origin);
          dest = next;
          continue;
        }
        const content = await res.text();
        if (res.ok && content.trim().length && (!match[key] || match[key].test(content))) return status;
        break;
      }
    } catch {}
    await delay(1500);
  }
  throw Error('HTTP readiness timeout, last status ' + status);
}
for (const [i, a] of apps.entries()) {
  if (selected.length && !selected.includes(a.key)) continue;
  const name = 'trial-' + a.key + '-' + randomBytes(4).toString('hex');
  const port = 19600 + i;
  let id;
  try {
    id = (await api('install', { name, port, app: a.key })).id;
    const status = await healthy(a.key, port);
    const container = (await api('containers')).find((c) => c.id === id);
    assert.equal(container.state, 'running');
    assert.equal(container.app, a.key);
    const detail = await api('activity', { id, action: 'detail' });
    const listeners = detail.ports[a.port + '/tcp'];
    assert.ok(
      listeners.length && listeners.every((e) => e.HostIp === '127.0.0.1' && Number(e.HostPort) === port),
    );
    if (a.filename) {
      const read = await api('runtime', { id, action: 'read' });
      assert.equal(read.content, a.sample);
      assert.equal(read.filename, a.filename);
    }
    console.log('PASS ' + a.image + ' catalog install, HTTP ' + status + ', loopback and instance details');
  } catch (e) {
    console.log('FAIL ' + a.image + ' ' + String(e.message).slice(0, 140));
    results.push(a.key);
  } finally {
    if (id) {
      const item = (await api('containers')).find((c) => c.id === id);
      assert.equal(item.name, name);
      if (['running', 'restarting'].includes(item.state)) await api('activity', { id, action: 'stop' });
      await api('activity', { id, action: 'remove' });
      if (a.volume) await api('volumeRemove', { name: 'mp-' + name + '-data' });
    }
  }
}
if (results.length) {
  console.error('Failed catalog entries ' + results.join(' '));
  process.exitCode = 1;
} else console.log('PASS catalog test container and named volume cleanup');
