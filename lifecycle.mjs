import * as fs from 'node:fs';
import { additions } from './lib/release.mjs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { get } from 'node:https';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import {
  credentials,
  managementHost,
  allowedIPs,
  loopback,
  validUsername,
  validPort,
  freePort,
  readConfig,
  writeConfig,
  issue,
  configFiles,
  token,
  Failure,
  requireThat,
} from './security.mjs';

export const source = dirname(fileURLToPath(import.meta.url));
const original = [
  'security.mjs',
  'transport.mjs',
  'server.mjs',
  'mypanel.service',
  'panel.mjs',
  'ui/index.html',
  'ui/panel.js',
  'ui/panel.css',
  'ui/mark.svg',
  'ui/rack.svg',
];
export const files = [...original, ...additions];
const version2 = (dir) => fs.existsSync(join(dir, 'lib', 'release.mjs'));
export function releaseFiles(dir) {
  // Read only known release layouts. An older installed build may predate a new module.
  let base = version2(dir) ? files : original;
  if (dir !== source && version2(dir)) {
    const extensions = [
      'mypanel',
      'mypanel-edge.service',
      'lib/edge.mjs',
      'lib/edge-api.mjs',
      'lib/edge-profile.mjs',
      'lib/edge-runtime.mjs',
      'lib/edge-service.mjs',
      'lib/panel-proxy.mjs',
      'ui/xray.js',
      'lib/authenticator.mjs',
      'vendor/otp.cjs',
      'lib/alerts.mjs',
      'lib/analytics.mjs',
      'lib/cms.mjs',
      'lib/bundles.mjs',
      'ui/statistics.js',
      'lib/resources.mjs',
      'vendor/zip.cjs',
      'lib/remote.mjs',
      'vendor/pg.cjs',
      'vendor/mysql.cjs',
      'vendor/redis.cjs',
      'vendor/mongo.cjs',
    ];
    base = files.filter((name) => !extensions.includes(name) || fs.existsSync(join(dir, name)));
  }
  return fs.existsSync(join(dir, 'runtime'))
    ? [
        ...base,
        'runtime/node',
        'runtime/LICENSE',
        ...(version2(dir) ? ['runtime/caddy', 'runtime/CADDY-LICENSE'] : []),
      ]
    : base;
}
const list = (dir) => ['install', 'cli.mjs', 'lifecycle.mjs', ...releaseFiles(dir)];
export const manifestFiles = list(source);
const installedFiles = (dir) => [...list(dir), 'SHA256SUMS'];
function fileDigest(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const hash = createHash('sha256'),
      buf = Buffer.allocUnsafe(256 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null))) hash.update(buf.subarray(0, n));
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}
export function manifest(dir = source) {
  return list(dir)
    .map((name) => {
      const path = join(dir, name);
      requireThat(
        fs.lstatSync(path, { throwIfNoEntry: false })?.isFile(),
        '安装文件缺失或类型不正确，请重新获取完整包。',
      );
      return fileDigest(path) + '  ' + name + '\n';
    })
    .join('');
}
export function verify(dir = source) {
  requireThat(manifest(dir) === fs.readFileSync(join(dir, 'SHA256SUMS'), 'utf8'), '安装文件或清单不完整。');
}
export async function healthy(c, attempts = 40, gateway) {
  for (let n = 0; n < attempts; n++) {
    const ok = await new Promise((resolve) => {
      const req = get(
        {
          hostname: loopback(c.listen),
          port: c.port,
          path: '/' + c.entry + '/health',
          agent: false,
          ca: c.cert,
          rejectUnauthorized: true,
          minVersion: 'TLSv1.2',
          signal: AbortSignal.timeout(800),
        },
        (res) => {
          res.resume();
          resolve(
            res.statusCode === 204 &&
              res.socket.authorized &&
              (!gateway || res.headers['x-mypanel-gateway'] === gateway),
          );
        },
      );
      req.on('error', () => resolve(false));
    });
    if (ok) return true;
    if (n + 1 < attempts) await delay(150);
  }
  return false;
}
const exists = fs.existsSync;
const configurationFiles = (dir) =>
  exists(join(dir, 'upstreams.json')) ? [...configFiles, 'upstreams.json'] : configFiles;
const drop = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 3 });
const mkdir = (p) => fs.mkdirSync(p, { mode: 0o700 });
function copy(from, to, list) {
  mkdir(to);
  for (const item of list) {
    const target = join(to, item),
      file = join(from, item);
    requireThat(fs.lstatSync(file).isFile(), '目录中存在非普通文件。');
    fs.mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(target, 0o600);
  }
}
function record(dir, name, value) {
  const path = join(dir, name);
  fs.writeFileSync(path + '.tmp', JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(path + '.tmp', path);
}
const json = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
export function parse(args) {
  let [action, ...rest] = args;
  if (!action || action === '--host') {
    action = 'install';
    rest = args;
  }
  const basic = [
    'enable-host',
    'disable-host',
    'enable-edge',
    'disable-edge',
    'enable-docker',
    'disable-docker',
    'status',
    'reset',
    'uninstall',
    'backup',
    'restore',
    'upgrade',
    'rollback',
  ];
  if (action === 'reset' && rest.length === 1 && rest[0] === '--clear-totp') return { action, clearTotp: true };
  if (action === '--bootstrap' && rest.length === 2 && rest[0] === '--host')
    return { ...parse(rest), bootstrap: true };
  if (action === 'service') {
    const [op, target] = rest;
    requireThat(rest.length === 2 && ['start', 'stop', 'restart', 'status'].includes(op) &&
      ['all', 'core', 'web', 'host', 'docker', 'edge'].includes(target), '请运行 mypanel help status 查看服务命令。');
    return { action, op, target };
  }
  if (action === 'listen-ip') {
    if (!rest.length) return { action };
    requireThat(rest.length <= 2 && ['ipv4', 'ipv6'].includes(rest[0]), '请运行 mypanel help listen-ip。');
    return { action: 'update', field: 'listen', value: rest[0],
      host: rest.length === 2 ? managementHost(rest[1]) : undefined };
  }
  if (action === 'update') {
    const [field, value] = rest;
    if (field === 'ips' && rest.length >= 2) return { action, field, value: allowedIPs(rest.slice(1)) };
    if (field === 'username' && rest.length === 2) {
      requireThat(validUsername(value), '账号须为 4–32 位字母、数字、下划线或短横线。');
      return { action, field, value };
    }
    if (field === 'port' && rest.length === 2) {
      requireThat(/^[1-9]\d{3,4}$/.test(value) && validPort(Number(value)), '管理端口范围为 1024–65535。');
      return { action, field, value: Number(value) };
    }
    requireThat(rest.length === 1 && ['password', 'password-reset', 'domain-reset', 'entrance-reset', 'ips-reset'].includes(field),
      '参数错误。请运行 mypanel help update 或 mypanel help reset。');
    return { action, field };
  }
  if (action === 'purge') {
    requireThat(
      rest.length === 1 && rest[0] === '--confirm-delete-mypanel',
      '清除必须显式传入 --confirm-delete-mypanel。',
    );
  } else if (['install', '--dry-run', 'renew'].includes(action)) {
    if (rest.length === 2 && rest[0] === '--host') {
      const host = managementHost(rest[1]);
      requireThat(action === 'renew' || isIP(host) !== 6, '新装请先使用 IPv4 或域名，之后可用 mypanel listen-ip ipv6。');
      return { action, host };
    }
    requireThat(!rest.length, '请使用 --host 单个主机名或 IPv4。');
  } else requireThat(basic.includes(action) && !rest.length, '参数错误，运行 bash install --help。');
  return { action };
}

// All paths are constants relative to a trusted root. No archive extraction or user paths.
export class Lifecycle {
  constructor(root, os, pack = source) {
    this.os = os;
    this.pack = pack;
    this.root = root;
    this.app = join(root, 'app');
    this.etc = join(root, 'etc');
    this.priv = join(root, 'private');
    this.prev = join(this.priv, 'previous');
    this.backup = join(this.priv, 'backup');
    this.tx = join(this.priv, 'txn');
    this.marker = join(this.priv, 'owner');
    this.paths = { app: this.app, etc: this.etc, previous: this.prev, backup: this.backup };
  }
  async recover() {
    const { os, tx, root } = this;
    if (!exists(tx)) return;
    const pending = join(tx, 'pending');
    if (!exists(pending)) {
      drop(tx);
      return;
    }
    const plan = json(pending);
    if (plan.service) await os.remove();
    if (plan.fresh) {
      await os.removeUser();
      drop(root);
      return;
    }
    for (const key of plan.keys) {
      const dest = this.paths[key],
        old = join(tx, key + '.old');
      if (exists(old)) {
        drop(dest);
        fs.renameSync(old, dest);
      } else if (!plan.present.includes(key)) drop(dest);
    }
    if (plan.service && plan.installed) {
      os.secure(root, this.app, this.etc);
      await os.activate(this.app, plan.state);
      if (plan.state.active)
        requireThat(await healthy(readConfig(this.etc), os.attempts), '恢复后 HTTPS 服务尚未就绪。');
    }
    fs.unlinkSync(pending);
    drop(tx);
  }
  async run({ action, host, clearTotp = false, field, value, op, target }, tty = false, signal) {
    const checkpoint = async () => {
      await new Promise((resolve) => setImmediate(resolve));
      requireThat(!signal?.aborted, '收到中断，已取消本次切换。');
    };
    const { root, priv, tx, app, etc, os, marker } = this;
    if (action === 'install' || action === 'upgrade' || action === '--dry-run') verify(this.pack);
    if (action === '--dry-run')
      return {
        message: '清单、运行时和参数检查通过。计划写入 /opt/mypanel，创建专用用户和 systemd 单元。未改动系统。',
      };
    requireThat(!clearTotp || action === 'reset', '仅可在重置账号时解除动态码。');
    requireThat(action !== 'reset' || tty, '重置需要可信终端，不允许重定向。');
    requireThat(action !== 'update' || tty, '更改登录设置需要可信终端，不允许重定向。');
    if (exists(root)) {
      os.checkRoot(root, priv);
      requireThat(exists(marker) && json(marker).format === 1, '拒绝接管已有目录。');
      await this.recover();
    }
    const fresh = !exists(root),
      installed = exists(app);
    requireThat(!fresh || action === 'install', '未安装 mypanel。');
    await os.preflight(fresh, installed, app, action);
    if (action === 'service' || action === 'listen-ip') {
      requireThat(installed, '请先重新安装。');
      const config = readConfig(etc);
      if (action === 'listen-ip')
        return { message: '面板监听  ' + (config.listen === 'ipv6' ? 'IPv6  [::]' : 'IPv4  0.0.0.0') + ':' + config.port };
      return os.serviceControl(op, target, config);
    }
    if (action === 'status' || (action === 'install' && installed)) {
      const c = readConfig(etc);
      requireThat(!host || c.host === host, '已有配置。变更访问主机请使用 renew --host。');
      const active = installed && os.state().active && (await healthy(c, 2));
      return {
        c,
        active,
        message: !installed
          ? '已卸载，保留配置。'
          : active
            ? '服务运行正常，配置未变。'
            : '服务未就绪，请检查占用、证书和 systemd。',
      };
    }
    if (/^(enable|disable)-(host|docker|edge)$/.test(action)) {
      requireThat(installed && version2(app), '请先安装或升级到管理版。');
      const [switchTo, kind] = action.split('-');
      if (kind === 'edge') {
        verify(app);
        requireThat(exists(join(app, 'mypanel-edge.service')), '请先升级到支持联动的版本。');
      }
      await os.toggle(kind, switchTo === 'enable', app);
      return {
        message:
          (kind === 'edge' ? 'OpenResty 与 Xray 联动' : kind === 'host' ? '主机' : 'Docker') +
          '管理已' +
          (switchTo === 'enable' ? '启用。' : '停用。'),
      };
    }
    if (action === 'purge') {
      requireThat(!installed, '请先运行 uninstall，再确认清除。');
      await os.beforePurge?.();
      await os.purgeEdge?.();
      await os.removeUser();
      drop(root);
      return { message: '已清除 mypanel 目录、账号及本地备份。' };
    }
    requireThat(
      installed || ['install', 'backup', 'uninstall', 'renew', 'restore'].includes(action),
      '请先重新安装。',
    );
    if (!installed && action === 'uninstall') return { message: '已保留卸载，无需重复操作。' };
    if (clearTotp)
      requireThat(
        exists(join(app, 'lib', 'authenticator.mjs')) && typeof os.clearTotp === 'function',
        '请使用支持动态码的已安装版本操作。',
      );
    if (action === 'restore') requireThat(exists(this.backup), '没有配置备份。');
    if (action === 'rollback') requireThat(exists(this.prev), '没有上一个程序版本。');
    const keys = {
      install: fresh ? ['app', 'etc'] : ['app'],
      upgrade: ['app', 'previous'],
      rollback: ['app', 'previous'],
      reset: ['etc'],
      update: ['etc'],
      renew: ['etc'],
      restore: ['etc'],
      backup: ['backup'],
      uninstall: ['app', 'previous'],
    }[action];
    requireThat(keys, '操作不支持。');
    const plan = {
      fresh,
      installed,
      keys,
      present: keys.filter((k) => exists(this.paths[k])),
      service: action !== 'backup' && (installed || action === 'install'),
      state: installed ? os.state() : null,
    };
    let password, c;
    if (fresh) {
      mkdir(root);
      try {
        mkdir(priv);
        record(priv, 'owner', { format: 1 });
      } catch (e) {
        drop(root);
        throw e;
      }
    }
    try {
      mkdir(tx);
      if (fresh) record(tx, 'pending', plan);
      const next = (k) => join(tx, k + '.new');
      if (keys.includes('app') && action !== 'uninstall') {
        const from = action === 'rollback' ? this.prev : this.pack;
        if (action === 'rollback') verify(from);
        copy(from, next('app'), installedFiles(from));
        if (installed) {
          verify(app);
          copy(app, next('previous'), installedFiles(app));
        }
      }
      if (action === 'backup') {
        copy(etc, next('backup'), configurationFiles(etc));
        readConfig(next('backup'));
      } else if (action !== 'uninstall') {
        if (keys.includes('etc')) {
          const target = next('etc');
          if (fresh) {
            mkdir(target);
            c = { host: host ?? '127.0.0.1', port: await freePort(), entry: token(24), listen: 'ipv4', ips: [] };
          } else {
            const prior = action === 'restore' ? this.backup : etc;
            copy(prior, target, configurationFiles(prior));
            c = readConfig(target);
          }
          if (fresh || action === 'reset') {
            const generated = await credentials();
            password = generated.password;
            c.auth = generated.auth;
          }
          if (action === 'update') {
            if (field === 'username') c.auth.user = value;
            if (field === 'password' || field === 'password-reset') {
              const generated = await credentials(field === 'password' ? await os.promptPassword() : undefined);
              if (field === 'password-reset') password = generated.password;
              c.auth = { ...generated.auth, user: c.auth.user };
            }
            if (field === 'entrance-reset') c.entry = token(24);
            if (field === 'port') {
              if (value !== c.port) await os.checkPort?.(value, c.listen);
              c.port = value;
            }
            if (field === 'ips') c.ips = value;
            if (field === 'ips-reset') c.ips = [];
            if (field === 'domain-reset') c.host = loopback(c.listen);
            if (field === 'listen') {
              if (!host && c.host === loopback(c.listen)) c.host = loopback(value);
              c.listen = value;
            }
            requireThat(!c.ips.length || c.ips.some((ip) => isIP(ip) === (c.listen === 'ipv6' ? 6 : 4)),
              '来源 IP 列表须包含与监听协议匹配的地址。');
          }
          if (fresh || action === 'renew' || field === 'listen' || field === 'domain-reset') {
            c.host = host ?? c.host;
            requireThat(!isIP(c.host) || isIP(c.host) === (c.listen === 'ipv6' ? 6 : 4),
              '请在 mypanel listen-ip ipv4 或 ipv6 后指定对应的 IP 地址或管理域名。');
            issue(target, c.host, c.listen);
          }
          writeConfig(target, c);
          c = readConfig(target);
        } else c = readConfig(etc);
        requireThat(action !== 'install' || !host || host === c.host, '已保留不同访问主机，请先无参数重装。');
        requireThat(
          Date.parse(c.x509.validTo) > Date.now() && Date.parse(c.x509.validFrom) <= Date.now(),
          '证书超期或时钟异常，请核对系统时间并执行 renew。',
        );
      }
      const legacy =
        ['rollback', 'upgrade', 'install'].includes(action) &&
        !exists(join(next('app'), 'mypanel-edge.service'));
      if (legacy) {
        requireThat(!exists(join(priv, 'enabled-edge')), '目标版本不支持联动，请先停用联动再回退。');
        await os.checkLegacySites?.();
      }
      if (['renew', 'restore', 'update'].includes(action) && plan.state?.active && exists(join(priv, 'enabled-edge')))
        await os.checkPanelAddress?.(c);
      if (['rollback', 'upgrade', 'install'].includes(action) && !exists(join(next('app'), 'mypanel')))
        requireThat(c.listen === 'ipv4' && !c.ips.length && c.port >= 20000 && c.port < 30000 && c.auth.user.length === 16,
          '目标版本不兼容当前监听、来源限制、端口或账号。请先核对回退文档，原服务保持不变。');
      await checkpoint();
      if (!fresh) record(tx, 'pending', plan);
      if (fresh) await os.createUser();
      if (plan.service && installed) await os.stop();
      await checkpoint();
      // A concurrent site edit could have committed between preflight and shutdown.
      if (legacy && installed) await os.checkLegacySites?.();
      if (
        ['rollback', 'upgrade', 'install'].includes(action) &&
        !exists(join(next('app'), 'lib', 'authenticator.mjs'))
      ) {
        requireThat(
          !fs.lstatSync(join(root, 'data', 'authenticator.json'), { throwIfNoEntry: false }),
          '目标版不支持动态码，请先在安全与会话中解除绑定再回退。',
        );
      }
      for (const key of keys) {
        const path = this.paths[key];
        if (exists(path)) fs.renameSync(path, join(tx, key + '.old'));
        if (exists(next(key))) fs.renameSync(next(key), path);
      }
      if (!plan.service && action !== 'backup') os.secure(root, null, etc);
      if (action === 'uninstall') await os.remove();
      else if (plan.service) {
        os.secure(root, app, etc);
        await os.activate(app, { active: true, enabled: true });
        requireThat(
          (await healthy(c, os.attempts, exists(join(priv, 'enabled-edge')) ? 'openresty' : undefined)) &&
            os.state().active,
          'HTTPS 启动失败。检查端口占用、证书、权限和服务日志后重试。',
        );
      }
      await checkpoint();
      fs.unlinkSync(join(tx, 'pending'));
    } catch (e) {
      try {
        await this.recover();
        if (fresh && exists(root)) drop(root);
      } catch {
        throw new Failure('恢复中断。保留事务目录，请核查用户、磁盘、服务后从原包重试。');
      }
      throw e;
    }
    drop(tx);
    let cleared = false;
    if (clearTotp) {
      // The previous account must be invalidated before removing the second factor.
      try {
        await os.clearTotp();
        cleared = true;
      } catch {}
    }
    return {
      ...(clearTotp ? { cleared } : {}),
      c,
      password: tty ? password : undefined,
      message:
        !plan.service && action !== 'backup'
          ? '已更新保留配置，服务仍处于卸载状态。'
          : action === 'uninstall'
            ? '面板及网站服务已卸载，保留账号、配置、证书、网站文件和备份。Docker 容器和虚拟机继续独立运行。重新安装将沿用之前的管理授权。'
            : action === 'backup'
              ? '已更新 /opt/mypanel/private/backup。'
              : password && !tty
                ? '未向非终端输出访问参数。请在可信终端执行 sudo bash install reset。'
                : 'mypanel 已通过 HTTPS 健康检查。',
    };
  }
}
