import { rig, check, rejects, fail } from './rig.mjs';
import { client } from './client.mjs';
import { join } from 'node:path';
import { Manager } from '../lib/manage.mjs';
import { panel, metrics } from '../panel.mjs';
import { gunzipSync } from 'node:zlib';
import { makeServer } from '../transport.mjs';
import { once } from 'node:events';
import { token } from '../security.mjs';

async function run() {
  const r = rig();
  try {
    const { c, password } = await r.run();
    const get = client(c);
    const body = { user: c.auth.user, password };
    await rejects(() => get('', { plain: true }), 'HTTP rejected');
    await rejects(() => get('', { ca: [] }), 'untrusted certificate rejected');
    check((await get('', { maxVersion: 'TLSv1.2' })).code === 200, 'TLS 1.2 allowed');
    for (const raw of [
      '/',
      '/panel.js',
      '/' + token(24) + '/',
      '/' + c.entry + '/../panel.json',
      '/' + c.entry + '/%2e%2e/server.key',
      '/api/session',
      '/' + c.entry + '/panel.js?other',
    ]) {
      const resp = await get('', { raw });
      if (resp.code !== 404 || resp.bytes.length) throw Error('wrong path');
    }
    check(true, 'wrong paths uniformly empty 404');
    check((await get('', { headers: { Host: 'unknown.invalid' } })).code === 404, 'reject unrelated host');
    const res = await get();
    const html = res.bytes.toString(),
      headers = res.headers;
    check(
      res.code === 200 &&
        headers['content-security-policy'].includes("frame-ancestors 'none'") &&
        headers['referrer-policy'] === 'no-referrer' &&
        headers['cache-control'] === 'no-store' &&
        headers['x-content-type-options'] === 'nosniff',
      'security headers'
    );
    check(
      ![password, c.auth.user, c.auth.digest, c.entry, 'http:', 'https:'].some((v) => html.includes(v)),
      'public HTML contains no credentials or network URLs'
    );
    const assets = [...html.matchAll(/(?:href|src)="\.\/([^"]+)"/g)].map((m) => m[1]);
    check(
      new Set(assets).size === 4 &&
        (await Promise.all(assets.map((n) => get(n)))).every(
          (x) => x.code === 200 && x.bytes.length && x.headers['content-type']
        ),
      'all relative assets'
    );
    const css = await get('panel.css');
    const gz = await get('panel.css', { headers: { 'Accept-Encoding': 'gzip, deflate' } });
    check(
      gz.headers['content-encoding'] === 'gzip' &&
        gunzipSync(gz.bytes).equals(css.bytes) &&
        gz.headers.vary === 'Accept-Encoding' &&
        gz.bytes.length < css.bytes.length,
      'gzip round-trip and vary'
    );
    check(
      (await get('panel.css', { headers: { 'Accept-Encoding': 'gzip;q=0, deflate' } })).bytes.equals(
        css.bytes
      ),
      'gzip opt-out'
    );
    const validator = { 'If-None-Match': gz.headers.etag };
    check(
      css.headers.etag !== gz.headers.etag &&
        css.headers['cache-control'] === 'private, no-cache' &&
        (await get('panel.css', { headers: validator })).code === 200 &&
        (await get('panel.css', { headers: { ...validator, 'Accept-Encoding': 'gzip' } })).code === 304,
      'per-encoding ETag'
    );
    let samples = 0;
    const read = metrics(async () => ++samples);
    await Promise.all([read(), read(), read()]);
    check(samples === 1, 'parallel sampling shared');
    check((await get('api/overview')).code === 401, 'private overview');
    check(
      (await get('api/login', { body, headers: { Origin: 'https://other.invalid' } })).code === 403 &&
        (await get('api/login', { body, headers: { 'X-Mypanel': '0' } })).code === 403,
      'login CSRF checks'
    );
    check((await get('api/login', { body: { password: 'x'.repeat(1200) } })).code === 400, 'request bound');
    const login = await get('api/login', { body });
    const setCookie = login.headers['set-cookie']?.[0] || '';
    check(
      login.code === 200 &&
        ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/' + c.entry + '/'].every((field) =>
          setCookie.split('; ').includes(field)
        ) &&
        !setCookie.includes('Domain='),
      'cookie attributes'
    );
    const h = { Cookie: setCookie.split(';')[0] };
    const session = JSON.parse((await get('api/session', { headers: h })).bytes);
    check(
      login.headers['cache-control'] === 'no-store' &&
        !login.headers['content-encoding'] &&
        JSON.parse(login.bytes).csrf === session.csrf,
      'sensitive responses uncached and uncompressed'
    );
    const info = JSON.parse((await get('api/overview', { headers: h })).bytes);
    check(
      session.fingerprint === c.x509.fingerprint256 &&
        info.memory[1] > 0 &&
        info.uptime >= 0 &&
        !JSON.stringify(info).includes(password),
      'authorized data'
    );
    const second = await get('api/login', { body, headers: { 'User-Agent': 'Firefox/140.0' } });
    const remote = { Cookie: second.headers['set-cookie'][0].split(';')[0] };
    const op = async (op, input = {}) =>
      get('api/action', { headers: { ...h, 'X-CSRF-Token': session.csrf }, body: { op, input } });
    const listRes = await op('sessions.list'),
      peers = JSON.parse(listRes.bytes).result;
    check(
      peers.length === 2 &&
        peers[0].current &&
        !peers[1].current &&
        peers[1].client === 'Firefox' &&
        peers.every((x) => x.peer === '127.0.0.*') &&
        ![password, session.csrf, h.Cookie.split('=')[1], remote.Cookie.split('=')[1]].some((x) =>
          listRes.bytes.includes(x)
        ),
      'login list uses independent references and masked network addresses'
    );
    check(
      (await op('sessions.revoke', { ref: peers[0].ref })).code === 409 &&
        (await op('sessions.revoke', { ref: peers[1].ref })).code === 200 &&
        (await get('api/session', { headers: remote })).code === 401 &&
        (await get('api/session', { headers: h })).code === 200,
      'single login revocation keeps current browser signed in'
    );
    check((await get('api/logout', { headers: h, body: {} })).code === 403, 'logout requires csrf');
    check(
      (await get('api/logout', { headers: { ...h, 'X-CSRF-Token': session.csrf }, body: {} })).code === 204 &&
        (await get('api/session', { headers: h })).code === 401,
      'logout invalidates server session'
    );
    for (let i = 0; i < 5; i++)
      if ((await get('api/login', { body: { ...body, password: token(24) } })).code !== 401)
        throw Error('wrong response');
    check(
      (await get('api/login', { body, headers: { 'X-Forwarded-For': '192.0.2.21' } })).code === 429,
      'login rate limit uses peer address'
    );
    await r.system.stop();
    let now = Date.now();
    r.system.server = makeServer(
      c,
      panel(c, { now: () => now, manager: new Manager(c, { dir: join(r.root, 'data') }) })
    );
    r.system.server.listen(c.port, '127.0.0.1');
    await once(r.system.server, 'listening');
    async function signin() {
      const x = await get('api/login', { body });
      return { Cookie: x.headers['set-cookie'][0].split(';')[0] };
    }
    let s = await signin();
    now += 900000;
    check((await get('api/session', { headers: s })).code === 401, 'idle timeout');
    s = await signin();
    for (let i = 0; i < 47; i++) {
      now += 600000;
      if ((await get('api/session', { headers: s })).code !== 200) throw Error('early expiry');
    }
    now += 600000;
    check((await get('api/session', { headers: s })).code === 401, 'absolute timeout');
    s = await signin();
    await r.system.stop();
    await r.system.activate(r.life.app, { active: true, enabled: true });
    check((await get('api/session', { headers: s })).code === 401, 'restart revokes cookies');
  } finally {
    await r.cleanup();
  }
}
run().catch(fail);
