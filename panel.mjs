import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { Authenticator } from './lib/authenticator.mjs';
import { Monitor } from './lib/monitor.mjs';
import { Manager } from './lib/manage.mjs';
import { Notice, message } from './lib/base.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { equal, matches, token } from './security.mjs';

const types = new Map([
  ['', 'text/html; charset=utf-8'],
  ['panel.css', 'text/css; charset=utf-8'],
  ['panel.js', 'text/javascript; charset=utf-8'],
  ['mark.svg', 'image/svg+xml'],
  ['rack.svg', 'image/svg+xml'],
]);
for (const name of [
  'icons',
  'reference',
  'statistics',
  'common',
  'dashboard',
  'sites',
  'docker',
  'system',
  'extras',
  'term',
  'terminal',
  'database',
  'workspace',
  'xray',
])
  types.set(name + '.js', 'text/javascript; charset=utf-8');
for (const name of ['workspace', 'term']) types.set(name + '.css', 'text/css; charset=utf-8');
const assetPath = (path) => new URL('./ui/' + (path || 'index.html'), import.meta.url);
function acceptsGzip(value = '') {
  return value
    .toLowerCase()
    .split(',')
    .some((item) => {
      const [encoding, weight, ...rest] = item.trim().split(/\s*;\s*/);
      if (encoding !== 'gzip' || rest.length) return false;
      if (!weight) return true;
      return /^q=(?:1(?:\.0{1,3})?|0\.\d{1,3})$/.test(weight) && Number(weight.slice(2)) > 0;
    });
}
export function assets() {
  const cache = new Map();
  function variant(bytes) {
    return { bytes, etag: '"' + createHash('sha256').update(bytes).digest('base64url') + '"' };
  }
  function load(path) {
    const bytes = readFileSync(assetPath(path));
    const packed = gzipSync(bytes, { level: 6 });
    cache.set(path, { plain: variant(bytes), gzip: packed.length < bytes.length ? variant(packed) : null });
  }
  for (const path of ['', 'panel.js', 'panel.css', 'mark.svg', 'rack.svg']) load(path);
  return (path, req, res) => {
    if (!cache.has(path)) load(path);
    const file = cache.get(path);
    if (!path) {
      const nonce = token(18);
      const csp = String(res.getHeader('Content-Security-Policy') || '');
      res.setHeader(
        'Content-Security-Policy',
        csp.replace("style-src 'self'", "style-src 'self' 'nonce-" + nonce + "'"),
      );
      const html = Buffer.from(
        file.plain.bytes
          .toString()
          .replace('<script type="module"', '<script nonce="' + nonce + '" type="module"'),
      );
      const gz = acceptsGzip(req.headers['accept-encoding']);
      const data = gz ? gzipSync(html) : html;
      if (gz) res.setHeader('Content-Encoding', 'gzip');
      res.writeHead(200, { 'Content-Type': types.get(''), 'Content-Length': data.length });
      return res.end(data);
    }
    const compressed = file.gzip && acceptsGzip(req.headers['accept-encoding']);
    const { bytes, etag } = compressed ? file.gzip : file.plain;
    res.setHeader('Vary', 'Accept-Encoding');
    if (path) {
      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader('ETag', etag);
      if (req.headers['if-none-match'] === etag) return res.writeHead(304).end();
    }
    if (compressed) res.setHeader('Content-Encoding', 'gzip');
    res.writeHead(200, { 'Content-Type': types.get(path), 'Content-Length': bytes.length });
    res.end(bytes);
  };
}
const defaultMonitor = new Monitor();
export async function sample() {
  return defaultMonitor.sample();
}
export const metrics = (collect = sample) => {
  let pending,
    expires = 0;
  return () => {
    if (!pending || performance.now() >= expires) {
      expires = performance.now() + 2000;
      pending = collect().catch((e) => {
        expires = 0;
        throw e;
      });
    }
    return pending;
  };
};
const hash = (key) => createHash('sha256').update(key).digest('hex');
const lifetime = 8 * 60 * 60 * 1000;
function browserFamily(agent = '') {
  for (const [pattern, name] of [
    [/Edg[A-Za-z]*\//, 'Edge'],
    [/Firefox|FxiOS/, 'Firefox'],
    [/Chrome|CriOS/, 'Chromium'],
    [/Safari/, 'Safari'],
  ]) {
    if (pattern.test(agent)) return name;
  }
  return '其他客户端';
}
function sessions(now, manager) {
  const sessions = new Map();
  function forget(key) {
    manager.edge?.forget(key);
    manager.terminal.drop(key);
    manager.stream.drop(key);
    manager.tasks.uploads?.revoke(key);
    sessions.delete(key);
  }
  const expired = (s) => now() - s.last >= manager.settings.idle * 60000 || now() - s.start >= lifetime;
  const sweep = () => {
    for (const [k, s] of sessions) if (expired(s)) forget(k);
  };
  const timer = setInterval(sweep, 30000);
  timer.unref();
  return {
    open(host, old, ip, agent) {
      sweep();
      if (old) forget(hash(old));
      const id = token(32);
      if (sessions.size >= 32) forget(sessions.keys().next().value);
      const peer = ip.includes(':')
        ? ip.split(':').slice(0, 3).join(':') + '…'
        : ip.split('.').slice(0, 3).join('.') + '.*';
      // Reference is generated independently of all authentication material.
      sessions.set(hash(id), {
        host,
        ref: token(12),
        peer,
        client: browserFamily(agent),
        csrf: token(24),
        start: now(),
        last: now(),
        verified: now(),
      });
      return id;
    },
    get(id, host) {
      if (!id) return;
      const key = hash(id),
        s = sessions.get(key);
      if (!s || s.host !== host) return;
      if (expired(s)) {
        forget(key);
        return;
      }
      return s;
    },
    control(here, op, input) {
      sweep();
      if (!sessions.has(here)) throw new Notice('会话已结束。', 401);
      if (op === 'list') {
        return [...sessions]
          .map(([k, { ref, peer, client, start, last }]) => ({
            ref,
            peer,
            client,
            start,
            last,
            current: k === here,
          }))
          .sort((a, b) => Number(b.current) - Number(a.current) || b.last - a.last);
      }
      if (op !== 'revoke') throw new Notice('会话操作无效。');
      let removed = 0;
      for (const [k, s] of sessions)
        if (k !== here && (input.all === true || input.ref === s.ref)) {
          forget(k);
          removed++;
        }
      if (!removed) throw new Notice('该会话已结束或为当前会话，请刷新。', 409);
      return { removed };
    },
    changedFactor(here) {
      for (const [k, s] of sessions) {
        delete s.enroll;
        if (s !== here) forget(k);
      }
      here.verified = here.last = now();
    },
    close() {
      clearInterval(timer);
      for (const k of sessions.keys()) forget(k);
    },
    remove(id) {
      forget(hash(id));
    },
  };
}
function limiter(now) {
  const ips = new Map();
  let count = 0,
    until = 0,
    busy = 0;
  return async (ip, verify) => {
    if (now() >= until) {
      until = now() + 60000;
      count = 0;
      ips.clear();
    }
    if ((ips.get(ip) || 0) >= 5 || count >= 40 || busy >= 2) return 429;
    count++;
    ips.set(ip, (ips.get(ip) || 0) + 1);
    busy++;
    try {
      if (!(await verify())) return 401;
      ips.delete(ip);
      return 200;
    } finally {
      busy--;
    }
  };
}
async function form(req, max = 1024) {
  if (
    !/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '') ||
    req.headers['transfer-encoding'] ||
    !/^[1-9]\d{0,6}$/.test(req.headers['content-length'] || '') ||
    Number(req.headers['content-length']) > max
  )
    return;
  let body = '';
  req.setEncoding('utf8');
  for await (const part of req) {
    body += part;
    if (body.length > max) return;
  }
  try {
    return JSON.parse(body);
  } catch {
    return;
  }
}
export function panel(config, { now = Date.now, serve = assets(), read, manager } = {}) {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
  manager ??= new Manager(config, { dir });
  manager.start();
  read ??= () => manager.monitor.sample();
  const factor = new Authenticator(manager.dir, config.host, now);
  const limit = limiter(now),
    store = sessions(now, manager);
  const cookie = '__Secure-mypanel=';
  function describe(s, req) {
    return {
      csrf: s.csrf,
      totp: factor.enabled,
      unread: manager.alerts.count(),
      start: s.start,
      expires: s.start + lifetime,
      remaining: s.start + lifetime - now(),
      idle: manager.settings.idle,
      settings: manager.settings,
      fingerprint: config.x509.fingerprint256,
      validTo: config.x509.validTo,
      tls: req.panelProtocol || req.socket.getProtocol(),
    };
  }
  const flags = '; Path=/' + config.entry + '/; Secure; HttpOnly; SameSite=Strict';
  let active = 0;
  const handle = async (req, res, path) => {
    const h = req.headers,
      method = req.method,
      host = h.host,
      ip = req.panelPeer || req.socket.remoteAddress;
    const reply = (status, data) => {
      if (res.destroyed) return;
      const out = data === undefined ? '' : JSON.stringify(data);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(out);
    };
    if (method === 'GET' && types.has(path)) return serve(path, req, res);
    const write = ['api/login', 'api/logout', 'api/action', 'api/verify', 'api/factor'].includes(path);
    if (!(write ? method === 'POST' : method === 'GET' && ['api/session', 'api/overview'].includes(path)))
      return reply(404);
    if (
      h['x-mypanel'] !== '1' ||
      ((write || h.origin) && h.origin !== 'https://' + host) ||
      (h['sec-fetch-site'] && h['sec-fetch-site'] !== 'same-origin')
    )
      return reply(403);
    const value = (h.cookie || '')
      .split(/;\s*/)
      .find((part) => part.startsWith(cookie))
      ?.slice(cookie.length);
    const id = /^[\w-]{43}$/.test(value) ? value : null;
    if (path === 'api/login') {
      const input = await form(req);
      const second = typeof input?.challenge === 'string';
      if (
        !second &&
        (typeof input?.user !== 'string' ||
          typeof input.password !== 'string' ||
          input.user.length > 128 ||
          input.password.length > 256)
      )
        return reply(400);
      let status;
      try {
        status = await limit(ip, () =>
          second
            ? factor.finish(ip, host, input.challenge, input.code)
            : matches(config.auth, input.user, input.password),
        );
        if (status === 200 && !second && factor.enabled)
          return reply(202, { challenge: factor.issue(ip, host) });
      } catch {
        return reply(503, { error: '暂时无法验证身份，请联系服务器管理员。' });
      }
      if (status === 429) res.setHeader('Retry-After', '60');
      if (status !== 429) manager.audit('auth.login', status === 200, 'login', ip);
      if (status !== 200)
        return reply(
          status,
          second ? { error: '动态码无效、已使用或验证已过期。请使用新动态码，或返回重新登录。' } : undefined,
        );
      const key = store.open(host, id, ip, h['user-agent']);
      res.setHeader('Set-Cookie', cookie + key + flags + '; Max-Age=28800');
      return reply(200, describe(store.get(key, host), req));
    }
    const s = store.get(id, host);
    if (!s) return reply(401);
    if (write && !equal(h['x-csrf-token'], s.csrf)) return reply(403);
    if (path === 'api/logout') {
      store.remove(id);
      manager.audit('auth.logout', true, 'login', ip);
      res.setHeader('Set-Cookie', cookie + flags + '; Max-Age=0');
      return reply(204);
    }
    if (path === 'api/factor') {
      const input = await form(req, 2048);
      const action = input?.action;
      if (!['begin', 'activate', 'cancel', 'disable'].includes(action)) return reply(400);
      if (action === 'cancel') {
        factor.cancel(s, input.ref);
        return reply(204);
      }
      const audit = (ok) => manager.audit('auth.totp.' + action, ok, 'login', ip);
      try {
        if (action !== 'activate') {
          if (typeof input.password !== 'string' || input.password.length > 256) return reply(400);
          const result = await limit(ip, async () => {
            if (!(await matches(config.auth, config.auth.user, input.password)) || store.get(id, host) !== s)
              return false;
            if (action === 'disable') factor.disable(input.code);
            return true;
          });
          if (result !== 200) {
            audit(false);
            return reply(result === 401 ? 403 : result, {
              error: result === 429 ? '请求过于频繁，请稍后再试。' : '请核对管理密码。',
            });
          }
        }
        if (store.get(id, host) !== s) return reply(401);
        if (action === 'begin') {
          const setup = factor.begin(s);
          audit(true);
          return reply(200, setup);
        }
        if (action === 'activate') factor.activate(s, input);
        store.changedFactor(s);
        audit(true);
        return reply(200, { totp: factor.enabled });
      } catch (e) {
        audit(false);
        return reply(e instanceof Notice ? e.status : 500, { error: message(e) });
      }
    }
    if (path === 'api/verify') {
      const input = await form(req, 2048);
      if (typeof input?.password !== 'string' || input.password.length > 256) return reply(400);
      let code;
      try {
        code = await limit(
          ip,
          async () =>
            (await matches(config.auth, config.auth.user, input.password)) &&
            store.get(id, host) === s &&
            (!factor.enabled || factor.check(input.code)),
        );
      } catch {
        return reply(503);
      }
      if (store.get(id, host) !== s) return reply(401);
      if (code !== 429) manager.audit('auth.confirm', code === 200, 'login', ip);
      if (code !== 200)
        return reply(
          code === 401 ? 403 : code,
          code === 401 && factor.enabled ? { error: '密码或动态码无效，请使用新的动态码。' } : undefined,
        );
      s.last = s.verified = now();
      return reply(200, { ok: true });
    }
    if (h['x-panel-background'] !== '1') s.last = now();
    if (path === 'api/session') return reply(200, describe(s, req));
    if (path === 'api/overview') return reply(200, await read());
    if (active >= 12) return reply(429, { error: '请求过多，请稍后重试。' });
    active++;
    try {
      const input = await form(req, 5850000);
      if (!input) return reply(400, { error: '请求体为空、格式错误或超过单次请求大小限制。' });
      if (!store.get(id, host)) return reply(401);
      req.socket.setTimeout(325000);
      const owner = hash(id);
      const session = {
        owner,
        peer: ip,
        control: (op, p) => store.control(owner, op, p),
        alive: () => store.get(id, host) === s,
        elevated: now() - s.verified < 5 * 60000,
      };
      const result = await manager.dispatch(input, session, ip);
      if (!session.alive()) return reply(401);
      return reply(200, { result });
    } catch (e) {
      return reply(e instanceof Notice ? e.status : 500, { error: message(e) });
    } finally {
      active--;
      if (!req.socket.destroyed) req.socket.setTimeout(15000);
    }
  };
  handle.cleanup = () => {
    store.close();
    manager.close();
  };
  return handle;
}
