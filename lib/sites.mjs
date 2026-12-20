import fs from 'node:fs';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { normalizeDomain } from '../ui/reference.js';
import { hostName, issue } from '../security.mjs';
import {
  Notice,
  ensure,
  text,
  number,
  slug,
  one,
  match,
  key,
  record,
  id,
  mkdir,
  atomic,
  digest,
  localRequest,
  readLines,
  readJSON,
} from './base.mjs';
import { inside, walkStatus } from './files.mjs';
import { SiteAnalytics } from './analytics.mjs';

export function domain(v) {
  text(v, 253, '域名');
  ensure(!/[\s\/\\:@#%?*"{}\[\]$]/.test(v), '请填写单个域名或 IPv4，不含协议、端口或路径。');
  const n = normalizeDomain(v);
  try {
    return hostName(n);
  } catch {
    throw new Notice('域名格式错误。');
  }
}
const hosts = (v) => [
  ...new Set(
    text(v, 1200, '域名')
      .split(/[\s,，]+/)
      .filter(Boolean)
      .map(domain),
  ),
];
const upstreamPort = (url) => +(url.port || (url.protocol === 'https:' ? 443 : 80));
function upstream(v, panelPort, approved) {
  let url;
  try {
    url = new URL(v.includes('://') ? v : 'http://' + v);
  } catch {
    throw new Notice('代理目标格式错误。');
  }
  ensure(
    ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.hash &&
      !url.search,
    '目标只支持 HTTP 或 HTTPS 主机与端口。',
  );
  const port = upstreamPort(url);
  ensure(
    port !== panelPort &&
      ((url.hostname === '127.0.0.1' && port >= 1024) ||
        (Array.isArray(approved) && approved.includes(url.origin))),
    '仅允许本机 127.0.0.1 的高端口或管理员核准的上游地址。',
  );
  return url.origin;
}
function pathRoutes(routes, panelPort, approved) {
  ensure(Array.isArray(routes) && routes.length <= 8, '每个静态网站最多配置 8 条路径代理。');
  const paths = [];
  return routes.map((rule, index) => {
    const label = '第 ' + (index + 1) + ' 条路径代理';
    const path = text(rule?.path, 160, label + '的路径前缀');
    ensure(
      /^\/[a-zA-Z0-9_-]+(?:[./][a-zA-Z0-9_-]+)*$/.test(path),
      label + '请使用 /api 或 /v1.0/files 这样的路径，不含末尾斜线、参数或通配符。',
    );
    // Caddy's path matcher ignores case. Reject ambiguous rules in either order.
    const prefix = path.toLowerCase() + '/';
    ensure(
      !paths.some((other) => prefix.startsWith(other) || other.startsWith(prefix)),
      label + '与其他规则重复或嵌套，请使用互不包含的路径。',
    );
    paths.push(prefix);
    const target = text(rule.target, 320, label + '的目标');
    ensure(
      /^(?:https?:\/\/)?[^/\\\s?#@]+\/?$/i.test(target),
      label + '的目标只填写主机和端口，可带 http:// 或 https://。',
    );
    ensure(rule.strip === undefined || typeof rule.strip === 'boolean', label + '的前缀处理方式无效。');
    return { path, target: upstream(target, panelPort, approved), strip: rule.strip === true };
  });
}
const hasProxy = (site) => site.type === 'proxy' || (site.type === 'static' && site.routes?.length);
function policy(input = {}) {
  const addresses = text(input.addresses || '', 4096, 'IP 列表', true)
    .split(/[\s,，]+/)
    .filter(Boolean);
  ensure(addresses.length <= 64, '一次最多配置 64 个地址段。');
  for (const part of addresses) {
    const [host, prefix, ...rest] = part.split('/'),
      family = isIP(host);
    ensure(family && !host.includes('%') && !rest.length, '请使用单个 IPv4、IPv6 地址或 CIDR。');
    if (prefix !== undefined) number(prefix, 0, family === 4 ? 32 : 128, '网络前缀');
  }
  const paths = text(input.paths || '', 2048, '路径列表', true)
    .split(/\s+/)
    .filter(Boolean);
  ensure(
    paths.length <= 30 &&
      paths.every((p) => /^\/[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(p) && !p.includes('..')),
    '拦截路径应当以 / 开头，不含参数或通配符，最多 30 项。',
  );
  const mode = one(input.mode || 'deny', ['allow', 'deny']);
  ensure(mode !== 'allow' || addresses.length, '仅放行指定地址时请先填写 IP 或 CIDR。');
  return {
    mode,
    addresses: [...new Set(addresses)],
    paths: [...new Set(paths)],
    limit: number(input.limit ?? 16, 1, 1024, '请求上限（MB）'),
    readonly: input.readonly === true,
  };
}
function endpoints(site) {
  return [
    { port: site.port, secure: site.tls !== 'off' },
    ...(site.force ? [{ port: site.plainPort, secure: false }] : []),
  ];
}
function certMeta(crt, pem) {
  let x;
  try {
    x = new X509Certificate(crt);
    ensure(x.checkPrivateKey(createPrivateKey(pem)), '证书与私钥不匹配。');
  } catch {
    throw new Notice('请提供有效的 PEM 证书链和匹配的无口令私钥。');
  }
  return {
    subject: x.subject,
    issuer: x.issuer,
    domains: x.subjectAltName || x.subject,
    fingerprint: x.fingerprint256,
    from: Date.parse(x.validFrom),
    until: Date.parse(x.validTo),
  };
}
function certificateScope(cert, sites) {
  const bindings = sites
    .filter((site) => site.tls === 'manual' && site.cert === cert.id)
    .map(({ id, name, domains, port, active, locked }) => ({
      id,
      name,
      domains,
      port,
      active,
      locked: !!locked,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const scope = digest(JSON.stringify([cert.id, cert.fingerprint, bindings]));
  return { bindings, scope };
}
function generatedHost(cert) {
  // Older releases recorded the SANs but not the domain passed to issue().
  const names = cert.domains.split(/,\s*/).map((s) => s.replace(/^(DNS:|IP Address:)/, ''));
  return domain(cert.domain || names.find((s) => s !== 'localhost' && s !== '127.0.0.1') || 'localhost');
}
function validateCoverage(x, domains, { name = '', allowExpired = false } = {}) {
  const now = Date.now();
  ensure(
    (allowExpired || Date.parse(x.validTo) > now) && Date.parse(x.validFrom) <= now,
    '证书已过期或尚未生效。',
  );
  ensure(
    domains.every((d) =>
      isIP(d)
        ? x.checkIP(d)
        : x.checkHost(d, { partialWildcards: false, subject: name ? 'never' : 'default' }),
    ),
    name ? '新证书无法覆盖站点“' + name + '”的全部域名。' : '证书无法覆盖全部域名。',
  );
}
function validateReplacement(cert, bindings) {
  const blocks = cert.match(/-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\s]+-----END CERTIFICATE-----/g);
  ensure(
    blocks && blocks.join('').replace(/\s/g, '') === cert.replace(/\s/g, ''),
    '请只提供 PEM 格式的站点证书和中间证书。',
  );
  let chain;
  try {
    chain = blocks.map((block) => new X509Certificate(block));
  } catch {
    throw new Notice('证书链中有无法解析的证书。');
  }
  const leaf = chain[0];
  ensure(leaf.subjectAltName, '请使用包含域名或 IP 备用名称的站点证书。');
  for (const [i, x] of chain.entries()) {
    validateCoverage(x, []);
    if (i) {
      const child = chain[i - 1];
      ensure(
        x.ca && child.checkIssued(x) && child.verify(x.publicKey),
        '证书链不匹配，请按站点证书、签发它的中间证书的顺序填写。',
      );
    }
  }
  for (const site of bindings) validateCoverage(leaf, site.domains, { name: site.name });
}
const defaultHTML = (site) =>
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
  site.domains[0] +
  '</title><h1>' +
  site.domains[0] +
  '</h1><p>站点已发布。从 mypanel 文件管理中编辑 index.html。</p></html>\n';
export const initialCaddy = (dir) =>
  '{\n  admin unix/' +
  dir +
  '/gateway/admin.sock\n  persist_config off\n  auto_https disable_redirects\n  skip_install_trust\n  log default {\n    level ERROR\n    output discard\n  }\n}\n';
export class Sites {
  constructor(dir, store, files, config) {
    this.dir = dir;
    this.store = store;
    this.files = files;
    this.config = config;
    this.gateway = mkdir(join(dir, 'gateway'));
    this.certs = mkdir(join(dir, 'certs'));
    this.traffic = new SiteAnalytics(dir, this.gateway, () => this.list());
    this.socket = join(this.gateway, 'admin.sock');
    this.conf = join(this.gateway, 'Caddyfile');
    if (!fs.existsSync(this.conf)) atomic(this.conf, initialCaddy(dir));
  }
  list() {
    return this.store.get('sites');
  }
  start() {
    this.traffic.start();
  }
  stop() {
    this.traffic.stop();
  }
  certificate(v) {
    const d = join(this.certs, key(v));
    return { dir: d, crt: join(d, 'server.crt'), pem: join(d, 'server.key') };
  }
  validateCert(site, options) {
    if (site.tls === 'off') return;
    if (site.tls === 'auto') {
      ensure(
        site.port === 443 &&
          site.domains.every(
            (d) => !isIP(d) && d.includes('.') && !/\.(?:local|invalid|test|localhost|example)$/.test(d),
          ),
        '自动申请需要公网域名和 443 端口。',
      );
      return;
    }
    const cert = record(this.store.get('certs'), site.cert),
      paths = this.certificate(cert.id),
      x = new X509Certificate(fs.readFileSync(paths.crt));
    ensure(x.fingerprint256 === cert.fingerprint, '证书指纹与登记信息不符，请核对证书。');
    validateCoverage(x, site.domains, options);
  }
  check(site, all, options) {
    ensure(!site.loopback || (site.tls === 'off' && !site.force && site.port >= 1024 &&
      ['static', 'proxy'].includes(site.type)), '仅本机访问要求静态或代理站点使用 HTTP 高端口。');
    ensure(site.domains.length > 0 && site.domains.length <= 16, '一个站点最多绑定 16 个域名。');
    ensure(
      site.port !== this.config.port &&
        site.domains.every((v) => v !== this.config.host || isIP(v) || v === 'localhost'),
      '请使用独立于面板的站点域名和端口。',
    );
    ensure(!site.domains.includes(this.config.host), '不能与面板共用主机名或 IP，请配置独立域名。');
    ensure(!all.some((x) => x.id !== site.id && x.name === site.name), '站点名称已使用。');
    this.validateCert(site, options);
    ensure(
      !site.force ||
        (site.tls !== 'off' && site.plainPort !== site.port && this.config.port !== site.plainPort),
      '请为 HTTP 跳转和 HTTPS 服务指定不同的可用端口。',
    );
    for (const other of all) {
      if (other.id === site.id || !site.active || !other.active) continue;
      for (const x of endpoints(site))
        for (const y of endpoints(other)) {
          if (x.port !== y.port) continue;
          ensure(!!site.loopback === !!other.loopback, '仅本机访问的站点不能与对外站点共用端口。');
          ensure(x.secure === y.secure, '该端口已在使用不同的协议。');
          ensure(!other.domains.some((v) => site.domains.includes(v)), '同一域名和端口已经绑定。');
        }
    }
    if (hasProxy(site)) {
      const targets = site.type === 'proxy' ? site.targets : site.routes.map((rule) => rule.target);
      for (const target of targets) {
        const u = new URL(target);
        ensure(
          u.hostname !== '127.0.0.1' ||
            ![...all.filter((x) => x.active && x.id !== site.id), site].some((x) =>
              endpoints(x).some((e) => e.port === upstreamPort(u)),
            ),
          '代理目标不能指向本机托管站点的监听端口。',
        );
      }
    }
  }
  format(sites) {
    const ports = new Set(sites.filter(s => s.active && s.loopback).map(s => s.port));
    const servers = [...ports].map(port => [
      '  servers 127.0.0.1:' + number(port, 1024) + ' {',
      '    trusted_proxies static 127.0.0.1',
      '    trusted_proxies_strict',
      '    client_ip_headers X-Real-IP',
      '  }',
    ].join('\n')).join('\n');
    const blocks = [servers ? initialCaddy(this.dir).slice(0, -2) + servers + '\n}\n' : initialCaddy(this.dir)];
    for (const site of sites.filter((s) => s.active)) {
      const prefix = site.tls === 'off' ? 'http://' : 'https://';
      const block = [site.domains.map((n) => prefix + n + ':' + site.port).join(', ') + ' {'];
      if (site.loopback) block.push('  bind 127.0.0.1');
      if (site.force) {
        for (const host of site.domains) {
          blocks.push(
            'http://' +
              host +
              ':' +
              site.plainPort +
              ' {\n  redir https://' +
              host +
              (site.port === 443 ? '' : ':' + site.port) +
              '{uri} 308\n}',
          );
        }
      }
      if (site.tls === 'manual') {
        const { crt, pem } = this.certificate(site.cert);
        block.push('  tls ' + crt + ' ' + pem);
      }
      if (site.gzip) block.push('  encode gzip');
      block.push(
        '  header {',
        '    -Server',
        '    X-Content-Type-Options nosniff',
        '    Referrer-Policy strict-origin-when-cross-origin',
        '  }',
      );
      block.push('  route {');
      if (site.guard) {
        const rules = site.policy || policy();
        block.push(
          '    @private path_regexp blocked (?i)(^|/)([.](git|env|svn|htaccess|ssh)([.][^/]*)?|wp-config[.]php)(/|$)',
          '    respond @private 403',
          '    request_body {',
          '      max_size ' + rules.limit + 'MB',
          '    }',
        );
        if (rules.paths.length)
          block.push(
            '    @blockedPath path ' + rules.paths.map((v) => v + ' ' + v + '/*').join(' '),
            '    respond @blockedPath 403',
          );
        if (rules.addresses.length)
          block.push(
            '    @blockedIp ' +
              (rules.mode === 'allow' ? 'not ' : '') +
              (site.loopback ? 'client_ip ' : 'remote_ip ') +
              rules.addresses.join(' '),
            '    respond @blockedIp 403',
          );
        if (rules.readonly) block.push('    @write not method HEAD GET OPTIONS', '    respond @write 405');
      }
      if (site.type === 'static') {
        // Match whole path segments before SPA rewrites. The outer route applies
        // all site guards to the original URL before a prefix can be stripped.
        for (const [i, rule] of (site.routes || []).entries()) {
          const matcher = '@sitePath' + i;
          block.push(
            '    ' + matcher + ' path ' + rule.path + ' ' + rule.path + '/*',
            '    handle ' + matcher + ' {',
          );
          if (rule.strip) block.push('      uri strip_prefix ' + rule.path);
          block.push('      reverse_proxy ' + rule.target, '    }');
        }
        block.push('    root * ' + join(this.files.root, 'sites', site.name));
        if (site.spa) block.push('    try_files {path} /index.html');
        block.push('    file_server {', '      hide .mp-* .git .env', '    }');
      } else if (site.type === 'redirect') {
        block.push('    redir ' + site.redirect + '{uri} 308');
      } else {
        block.push(
          '    reverse_proxy ' + site.targets.join(' ') + ' {',
          '      lb_policy ' + (site.balance || 'round_robin'),
          '      fail_duration 10s',
          '      lb_try_duration 3s',
        );
        if (site.health)
          block.push(
            '      health_uri ' + site.health,
            '      health_interval 30s',
            '      health_timeout 3s',
          );
        block.push('    }');
      }
      block.push('  }');
      block.push(
        '  log {',
        '    output file ' + join(this.gateway, site.id + '.json') + ' {',
        '      roll_size 2MiB',
        '      roll_keep 3',
        '      mode 0600',
        '    }',
        '    format filter {',
        '      wrap json',
        '      request>headers delete',
        '      request>uri delete',
        '      request>tls delete',
        '      request>remote_ip delete',
        '      request>client_ip delete',
        '      request>remote_port delete',
        '      resp_headers delete',
        '    }',
        '  }',
        '}',
      );
      blocks.push(block.join('\n'));
    }
    return blocks.join('\n\n') + '\n';
  }
  async send(body) {
    const r = await localRequest(this.socket, '/load', body, {
      type: 'text/caddyfile',
      timeout: 20000,
      unavailable: '网站服务未启动，请在终端检查 mypanel-web.service 和 Caddy。',
    });
    if (r.code !== 200) {
      const msg = /address already in use/i.test(r.data)
        ? '监听端口已占用，请更换端口。'
        : /permission denied/i.test(r.data)
          ? '网站服务没有绑定端口或访问站点文件的权限。'
          : 'Caddy 未接受新配置，请核对域名、证书、端口和代理目标。';
      throw new Notice(msg, 409);
    }
  }
  async ready() {
    if (!fs.existsSync(this.socket)) return false;
    return localRequest(this.socket, '/config/admin/listen', undefined, { timeout: 1500 })
      .then((r) => r.code === 200)
      .catch(() => false);
  }
  async reconcile() {
    // The manager can stop between /load and the disk commit. The running
    // gateway may then differ from both files, even if they agree with each other.
    return this.store.lock('web', async () => {
      const next = this.format(this.list());
      if (fs.existsSync(this.socket)) await this.send(next);
      if (fs.readFileSync(this.conf, 'utf8') !== next) atomic(this.conf, next);
    });
  }
  async apply(rows) {
    await this.edge?.guard(rows);
    const old = fs.readFileSync(this.conf, 'utf8'),
      next = this.format(rows);
    let loaded = false,
      written = false;
    try {
      await this.send(next);
      loaded = true;
      atomic(this.conf, next);
      written = true;
      this.store.set('sites', rows);
    } catch (e) {
      // A transport timeout can also mean Caddy accepted the new generation.
      if (!loaded && (e.status !== 503 || !fs.existsSync(this.socket))) throw e;
      let failed = false;
      if (written) {
        try {
          atomic(this.conf, old);
        } catch {
          failed = true;
        }
      }
      try {
        await this.send(old);
      } catch {
        failed = true;
      }
      if (failed) {
        const error = new Notice('网站配置回退未能确认，已保留相关文件。请检查 Caddy 服务后重新加载。', 503);
        error.keepFiles = true;
        throw error;
      }
      throw e;
    }
  }
  getLogs(site) {
    return readLines(join(this.gateway, key(site.id) + '.json'), 800)
      .filter((x) => Number.isFinite(x?.ts) && x.ts > 0)
      .map((x) => ({
        name: site.name,
        at: Math.round(x.ts * 1000),
        status: x.status,
        bytes: x.size,
        time: Math.round(x.duration * 1000),
        method: x.request?.method,
        host: x.request?.host,
      }));
  }
  analytics(p) {
    return this.traffic.query(p);
  }
  async sites(op, p) {
    const rows = this.list();
    if (op === 'list')
      return {
        rows,
        ready: await this.ready(),
        certs: this.store.get('certs'),
        templates: this.store.get('templates'),
      };
    if (op === 'logs')
      return (p.id ? [record(rows, p.id)] : rows)
        .flatMap((x) => this.getLogs(x))
        .sort((a, b) => b.at - a.at)
        .slice(0, 1000);
    if (op === 'analytics') return this.analytics(p);
    if (op === 'stats') {
      const byId = new Map(rows.map((x) => [x.id, x]));
      return (await this.analytics(p)).rows.map((x) => ({
        ...x,
        targets: byId.get(x.id).targets,
        active: byId.get(x.id).active,
      }));
    }
    if (op === 'save') {
      const current = p.id ? record(rows, p.id) : null;
      ensure(!current?.locked, '请先解除写保护。');
      ensure(p.loopback === undefined || typeof p.loopback === 'boolean', '网站监听范围无效。');
      const item = {
        id: current?.id || id(),
        name: current?.name || slug(p.name),
        created: current?.created || Date.now(),
        ...(current?.baseline && { baseline: current.baseline }),
        domains: hosts(p.domains),
        loopback: p.loopback === undefined ? !!current?.loopback : p.loopback === true,
        port: number(p.port),
        tls: one(p.tls || 'off', ['off', 'manual', 'auto']),
        cert: p.tls === 'manual' ? key(p.cert) : null,
        force: !!p.force && p.tls !== 'off',
        plainPort: p.force ? number(p.plainPort || 80) : 80,
        policy: current?.policy || policy(),
        type: one(p.type, ['static', 'proxy', 'redirect']),
        active: current?.active ?? true,
        guard: p.guard !== false,
        gzip: p.gzip !== false,
        spa: !!p.spa,
        targets: [],
        redirect: '',
      };
      if (item.type === 'static') {
        // Older clients omit routes when editing unrelated site settings.
        const routes = p.routes === undefined ? current?.routes || [] : p.routes;
        if (!Array.isArray(routes) || routes.length) {
          const approved = readJSON(join(this.dir, '..', 'etc', 'upstreams.json'), []);
          item.routes = pathRoutes(routes, this.config.port, approved);
        }
      } else {
        ensure(
          p.routes === undefined || (Array.isArray(p.routes) && !p.routes.length),
          '路径代理仅适用于静态网站。',
        );
      }
      if (item.type === 'proxy') {
        item.balance = one(
          p.balance || 'round_robin',
          ['round_robin', 'least_conn', 'first', 'random'],
          '分流策略',
        );
        item.health = p.health
          ? match(p.health, /^\/[a-z0-9_./-]{0,160}$/i, '检查路径须以 / 开头，不含参数。')
          : '';
        const approved = readJSON(join(this.dir, '..', 'etc', 'upstreams.json'), []);
        item.targets = text(p.targets, 1300, '代理目标')
          .split(/[\s,，]+/)
          .filter(Boolean)
          .map((v) => upstream(v, this.config.port, approved));
        ensure(
          item.targets.length &&
            item.targets.length <= 8 &&
            new Set(item.targets.map((x) => new URL(x).protocol)).size === 1,
          '需要 1 到 8 个同协议上游。',
        );
      }
      if (item.type === 'redirect') {
        const v = match(
          p.redirect,
          /^https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?\/?$/,
          '跳转地址须为 http(s)://域名，可含端口。',
        );
        try {
          const u = new URL(v);
          domain(u.hostname);
          ensure(!item.domains.includes(u.hostname), '请勿跳转到同一域名。');
          item.redirect = u.origin;
        } catch {
          throw new Notice('跳转目标无效或存在循环。');
        }
      }
      this.check(item, rows);
      const revised = current ? rows.map((x) => (x === current ? item : x)) : [item, ...rows];
      // Recheck proxy conflicts without requiring an unchanged active binding to be renewed.
      for (const other of revised)
        if (other !== item && other.active && hasProxy(other))
          this.check(other, revised, { allowExpired: true });
      const rel = 'sites/' + item.name,
        folder = join(this.files.root, rel);
      let fresh = false;
      if (item.type === 'static') {
        if (!fs.existsSync(folder)) {
          const template = p.template
            ? record(this.store.get('templates'), p.template).content
            : defaultHTML(item);
          fs.mkdirSync(inside(this.files.root, rel, { newFile: true }), { mode: 0o700 });
          fresh = true;
          try {
            atomic(join(folder, 'index.html'), template.replaceAll('{{domain}}', item.domains[0]));
          } catch (e) {
            fs.rmdirSync(folder);
            throw e;
          }
        } else inside(this.files.root, rel, { folder: true });
      }
      try {
        await this.apply(revised);
      } catch (e) {
        if (fresh && !e.keepFiles) {
          try {
            fs.unlinkSync(join(folder, 'index.html'));
            fs.rmdirSync(folder);
          } catch {}
        }
        throw e;
      }
      return item;
    }
    const item = record(rows, p.id),
      rel = 'sites/' + item.name;
    if (['baseline', 'integrity', 'lock'].includes(op)) {
      ensure(item.type === 'static', '仅支持静态站点。');
      if (op === 'lock') {
        item.locked = !item.locked;
        this.store.set('sites', rows);
        return item;
      }
      const hashes = walkStatus(inside(this.files.root, rel, { folder: true }));
      const name = 'hash-' + item.id;
      if (op === 'baseline') {
        this.store.set(name, hashes);
        item.baseline = Date.now();
        this.store.set('sites', rows);
        return { count: Object.keys(hashes).length };
      }
      ensure(item.baseline, '请先创建基线。');
      const old = this.store.get(name, {});
      return [...new Set([...Object.keys(old), ...Object.keys(hashes)])]
        .filter((k) => old[k] !== hashes[k])
        .map((k) => ({ path: k, change: !old[k] ? '新增' : !hashes[k] ? '移除' : '改动' }));
    }
    if (op === 'delete') {
      ensure(!item.locked, '请先解除写保护。');
      await this.apply(rows.filter((s) => s !== item));
      await this.traffic.remove(item.id);
      return {};
    }
    if (op === 'toggle') {
      item.active = !item.active;
      if (item.active) {
        this.check(item, rows);
        for (const other of rows)
          if (other !== item && other.active && hasProxy(other))
            this.check(other, rows, { allowExpired: true });
      }
      await this.apply(rows);
      return item;
    }
    if (op === 'policy') {
      item.policy = policy(p);
      item.guard = true;
      await this.apply(rows);
      return item;
    }
    if (op === 'guard') {
      item.guard = !item.guard;
      await this.apply(rows);
      return item;
    }
    if (op === 'config') return this.format([item]);
    throw new Notice('网站操作无效。');
  }
  async cert(op, p) {
    const rows = this.store.get('certs');
    if (op === 'list') {
      const sites = this.list();
      return {
        rows: rows.map((cert) => ({
          ...cert,
          ...certificateScope(cert, sites),
          ...(cert.type === 'generate' ? { domain: generatedHost(cert) } : {}),
        })),
        automatic: sites
          .filter((x) => x.tls === 'auto')
          .flatMap((x) =>
            x.domains.map((d) => {
              const base = join(this.gateway, 'state', 'caddy', 'certificates');
              let meta = null;
              if (fs.existsSync(base))
                for (const issuer of fs.readdirSync(base)) {
                  const f = join(base, issuer, d, d + '.crt');
                  try {
                    const cert = new X509Certificate(fs.readFileSync(f));
                    meta = {
                      until: Date.parse(cert.validTo),
                      issuer: cert.issuer,
                      fingerprint: cert.fingerprint256,
                    };
                    break;
                  } catch {}
                }
              return { domain: d, active: x.active, site: x.name, ...meta };
            }),
          ),
      };
    }
    if (op === 'generate' || op === 'import') return this.installCert(rows, op, p);
    const item = record(rows, p.id);
    if (op === 'replace') {
      const sites = this.list();
      const { bindings, scope } = certificateScope(item, sites);
      ensure(p.confirm === true, '请先确认更新范围。');
      ensure(p.scope === scope, '证书绑定范围已变更，请刷新证书页并重新核对。', 409);
      ensure(!bindings.some((s) => s.locked), '请先解除绑定站点的写保护。');
      const mode = one(p.mode, ['import', 'generate'], '证书更新方式');
      ensure(mode !== 'generate' || item.type === 'generate', '只有面板生成的自签证书支持重新签发。');
      return this.installCert(rows, mode, p, { previous: item, bindings, sites });
    }
    if (op === 'download') return fs.readFileSync(this.certificate(item.id).crt, 'utf8');
    if (op === 'delete') {
      ensure(!this.list().some((s) => s.cert === item.id), '证书已绑定站点，请先更换证书。');
      await this.edge?.guard(this.list(), item.id);
      this.store.set(
        'certs',
        rows.filter((c) => c !== item),
      );
      fs.rmSync(this.certificate(item.id).dir, { recursive: true });
      return {};
    }
    throw new Notice('证书操作无效。');
  }
  async installCert(rows, type, p, replacement) {
    const item = { id: id(), created: Date.now(), type, name: text(p.name, 64, '名称') };
    const { dir, crt, pem } = this.certificate(item.id);
    // Never rewrite a live certificate in place. A distinct path also forces
    // Caddy to load the new key pair even if no other settings have changed.
    fs.mkdirSync(dir, { mode: 0o700 });
    let registered = false;
    try {
      if (type === 'generate') {
        item.domain = replacement ? generatedHost(replacement.previous) : domain(p.domain);
        try {
          issue(dir, item.domain);
        } catch {
          throw new Notice('自签证书生成失败，请检查 OpenSSL。');
        }
      } else {
        atomic(crt, text(p.certificate, 65536, '证书').trim() + '\n');
        atomic(pem, text(p.privateKey, 32768, '私钥').trim() + '\n');
      }
      const cert = fs.readFileSync(crt, 'utf8');
      ensure(
        !cert.includes('PRIVATE KEY') && cert.trim().startsWith('-----BEGIN CERTIFICATE-----'),
        '证书文件只能包含证书链。',
      );
      Object.assign(item, certMeta(cert, fs.readFileSync(pem, 'utf8')));
      if (replacement) validateReplacement(cert, replacement.bindings);
      // Register first so an interrupted operation can never leave a committed
      // site referring to a missing certificate. The web lock spans the switch.
      this.store.set('certs', [item, ...rows]);
      registered = true;
      if (replacement?.bindings.length) {
        const revised = replacement.sites.map((site) =>
          site.tls === 'manual' && site.cert === replacement.previous.id ? { ...site, cert: item.id } : site,
        );
        if (replacement.bindings.some((s) => s.active)) await this.apply(revised);
        else this.store.set('sites', revised);
      }
      return item;
    } catch (e) {
      if (e.keepFiles) throw e;
      if (registered) this.store.set('certs', rows);
      fs.rmSync(dir, { force: true, recursive: true });
      throw e;
    }
  }
  async handle(group, op, p) {
    return this.store.lock('web', async () => {
      if (group === 'sites') return this.sites(op, p);
      if (group === 'certs') return this.cert(op, p);
      if (group === 'files') return this.files.handle(op, p);
      throw new Notice('此操作不可用。');
    });
  }
}
