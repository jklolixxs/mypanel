import { createPrivateKey, createPublicKey, generateKeyPairSync, X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { hostName } from '../security.mjs';
import { ensure, key, match, number, one, Notice, text } from './base.mjs';

// Never accept a raw JSON configuration, arbitrary directive, filename or executable from the browser.
export function fields(input, allowed) {
  ensure(
    input &&
      Object.getPrototypeOf(input) === Object.prototype &&
      Object.keys(input).every((k) => allowed.includes(k)),
    '请求包含未知字段。',
  );
  return input;
}

export const protectedFields = ['visionId', 'xhttpId', 'shortId', 'privateKey', 'decryption', 'path'];
export const visibleFields = ['domain', 'bind', 'webPort', 'xhttpPort', 'certId', 'originSite', 'loglevel'];
export function domainName(value) {
  let d;
  try {
    d = hostName(value);
  } catch {
    throw new Notice('网站域名格式无效。');
  }
  ensure(!isIP(d) && d.includes('.') && !d.endsWith('.localhost'), '请填写一个独立的网站域名。');
  return d;
}

function getKey(value) {
  if (!value) return generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' }).d;
  match(value, /^[a-zA-Z0-9_-]{43}$/, 'REALITY 私钥格式无效。');
  const raw = Buffer.from(value, 'base64url');
  ensure(
    raw.length === 32 && raw.toString('base64url') === value && raw.some((x) => x),
    'REALITY 私钥格式无效。',
  );
  return value;
}

export function publicKey(secret) {
  const k = createPrivateKey({
    key: Buffer.concat([
      Buffer.from('302e020100300506032b656e04220420', 'hex'),
      Buffer.from(getKey(secret), 'base64url'),
    ]),
    type: 'pkcs8',
    format: 'der',
  });
  return createPublicKey(k).export({ format: 'jwk' }).x;
}

export function profile(input, prior = {}, admin = {}) {
  fields(input, [...visibleFields, ...protectedFields]);
  for (const k of protectedFields)
    ensure(input[k] === undefined || typeof input[k] === 'string', '凭据类型无效。');
  const secret = (k) => input[k] || prior[k] || '';
  const uuid = (k) =>
    match(
      secret(k),
      /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i,
      '请提供两个有效的客户端 UUID。',
    ).toLowerCase();
  const p = {
    domain: domainName(input.domain),
    bind: one(input.bind, ['local', 'public'], '入口范围'),
    webPort: number(input.webPort, 1024, 65535, '网站回环端口'),
    xhttpPort: number(input.xhttpPort, 1024, 65535, 'XHTTP 回环端口'),
    certId: key(input.certId),
    originSite: input.originSite === '' ? '' : key(input.originSite),
    loglevel: one(input.loglevel, ['error', 'warning'], '日志级别'),
    visionId: uuid('visionId'),
    xhttpId: uuid('xhttpId'),
    shortId: match(
      secret('shortId'),
      /^(?:[a-f\d]{2}){1,8}$/i,
      'Short ID 需要 2 至 16 个偶数位十六进制字符。',
    ).toLowerCase(),
    privateKey: getKey(secret('privateKey')),
    decryption: secret('decryption') || 'none',
    path: match(
      text(secret('path'), 160, 'XHTTP 路径'),
      /^\/[a-zA-Z0-9_-]+(?:[./][a-zA-Z0-9_-]+)*$/,
      '路径请以 / 开头，不允许根路径、尾斜线、空格、参数或通配符。',
    ),
  };
  ensure(
    p.decryption === 'none' ||
      (p.decryption.length <= 8192 &&
        /^mlkem768x25519plus\.(?:native|xorpub|random)\.[a-zA-Z0-9._-]+$/.test(p.decryption)),
    'XHTTP 解密参数不受支持。',
  );
  ensure(p.visionId !== p.xhttpId, '两个入站需要使用不同的 UUID。');
  ensure(p.domain !== admin.host, '网站域名不能与管理入口相同。', 409);
  ensure(new Set([443, p.webPort, p.xhttpPort, admin.port]).size === 4, '联动端口和面板端口不能重复。', 409);
  return p;
}

export function verifyTLS(tls, domain) {
  fields(tls, ['chain', 'key']);
  text(tls.chain, 65536, '网站证书');
  text(tls.key, 65536, '证书密钥');
  let c;
  try {
    c = new X509Certificate(tls.chain);
    if (!c.checkPrivateKey(createPrivateKey(tls.key))) throw new Error();
  } catch {
    throw new Notice('网站证书与私钥不匹配。', 422);
  }
  ensure(
    c.checkHost(domain, { partialWildcards: false, subject: 'never' }) &&
      Date.parse(c.validFrom) <= Date.now() &&
      Date.parse(c.validTo) > Date.now(),
    '网站证书已过期、尚未生效或未覆盖所选域名。',
    422,
  );
  return { fingerprint: c.fingerprint256, until: Date.parse(c.validTo) };
}

export function summary(p) {
  return {
    ...Object.fromEntries(visibleFields.map((k) => [k, p[k]])),
    publicKey: publicKey(p.privateKey),
    customDecryption: p.decryption !== 'none',
  };
}

export function listeners(p) {
  return {
    web: ['127.0.0.1', p.webPort],
    xhttp: ['127.0.0.1', p.xhttpPort],
    reality: [p.bind === 'public' ? '0.0.0.0' : '127.0.0.1', 443],
  };
}

export function xrayConfig(p) {
  return {
    log: { access: 'none', loglevel: p.loglevel },
    inbounds: [
      {
        tag: 'vision',
        listen: listeners(p).reality[0],
        port: 443,
        protocol: 'vless',
        settings: { clients: [{ id: p.visionId, flow: 'xtls-rprx-vision' }], decryption: 'none' },
        streamSettings: {
          network: 'raw',
          security: 'reality',
          realitySettings: {
            show: false,
            target: '127.0.0.1:' + p.webPort,
            xver: 1,
            serverNames: [p.domain],
            privateKey: p.privateKey,
            shortIds: [p.shortId],
          },
        },
      },
      {
        tag: 'xhttp',
        listen: '127.0.0.1',
        port: p.xhttpPort,
        protocol: 'vless',
        settings: { clients: [{ id: p.xhttpId }], decryption: p.decryption },
        streamSettings: {
          network: 'xhttp',
          security: 'none',
          xhttpSettings: { host: p.domain, path: p.path, mode: 'auto' },
          sockopt: { trustedXForwardedFor: ['X-Real-IP'] },
        },
      },
    ],
    outbounds: [
      {
        protocol: 'freedom',
        settings: {
          finalRules: [
            {
              action: 'block',
              ip: [
                '0.0.0.0/8',
                '10.0.0.0/8',
                '100.64.0.0/10',
                '127.0.0.0/8',
                '169.254.0.0/16',
                '172.16.0.0/12',
                '192.168.0.0/16',
                '224.0.0.0/4',
                '240.0.0.0/4',
                '::/128',
                '::1/128',
                'fc00::/7',
                'fe80::/10',
                'ff00::/8',
              ],
            },
          ],
        },
      },
    ],
  };
}

export function safePath(path) {
  return match(path, /^\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/, '服务目录格式无效。');
}

// All paths are server-selected. The private Unix listener acknowledges the running configuration generation.
export function openrestyConfig(p, dir, version, originPort) {
  safePath(dir);
  key(version);
  const at = (f) => join(dir, f);
  const target = originPort
    ? [
        'proxy_pass http://127.0.0.1:' + number(originPort, 1024) + ';',
        'proxy_set_header Host $host;',
        'proxy_set_header X-Real-IP $remote_addr;',
        'proxy_set_header X-Forwarded-For $remote_addr;',
        'proxy_set_header X-Forwarded-Proto https;',
        'proxy_set_header X-Forwarded-Host $host;',
        'proxy_set_header Forwarded "";',
        'proxy_set_header Connection $mp_connection;',
        'proxy_set_header Upgrade $http_upgrade;',
        'proxy_http_version 1.1;',
        'proxy_redirect off;',
        'proxy_read_timeout 300s;',
        'client_max_body_size 1024m;',
      ].join('\n      ')
    : 'default_type text/html;\n      return 200 "<!doctype html><html lang=en><meta charset=utf-8><title>' +
      p.domain +
      '</title><h1>' +
      p.domain +
      '</h1></html>";';
  const pattern = p.path.replaceAll('.', '[.]');
  return [
    'daemon off;',
    'worker_processes 1;',
    'pid nginx.pid;',
    'error_log stderr warn;',
    'events { worker_connections 2048; }',
    'http {',
    '  access_log off;',
    '  server_tokens off;',
    '  client_body_temp_path body;',
    '  proxy_temp_path proxy;',
    '  fastcgi_temp_path fastcgi;',
    '  scgi_temp_path scgi;',
    '  uwsgi_temp_path uwsgi;',
    '  map $http_upgrade $mp_connection { default upgrade; "" close; }',
    '  server {',
    '    listen unix:' + safePath(join(dir, '..', '..', 'ready.sock')) + ';',
    '    location = /generation { return 200 "' + version + '"; }',
    '    location / { return 404; }',
    '  }',
    '  server {',
    '    listen 127.0.0.1:' + p.webPort + ' ssl proxy_protocol;',
    '    http2 on;',
    '    server_name ' + p.domain + ';',
    '    ssl_certificate ' + at('site.crt') + ';',
    '    ssl_certificate_key ' + at('site.key') + ';',
    '    ssl_protocols TLSv1.2 TLSv1.3;',
    '    set_real_ip_from 127.0.0.1;',
    '    real_ip_header proxy_protocol;',
    '    if ($ssl_server_name != $host) { return 421; }',
    '    if ($host != ' + p.domain + ') { return 421; }',
    '    location ~ ^' + pattern + '(/|$) {',
    '      proxy_pass http://127.0.0.1:' + p.xhttpPort + ';',
    '      proxy_http_version 2;',
    '      proxy_set_header Connection "";',
    '      proxy_set_header Host $host;',
    '      proxy_set_header X-Real-IP $remote_addr;',
    '      proxy_set_header X-Forwarded-For $remote_addr;',
    '      proxy_set_header X-Forwarded-Proto https;',
    '      proxy_set_header Forwarded "";',
    '      proxy_set_header CF-Connecting-IP "";',
    '      proxy_set_header Accept-Encoding identity;',
    '      proxy_request_buffering off;',
    '      proxy_buffering off;',
    '      proxy_read_timeout 300s;',
    '      proxy_send_timeout 300s;',
    '      client_max_body_size 0;',
    '    }',
    '    location / {',
    '      ' + target,
    '    }',
    '  }',
    '}',
    '',
  ].join('\n');
}
