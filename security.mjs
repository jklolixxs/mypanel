import {
  randomBytes,
  randomInt,
  scrypt,
  timingSafeEqual,
  X509Certificate,
  createPrivateKey,
} from 'node:crypto';
import { promisify } from 'node:util';
import { createServer, isIP, isIPv4, isIPv6 } from 'node:net';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class Failure extends Error {}
export function requireThat(ok, message) {
  if (!ok) throw new Failure(message);
}
export const token = (bytes) => randomBytes(bytes).toString('base64url');
export function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const derive = promisify(scrypt);
async function hash(password, salt) {
  const key = await derive(password, Buffer.from(salt, 'base64url'), 32, {
    N: 32768,
    r: 8,
    p: 3,
    maxmem: 64 * 1024 * 1024,
  });
  return key.toString('base64url');
}
export async function credentials(password = token(24)) {
  const salt = token(16);
  return { password, auth: { user: token(12), salt, digest: await hash(password, salt) } };
}
export async function matches(auth, user, password) {
  const candidate = await hash(password, auth.salt);
  return equal(candidate, auth.digest) && equal(user, auth.user);
}
export function hostName(value) {
  requireThat(
    typeof value === 'string' &&
      value.length <= 253 &&
      ((isIPv4(value) && value !== '0.0.0.0') ||
        (/^[a-zA-Z0-9.-]+$/.test(value) &&
          !/^[0-9.]+$/.test(value) &&
          value.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part)))),
    '主机须为单个 IPv4 或 ASCII 域名，不含协议、端口和路径。'
  );
  const name = value.toLowerCase();
  try {
    requireThat(new URL('https://' + name).hostname === name, '主机名格式不规范。');
  } catch {
    throw new Failure('主机名格式不规范。');
  }
  return name;
}
export function panelAddress(value) {
  if (typeof value === 'string' && isIPv6(value)) {
    requireThat(!value.includes('%'), '请使用不含网卡标识的 IPv6 地址。');
    const ip = new URL('https://[' + value + ']').hostname.slice(1, -1);
    requireThat(ip !== '::' && !ip.startsWith('::ffff:'), '请使用可访问的 IPv6 单播地址。');
    return ip;
  }
  return hostName(value);
}
export function managementHost(value) {
  requireThat(!/^(?:ip|ipv4|ipv6)$/i.test(value), '请填写实际的管理 IP 地址或域名。');
  return panelAddress(value);
}
export const urlHost = (host) => (isIPv6(host) ? '[' + host + ']' : host);
export const loopback = (listen) => (listen === 'ipv6' ? '::1' : '127.0.0.1');
export const validUsername = (name) => typeof name === 'string' && /^[\w-]{4,32}$/.test(name);
export const validPort = (port) => Number.isInteger(port) && port >= 1024 && port <= 65535;
export function allowedIPs(ips) {
  requireThat(Array.isArray(ips) && ips.length <= 64 && ips.every((ip) => typeof ip === 'string' && isIP(ip)),
    '仅支持最多 64 个单独的来源 IP 地址。');
  return [...new Set(ips.map(panelAddress))];
}
export function issue(dir, host, listen = 'ipv4') {
  host = panelAddress(host);
  const names = ['DNS:localhost', 'IP:' + loopback(listen), (isIP(host) ? 'IP:' : 'DNS:') + host];
  const input = [
    '[req]',
    'prompt=no',
    'distinguished_name=dn',
    'x509_extensions=ext',
    '[dn]',
    'CN=mypanel',
    '[ext]',
    'basicConstraints=critical,CA:FALSE',
    'keyUsage=critical,digitalSignature',
    'extendedKeyUsage=serverAuth',
    'subjectAltName=' + [...new Set(names)].join(','),
    '',
  ].join('\n');
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-new',
        '-x509',
        '-sha256',
        '-days',
        '365',
        '-noenc',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:P-256',
        '-config',
        '-',
        '-keyout',
        'server.key',
        '-out',
        'server.crt',
      ],
      { cwd: dir, input, timeout: 15000, stdio: ['pipe', 'ignore', 'pipe'] }
    );
  } catch {
    throw new Failure('自签失败，请检查 OpenSSL 3、目录权限、磁盘和系统时间。');
  }
}
export const configFiles = ['panel.json', 'server.key', 'server.crt'];
export function writeConfig(dir, c) {
  const { host, port, entry, auth, listen, ips } = c;
  const data = { host, port, entry, auth };
  if (listen && listen !== 'ipv4') data.listen = listen;
  if (ips?.length) data.ips = ips;
  writeFileSync(join(dir, 'panel.json'), JSON.stringify(data) + '\n', { mode: 0o600 });
}
export function readConfig(dir) {
  const data = (name) => readFileSync(join(dir, name));
  const { host, port, entry, auth, listen = 'ipv4', ips = [] } = JSON.parse(data('panel.json'));
  const key = data('server.key'),
    cert = data('server.crt'),
    x509 = new X509Certificate(cert);
  requireThat(
    panelAddress(host) === host &&
      ['ipv4', 'ipv6'].includes(listen) &&
      (!isIP(host) || isIP(host) === (listen === 'ipv6' ? 6 : 4)) &&
      validPort(port) &&
      /^[\w-]{32}$/.test(entry) &&
      validUsername(auth.user) &&
      /^[\w-]{22}$/.test(auth.salt) &&
      /^[\w-]{43}$/.test(auth.digest),
    '配置字段无效。'
  );
  requireThat(
    x509.checkPrivateKey(createPrivateKey(key)) &&
      x509.checkIP(loopback(listen)) &&
      x509.checkHost('localhost') &&
      (isIP(host) ? x509.checkIP(host) : x509.checkHost(host)),
    '证书、私钥或 SAN 不一致。'
  );
  return { host, port, entry, auth, key, cert, x509, listen, ips: allowedIPs(ips) };
}
export async function freePort(draw = () => randomInt(20000, 30000)) {
  for (let i = 0; i < 64; i++) {
    const port = draw();
    const ok = await new Promise((resolve, reject) => {
      const server = createServer((socket) => socket.destroy());
      server.once('error', (e) => (['EADDRINUSE', 'EACCES'].includes(e.code) ? resolve(false) : reject(e)));
      server.listen({ host: '0.0.0.0', port, exclusive: true }, () => server.close(() => resolve(true)));
    });
    if (ok) return port;
  }
  throw new Failure('端口选择失败，检查 IPv4、20000–29999 占用和绑定策略后重试。');
}
