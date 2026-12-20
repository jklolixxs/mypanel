import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import * as fs from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { Lifecycle, parse, healthy } from './lifecycle.mjs';
import { Failure, requireThat, readConfig, urlHost, loopback } from './security.mjs';
import { atomic, digest, id, rpc } from './lib/base.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const name = 'mypanel',
  service = name + '.service',
  unit = '/etc/systemd/system/' + service;
const root = '/opt/mypanel';
function call(cmd, args = [], allowed = [0]) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 45000 });
  requireThat(allowed.includes(r.status), '执行 ' + cmd + ' 失败，请检查依赖、权限和系统服务状态。');
  return r.stdout.trim();
}
const system = (...args) => call('systemctl', args);
const lookup = (kind) => call('getent', [kind, name], [0, 2]).split(':');
const stat = (path) => fs.lstatSync(path, { throwIfNoEntry: false });
function trusted(path, privateOnly = false) {
  const s = stat(path);
  requireThat(
    s?.isDirectory() && s.uid === 0 && !(s.mode & (privateOnly ? 0o077 : 0o022)),
    '目录所有者、类型或权限不安全，拒绝继续。',
  );
}
const shortcut = '/usr/local/bin/mypanel';
// Recognize only a root-owned copy from this install or its in-flight transaction.
function shortcutState() {
  for (const dir of ['/usr', '/usr/local', '/usr/local/bin']) {
    if (!stat(dir)) return 'missing';
    trusted(dir);
  }
  const s = stat(shortcut);
  if (!s) return 'missing';
  if (!s.isFile() || s.uid !== 0 || s.gid !== 0 || s.nlink !== 1 || s.mode & 0o022 || s.size > 65536) return 'other';
  const bytes = fs.readFileSync(shortcut);
  for (const dir of ['app', 'private/txn/app.old', 'private/txn/app.new', 'private/previous']) {
    const sample = join(root, dir, 'mypanel');
    if (stat(sample)?.isFile() && fs.readFileSync(sample).equals(bytes)) return 'owned';
  }
  return 'other';
}
function syncShortcut(app) {
  const file = app && join(app, 'mypanel');
  const state = shortcutState();
  if (!file || !stat(file)) {
    if (state === 'owned') fs.unlinkSync(shortcut);
    return;
  }
  requireThat(state !== 'other', '检测到其他 /usr/local/bin/mypanel，已保留该文件。');
  for (const dir of ['/usr/local', '/usr/local/bin']) {
    if (!stat(dir)) {
      fs.mkdirSync(dir, { mode: 0o755 });
      fs.chmodSync(dir, 0o755);
    }
    trusted(dir);
  }
  const bytes = fs.readFileSync(file);
  if (state === 'owned' && fs.readFileSync(shortcut).equals(bytes) && (stat(shortcut).mode & 0o7777) === 0o755) return;
  const tmp = shortcut + '.' + id();
  fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 });
  try {
    fs.chownSync(tmp, 0, 0);
    fs.chmodSync(tmp, 0o755);
    if (state === 'missing') fs.linkSync(tmp, shortcut);
    else fs.renameSync(tmp, shortcut);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function promptPassword() {
  requireThat(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY, '需要交互式终端。');
  // Bash handles echo suppression and terminal restoration. No secrets in argv or the environment.
  const r = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', `
    set -eu
    IFS= read -r -s -p '新密码（12–128 位）> ' first
    printf '\\n' >&2
    IFS= read -r -s -p '再次输入新密码 > ' second
    printf '\\n' >&2
    [[ $first == "$second" ]] || exit 2
    printf '%s' "$first"
  `], { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8', env: { PATH: '/usr/bin:/bin' }, maxBuffer: 1024 });
  requireThat(r.status === 0, r.status === 2 ? '两次密码不一致，未修改。' : '已取消修改密码。');
  requireThat(r.stdout.length >= 12 && r.stdout.length <= 128 && r.stdout.trim() === r.stdout &&
    !/[\x00-\x1f\x7f]/.test(r.stdout), '密码须为 12–128 位，不能包含控制字符或首尾空格。');
  return r.stdout;
}
function user() {
  const [login, , uid, gid, , home, shell] = lookup('passwd');
  const [group, , groupId, members] = lookup('group');
  requireThat(
    login === name &&
      group === name &&
      Number(uid) > 0 &&
      Number(gid) > 0 &&
      gid === groupId &&
      home === '/nonexistent' &&
      shell === '/usr/sbin/nologin' &&
      !members &&
      call('id', ['-G', name]) === gid &&
      !call('getent', ['passwd'])
        .split('\n')
        .some((line) => {
          const p = line.split(':');
          return p[0] !== name && (p[2] === uid || p[3] === gid);
        }),
    '专用账号属性异常，请核查用户和组。',
  );
  return Number(gid);
}
function ensureOwnUnit(path) {
  const meta = stat(path);
  requireThat(
    meta?.isFile() &&
      meta.uid === 0 &&
      !(meta.mode & 0o022) &&
      /\nExecStart=(?:\/usr\/bin|\/opt\/mypanel\/app\/runtime)\/node \/opt\/mypanel\/app\/server\.mjs\n/.test(
        fs.readFileSync(path, 'utf8'),
      ),
    '发现未托管的同名 systemd 文件。',
  );
}
const auxiliary = ['web', 'docker', 'host', 'edge'];
const filename = (kind) => 'mypanel-' + kind + '.service';
const extraUnit = (kind) => '/etc/systemd/system/' + filename(kind);
const markerFile = (kind) => join(root, 'private', 'enabled-' + kind);
function isV2(app) {
  return !!stat(join(app, 'lib', 'release.mjs'));
}
function checkExtra(kind, app, strict) {
  const target = extraUnit(kind),
    tmp = target + '.new',
    s = stat(target);
  requireThat(!stat(target + '.d') && !stat(tmp), '发现管理单元覆盖或残留。');
  const name = filename(kind);
  const overrides = call('systemctl', ['show', '--property=DropInPaths', '--value', name], [0, 4]);
  requireThat(!overrides, '发现额外管理单元覆盖。');
  if (!s) {
    if (strict)
      requireThat(
        call('systemctl', ['show', '--property=LoadState', '--value', name], [0, 4]) === 'not-found',
        '拒绝覆盖系统已有同名服务。',
      );
    return false;
  }
  const file = fs.readFileSync(target, 'utf8');
  const valid =
    kind === 'web'
      ? /^\s*ExecStart=\/(?:usr\/bin|opt\/mypanel\/app\/runtime)\/caddy run --config \/opt\/mypanel\/data\/gateway\/Caddyfile --adapter caddyfile$/m.test(
          file,
        )
      : file.includes('/node /opt/mypanel/app/manager.mjs ' + kind + '\n');
  requireThat(
    s.isFile() &&
      s.uid === 0 &&
      !(s.mode & 0o022) &&
      valid &&
      (!strict || (app && stat(join(app, name)) && fs.readFileSync(join(app, name), 'utf8') === file)),
    '拒绝覆盖未托管的 ' + name + '。',
  );
  return true;
}
function removeExtra(kind) {
  const target = extraUnit(kind),
    name = filename(kind);
  if (stat(target + '.new')) fs.unlinkSync(target + '.new');
  if (!stat(target)) return;
  checkExtra(kind, null, false);
  system('disable', '--now', name);
  fs.unlinkSync(target);
}
function wantExtra(kind, app) {
  return (
    isV2(app) &&
    (kind === 'web'
      ? fs.existsSync(join(app, 'runtime', 'caddy')) || fs.existsSync('/usr/bin/caddy')
      : !!stat(markerFile(kind)))
  );
}
function writeExtra(kind, app) {
  const dest = extraUnit(kind),
    name = filename(kind);
  if (!wantExtra(kind, app)) {
    removeExtra(kind);
    return;
  }
  if (kind !== 'web') {
    const dir = join(root, 'private', kind);
    if (!stat(dir)) fs.mkdirSync(dir, { mode: 0o700 });
    trusted(dir, true);
    if (kind === 'edge') {
      // Supply only the reserved listener and a host digest. The worker cannot read panel.json.
      const c = readConfig(join(root, 'etc'));
      atomic(
        join(dir, 'panel.env'),
        'MYPANEL_PANEL_HOST=' + digest(c.host) + '\nMYPANEL_PANEL_PORT=' + c.port + '\n',
      );
    }
  }
  const data = fs.readFileSync(join(app, name));
  if (stat(dest)) {
    checkExtra(kind, app, false);
    if (fs.readFileSync(dest).equals(data)) return;
  }
  fs.writeFileSync(dest + '.new', data, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(dest + '.new', 0o644);
  fs.renameSync(dest + '.new', dest);
  system('enable', '--no-reload', name);
}
// Only the installer touches systemd. The UI cannot install binaries or select a command.
function verifyPrograms() {
  const uid = Number(lookup('passwd')[2]),
    gid = user();
  for (const [file, flag, pattern, minimum, label] of [
    ['/usr/local/openresty/nginx/sbin/nginx', '-V', /openresty\/(\d+\.\d+\.\d+\.\d+)/, '1.31.9.1', 'OpenResty'],
    ['/usr/local/bin/xray', 'version', /^Xray (\d+\.\d+\.\d+)\b/, '26.11.9', 'Xray'],
  ]) {
    let path = '';
    for (const segment of file.split('/').slice(1)) {
      path += '/' + segment;
      const info = stat(path);
      requireThat(
        info?.uid === 0 &&
          !(info.mode & 0o022) &&
          (path === file ? info.isFile() && !(info.mode & 0o6000) : info.isDirectory()),
        '请检查 ' + file + ' 及上级目录，需要 root 所有且不可由其他用户写入。',
      );
    }
    const result = spawnSync(file, [flag], {
      uid,
      gid,
      cwd: '/',
      env: { PATH: '/usr/bin:/bin', LANG: 'C' },
      timeout: 8000,
      encoding: 'utf8',
    });
    const version = pattern.exec(result.stdout + '\n' + result.stderr)?.[1];
    const actual = version?.split('.').map(Number) || [];
    const changes = minimum.split('.').map((v, i) => actual[i] - Number(v));
    requireThat(
      result.status === 0 && version && (changes.find((x) => x !== 0) ?? 0) >= 0,
      '请安装可运行的 ' + label + ' ' + minimum + ' 或兼容的新版本。',
    );
  }
}

const edgeDir = '/var/lib/mypanel-edge',
  edgePrivate = '/var/lib/private/mypanel-edge';
function checkEdgeDirectory() {
  const registered = join(root, 'private', 'edge');
  if (!stat(registered)) {
    requireThat(!stat(edgeDir) && !stat(edgePrivate), '拒绝接管已有联动数据目录。');
    requireThat(!call('getent', ['passwd', 'mypanel-edge'], [0, 2]), '拒绝接管已有联动账号。');
    fs.mkdirSync(registered, { mode: 0o700 });
  }
  trusted(registered, true);
  const link = stat(edgeDir);
  requireThat(
    !link || (link.isSymbolicLink() && resolve(dirname(edgeDir), fs.readlinkSync(edgeDir)) === edgePrivate),
    '联动状态路径异常。',
  );
  requireThat(!stat(edgePrivate) || stat(edgePrivate).isDirectory(), '联动私有目录异常。');
}
async function edgeReady(gid) {
  for (let i = 0; i < 90; i++) {
    const s = stat('/run/mypanel-edge/control.sock');
    if (s?.isSocket() && s.gid === gid && (s.mode & 0o777) === 0o660 && s.uid > 0) {
      try {
        const result = await rpc('edge', 'status', {}, 2000);
        if (result.state !== 'busy') return result;
      } catch {}
    }
    await delay(150);
  }
  throw new Failure('联动本地接口未就绪，请核对 systemd、端口和文件权限。');
}
async function toggleEdge(enabled, app) {
  const kind = 'edge',
    marker = markerFile(kind),
    c = readConfig(join(root, 'etc')),
    gid = user();
  const before = stat(marker) ? fs.readFileSync(marker, 'utf8') : '';
  requireThat(!before || /^MYPANEL_EDGE_ACTIVATION=[a-f0-9]{24}\n$/.test(before), '联动授权文件无效。');
  if (enabled) {
    verifyPrograms();
    checkEdgeDirectory();
  }
  const switchTo = async (data) => {
    if (data) {
      if (!stat(marker)) fs.writeFileSync(marker, data, { mode: 0o600, flag: 'wx' });
      writeExtra(kind, app);
      system('daemon-reload');
      system('enable', '--no-reload', filename(kind));
    } else {
      removeExtra(kind);
      fs.rmSync(marker, { force: true });
    }
    system('daemon-reload');
    call('systemctl', ['reset-failed', service], [0, 1]);
    system('restart', service);
    requireThat(await healthy(c, 55, data ? 'openresty' : 'direct'), '管理入口 HTTPS 检查未通过。');
    if (data) await edgeReady(gid);
  };
  if (
    enabled === !!before &&
    !!stat(extraUnit(kind)) === enabled &&
    (await healthy(c, 2, enabled ? 'openresty' : 'direct'))
  ) {
    if (!enabled) return;
    try {
      await edgeReady(gid);
      return;
    } catch {}
  }
  try {
    await switchTo(enabled ? before || 'MYPANEL_EDGE_ACTIVATION=' + id() + '\n' : '');
  } catch (e) {
    try {
      await switchTo(before);
    } catch {
      throw new Failure('切换服务失败，恢复尚未确认，请从本机控制台检查 mypanel。');
    }
    throw new Failure((e instanceof Failure ? e.message : '联动切换未完成。') + ' 已恢复原管理入口。');
  }
}
function prepareData(gid) {
  const uid = Number(lookup('passwd')[2]);
  const data = join(root, 'data');
  if (!stat(data)) fs.mkdirSync(data, { mode: 0o700 });
  const s = stat(data);
  requireThat(
    s?.isDirectory() && [0, uid].includes(s.uid) && !(s.mode & 0o077),
    '数据目录类型、所有者或权限无效。',
  );
  fs.chownSync(data, uid, gid);
  const app = join(root, 'app');
  const bin = stat(join(app, 'runtime', 'node')) ? join(app, 'runtime', 'node') : '/usr/bin/node';
  const prepare = spawnSync(
    bin,
    [
      '--input-type=module',
      '-e',
      "import {Store} from './lib/base.mjs';import {Files} from './lib/files.mjs';import {Sites} from './lib/sites.mjs';" +
        "const dir='/opt/mypanel/data',store=new Store(dir+'/state');new Sites(dir,store,new Files(dir,store),{});",
    ],
    { uid, gid, cwd: app, timeout: 30000, stdio: 'ignore', env: { PATH: '/usr/bin:/bin' } },
  );
  requireThat(prepare.status === 0, '非特权数据初始化失败。');
}
const linux = {
  promptPassword,
  checkPort(port, listen) {
    return new Promise((resolve, reject) => {
      const probe = createServer((socket) => socket.destroy());
      probe.once('error', () => reject(new Failure('端口已占用或无法监听，原配置未变。')));
      const ipv6Only = listen === 'ipv6';
      probe.listen({ host: ipv6Only ? '::' : '0.0.0.0', ipv6Only, port, exclusive: true }, () => probe.close(resolve));
    });
  },
  async serviceControl(op, target, config) {
    const installed = ['core', ...auxiliary.filter((k) => stat(extraUnit(k)))];
    const targets = target === 'all' ? installed : [target];
    requireThat(targets.every((k) => installed.includes(k)), '该组件未配置，请先查看 mypanel status。');
    const units = targets.map((k) => k === 'core' ? service : filename(k));
    if (op !== 'status') {
      if (op === 'start' || op === 'restart') call('systemctl', ['reset-failed', ...units], [0, 1]);
      system(op, ...units);
    }
    const states = units.map((unit) => system('show', '--property=ActiveState', '--value', unit));
    const lines = targets.map((k, i) => '  ' + k.padEnd(9) + states[i]);
    let active = states.every((state) => op === 'stop' ? state === 'inactive' : state === 'active');
    if (targets.includes('core') && states[0] === 'active' && op !== 'stop') {
      const ok = await healthy(config, op === 'status' ? 3 : 55);
      lines.push('  HTTPS    ' + (ok ? '正常' : '未就绪'));
      active &&= ok;
    }
    return { message: ['mypanel · 服务状态', ...lines].join('\n'), active };
  },
  checkRoot(dir, priv) {
    trusted(dir);
    trusted(priv, true);
  },
  preflight(fresh, installed, app, action) {
    requireThat(!stat(unit + '.d') && !stat(unit + '.new'), '同名单元存在外部覆盖或残留，请人工核对。');
    requireThat(!stat(root) || !fresh, '目标目录无效。');
    if (fresh) requireThat(!lookup('passwd')[0] && !lookup('group')[0], '拒绝接管已有用户或组。');
    else user();
    if (['install', 'upgrade', 'rollback', 'reset', 'update', 'renew', 'restore'].includes(action))
      requireThat(shortcutState() !== 'other', '已有非托管的 /usr/local/bin/mypanel，已停止，未覆盖该文件。');
    for (const k of auxiliary) checkExtra(k, installed ? app : null, true);
    const load = call('systemctl', ['show', '--property=LoadState', '--value', service], [0, 4]);
    if (!installed) {
      requireThat(!stat(unit) && load === 'not-found', '拒绝接管已有服务。');
      return;
    }
    const fragment = system('show', '--property=FragmentPath', '--value', service);
    const extras = system('show', '--property=DropInPaths', '--value', service);
    requireThat(!extras, '请检查同名 systemd 覆盖文件。');
    ensureOwnUnit(unit);
    requireThat(
      fragment === unit && fs.readFileSync(unit).equals(fs.readFileSync(join(app, service))),
      '单元与托管文件不一致。',
    );
  },
  createUser() {
    call('useradd', [
      '--system',
      '--user-group',
      '--no-create-home',
      '--home-dir',
      '/nonexistent',
      '--shell',
      '/usr/sbin/nologin',
      name,
    ]);
    user();
  },
  clearTotp() {
    const gid = user();
    const uid = Number(lookup('passwd')[2]);
    const app = join(root, 'app'),
      data = join(root, 'data');
    const meta = stat(data);
    requireThat(meta?.isDirectory() && meta.uid === uid && !(meta.mode & 0o077), '数据目录不可用。');
    const bin = stat(join(app, 'runtime', 'node')) ? join(app, 'runtime', 'node') : '/usr/bin/node';
    const reset = spawnSync(bin, ['-e', "require('node:fs').rmSync('authenticator.json',{force:true})"], {
      uid,
      gid,
      cwd: data,
      env: { PATH: '/usr/bin:/bin' },
      timeout: 15000,
      stdio: 'ignore',
    });
    requireThat(reset.status === 0 && !stat(join(data, 'authenticator.json')), '解除动态码未完成。');
  },
  beforePurge() {
    const dockerRoot = join(root, 'private', 'docker');
    if (!stat(dockerRoot) && !stat('/var/run/docker.sock')) return;
    const db = join(dockerRoot, 'databases'),
      apps = join(dockerRoot, 'runtime');
    if (
      ![db, apps, join(dockerRoot, 'applications')].some(
        (dir) => stat(dir)?.isDirectory() && fs.readdirSync(dir).length,
      ) &&
      !stat('/var/run/docker.sock')
    )
      return;
    requireThat(
      stat('/usr/bin/docker')?.isFile() && stat('/var/run/docker.sock')?.isSocket(),
      '请先启动 Docker，确认没有容器依赖面板目录。',
    );
    const ids = call('/usr/bin/docker', ['-H', 'unix:///var/run/docker.sock', 'ps', '-aq', '--no-trunc'])
      .split(/\s+/)
      .filter(Boolean);
    for (let i = 0; i < ids.length; i += 30) {
      const paths = call('/usr/bin/docker', [
        '-H',
        'unix:///var/run/docker.sock',
        'inspect',
        '--type',
        'container',
        '--format',
        '{{range .Mounts}}{{println .Source}}{{end}}',
        ...ids.slice(i, i + 30),
      ]).split('\n');
      requireThat(
        !paths.some((p) => p === root || p.startsWith(root + '/')),
        '仍有容器挂载 /opt/mypanel，请重装面板并先迁移或卸下关联实例。已保留全部文件。',
      );
    }
  },
  purgeEdge() {
    if (!stat(join(root, 'private', 'edge'))) return;
    checkEdgeDirectory();
    if (stat(edgeDir)) fs.unlinkSync(edgeDir);
    fs.rmSync(edgePrivate, { recursive: true, force: true });
  },
  checkLegacySites() {
    const data = join(root, 'data');
    if (!stat(data)) return;
    const uid = Number(lookup('passwd')[2]),
      gid = user();
    const embedded = join(root, 'app', 'runtime', 'node');
    const result = spawnSync(
      stat(embedded) ? embedded : '/usr/bin/node',
      [
        '--input-type=module',
        '-e',
        "import fs from 'node:fs'; const file='state/sites.json'; if(fs.existsSync(file)&&JSON.parse(fs.readFileSync(file)).some(s=>s.loopback))process.exit(2);",
      ],
      { uid, gid, cwd: data, timeout: 6500, stdio: 'ignore', env: { PATH: '/usr/bin:/bin' } },
    );
    requireThat(result.status === 0, '旧版本无法保护仅本机网站。请先移除相关站点配置，保留网站目录再回退。');
  },
  async checkPanelAddress(c) {
    const snapshot = await rpc('edge', 'config', {}, 3500).catch(() => null);
    if (!snapshot?.active) return; // The independent startup check also runs after offline changes.
    const { config, originPort } = snapshot.active;
    requireThat(
      config.domain !== c.host && ![config.webPort, config.xhttpPort, originPort].includes(c.port),
      '目标管理地址与联动域名或端口冲突，请在联动页调整配置后重试。',
    );
  },
  removeUser() {
    if (lookup('passwd')[0]) {
      user();
      call('userdel', [name]);
    }
    if (lookup('group')[0]) {
      requireThat(!lookup('group')[3], '组成员非空，拒绝移除。');
      call('groupdel', [name]);
    }
  },
  secure(dir, app, etc) {
    const gid = user();
    function protect(path, descend = true) {
      const s = fs.lstatSync(path);
      requireThat(s.isDirectory() || s.isFile(), '拒绝特殊文件或链接。');
      fs.chownSync(path, 0, gid);
      const executable = app && [join(app, 'runtime', 'node'), join(app, 'runtime', 'caddy')].includes(path);
      fs.chmodSync(path, s.isDirectory() || executable ? 0o750 : 0o640);
      if (s.isDirectory() && descend) for (const f of fs.readdirSync(path)) protect(join(path, f));
    }
    protect(dir, false);
    if (app) protect(app);
    protect(etc);
    if (app && isV2(app)) prepareData(gid);
  },
  state() {
    return {
      active: system('show', '--property=ActiveState', '--value', service) === 'active',
      enabled: system('show', '--property=UnitFileState', '--value', service) === 'enabled',
    };
  },
  stop() {
    system('stop', service);
    for (const k of auxiliary) if (stat(extraUnit(k))) system('stop', filename(k));
  },
  toggle(kind, enabled, app) {
    if (kind === 'edge') return toggleEdge(enabled, app);
    requireThat(['docker', 'host'].includes(kind), '无效管理服务。');
    const marker = markerFile(kind);
    if (enabled) {
      if (kind === 'docker')
        requireThat(
          stat('/usr/bin/docker') && fs.existsSync('/var/run/docker.sock'),
          '请先安装和启动 Docker Engine。',
        );
      if (!stat(marker)) fs.writeFileSync(marker, 'enabled\n', { flag: 'wx', mode: 0o600 });
      try {
        writeExtra(kind, app);
        system('daemon-reload');
        system('enable', '--now', filename(kind));
        const path = '/run/mypanel-' + kind + '/control.sock';
        for (let i = 0; i < 60; i++) {
          if (stat(path)?.isSocket() && stat(path).gid === user()) return;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        }
        throw new Failure('本地管理接口未就绪。');
      } catch (e) {
        fs.rmSync(marker, { force: true });
        removeExtra(kind);
        system('daemon-reload');
        throw e;
      }
    } else {
      removeExtra(kind);
      fs.rmSync(marker, { force: true });
      system('daemon-reload');
    }
  },
  remove() {
    syncShortcut(null);
    for (const k of auxiliary) removeExtra(k);
    if (stat(unit + '.new')) fs.unlinkSync(unit + '.new');
    if (stat(unit)) {
      ensureOwnUnit(unit);
      system('daemon-reload');
      system('disable', '--now', service);
      fs.unlinkSync(unit);
    }
    system('daemon-reload');
  },
  async activate(app, state) {
    syncShortcut(app);
    if (wantExtra('edge', app)) checkEdgeDirectory();
    for (const k of auxiliary) writeExtra(k, app);
    const file = join(app, service);
    if (stat(unit)) ensureOwnUnit(unit);
    if (!stat(unit) || !fs.readFileSync(unit).equals(fs.readFileSync(file))) {
      fs.copyFileSync(file, unit + '.new', fs.constants.COPYFILE_EXCL);
      fs.chmodSync(unit + '.new', 0o644);
      fs.renameSync(unit + '.new', unit);
      system(state.enabled ? 'enable' : 'disable', '--no-reload', service);
      system('daemon-reload');
    } else if (this.state().enabled !== state.enabled) {
      system(state.enabled ? 'enable' : 'disable', service);
    }
    system('daemon-reload');
    if (state.active) {
      call('systemctl', ['reset-failed', service], [0, 1]);
      system('start', service);
      if (wantExtra('edge', app)) {
        const result = await edgeReady(user());
        requireThat(!result.panelConflict, '管理地址与正在恢复的联动配置冲突。');
      }
      if (wantExtra('web', app)) {
        const socket = join(root, 'data', 'gateway', 'admin.sock');
        for (let i = 0; i < 60 && !stat(socket)?.isSocket(); i++)
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        requireThat(
          stat(socket)?.isSocket() && system('is-active', 'mypanel-web.service') === 'active',
          '网站服务未就绪。',
        );
      }
    }
  },
};

function loginSummary(options, result) {
  const { entry, port, auth, host, x509, listen, ips } = result.c;
  const first = options.action === 'install' && !!result.password;
  const time = new Date().toLocaleString('sv-SE', { hour12: false });
  let title = first ? '安装完成' : '面板登录信息';
  if (options.action === 'reset') title = '账号和密码已重置';
  if (options.action === 'update') title = '登录设置已更新';
  if (options.action === 'renew') title = '证书已更新';
  const rule = '============================================================';
  const basic = [
    '', rule,
    `[mypanel ${time}]  ${title}`,
    '',
    `面板地址  https://${urlHost(host)}:${port}/${entry}/`,
    `面板账号  ${auth.user}`,
  ];
  if (result.password) basic.push(`面板密码  ${result.password}`, '', '密码仅显示这一次，请妥善保存，勿分享终端截图。');
  if (host === loopback(listen) || host === 'localhost')
    basic.push('此地址仅供本机访问。远程访问请使用 mypanel update host。');
  if (['ip', 'ipv4', 'ipv6'].includes(host))
    basic.push('当前地址可能是占位词。请运行 mypanel update host 输入实际地址。');
  if (result.cleared === true) basic.push('已解除验证器绑定，登录后请重新启用。');
  else if (stat(join(root, 'data', 'authenticator.json'))) basic.push('登录时还需验证器动态码。');
  basic.push(rule);
  console.log(basic.join('\n'));
  if (first) {
    console.log(`请仅对可信管理来源开放 TCP ${port}，首次访问请核对自签证书指纹。`);
    console.log('证书 SHA-256  ' + x509.fingerprint256);
    console.log('查看登录信息  mypanel user-info     命令帮助  mypanel help');
    return;
  }
  console.log(`监听协议  ${listen.toUpperCase()}    来源限制  ${ips.length ? ips.join(' ') : '未设置'}`);
  console.log('自签证书 SHA-256  ' + x509.fingerprint256 + '\n到期  ' + x509.validTo);
  if (!result.password) console.log('忘记密码可在服务器终端执行 mypanel reset password。');
  if (isV2(join(root, 'app')) && options.action === 'status') {
    const enabled = (kind) => (stat(extraUnit(kind)) ? '已配置' : '未配置');
    console.log(`网站服务  ${enabled('web')}    Docker 管理  ${enabled('docker')}    主机管理  ${enabled('host')}    联动  ${enabled('edge')}`);
  }
}

async function main() {
  const options = parse(process.argv.slice(2));
  const dry = options.action === '--dry-run';
  const [major, minor] = process.versions.node.split('.').map(Number);
  requireThat(
    major > 22 || (major === 22 && minor >= 18),
    '源码安装需要 Node.js 22.18 或更新版本。Linux x86_64 推荐使用带运行时的离线包。',
  );
  requireThat(/^OpenSSL 3\./.test(call('openssl', ['version'])), '需要 OpenSSL 3。');
  if (!dry) {
    requireThat(
      process.platform === 'linux' &&
        process.getuid() === 0 &&
        fs.existsSync('/run/systemd/system') &&
        fs.realpathSync('/proc/self/fd/9') === '/opt',
      '请在 Linux systemd 主机上通过 sudo bash install 执行。',
    );
    trusted('/opt');
    const version = /^systemd (\d+)/.exec(system('--version'));
    requireThat(Number(version?.[1]) >= 247, '需要 systemd 247 或更高版本。');
    if (options.action === 'enable-docker' || options.action === 'enable-host')
      console.warn('注意！启用后面板管理员可变更宿主机资源，请仅向可信管理员开放。');
    if (options.action === 'enable-edge' || options.action === 'disable-edge')
      console.warn('将切换管理入口并重新登录。联动仅管理专用实例，停用会中断关联业务。');
    if (options.action === 'install' && !stat(root) && !options.bootstrap)
      console.warn('面板将监听所有 IPv4 接口，请仅允许可信管理来源访问。');
    if (options.field === 'listen')
      console.warn('请确认目标协议的防火墙和安全组已限制管理来源。');
  }
  process.umask(0o077);
  const controller = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => controller.abort());
  const result = await new Lifecycle(root, linux).run(options, !!process.stdout.isTTY, controller.signal);
  if (!(options.action === 'install' && result.password)) console.log(result.message);
  if (dry)
    console.log(
      process.platform === 'linux'
        ? '未实际操作 systemd、用户或网络。'
        : '当前非 Linux，仅执行离线检查，不能正式安装。',
    );
  if (result.c && process.stdout.isTTY) loginSummary(options, result);
  if (result.active === false) process.exitCode = 2;
  if (result.cleared === false) {
    console.error('账号密码已重置，但未能解除动态码。请保存新账号密码，核对数据目录权限后再试。');
    process.exitCode = 1;
  }
}
main().catch((e) => {
  console.error(
    'mypanel  ' + (e instanceof Failure ? e.message : '操作中止，请检查系统环境、磁盘、证书和文件权限。'),
  );
  process.exitCode = 1;
});
