import { localFingerprint } from './terminal.mjs';
import fs from 'node:fs';
import { join } from 'node:path';
import { isIP } from 'node:net';
import {
  run,
  one,
  match,
  text,
  number,
  ensure,
  Notice,
  Store,
  atomic,
  digest,
  record,
  id,
  slug,
  key,
  mkdir,
} from './base.mjs';
import { Virtual } from './virtual.mjs';
const exists = fs.existsSync;
const command = (name, args = [], options = {}) => run(name, args, options);
const services = [
  'ssh',
  'sshd',
  'docker',
  'nginx',
  'apache2',
  'caddy',
  'redis-server',
  'mysql',
  'postgresql',
  'fail2ban',
  'cron',
  'chronyd',
  'systemd-timesyncd',
  'libvirtd',
  'virtqemud',
  'clamav-daemon',
  'vsftpd',
  'supervisor',
  'ufw',
  'mypanel-web',
];
const unitName = (s) => one(s, services, '系统服务');
const portOf = (v) => number(v);
const addr = (v, required = false) => {
  if (!required && (v === 'any' || !v)) return 'any';
  const [ip, cidr, ...extra] = text(v, 80, 'IP 或 CIDR').split('/');
  const family = isIP(ip);
  ensure(family && !extra.length, '请输入单个 IPv4、IPv6 或 CIDR。');
  if (cidr !== undefined) number(cidr, 0, family === 4 ? 32 : 128, '网络前缀');
  return v;
};
const safeLogs = (s) =>
  s
    .split('\n')
    .filter(
      (v) =>
        !/(?:password|private|authorization|cookie|api[_-]?key|secret|credential|bearer |token|ssh-rsa |ssh-ed25519 |BEGIN |COMMAND=|https?:\/\/|[?&]\w+=)/i.test(
          v,
        ),
    )
    .map((v) => v.replace(/[a-z0-9_+/=-]{30,}/gi, '[省略]'))
    .join('\n');
async function status(service) {
  return command(
    'systemctl',
    [
      'show',
      unitName(service) + '.service',
      '--property=LoadState,ActiveState,UnitFileState,Description',
      '--value',
    ],
    { allowed: [0, 1, 4] },
  );
}
function validateSSHPort(n) {
  return number(n, 1, 65535, 'SSH 端口');
}
function parsePorts(raw) {
  return [...raw.matchAll(/^port (\d+)$/gm)].map((m) => Number(m[1]));
}
const readSSH = async () => command('/usr/sbin/sshd', ['-T']);
const sshFlags = [
  'port',
  'permitrootlogin',
  'pubkeyauthentication',
  'passwordauthentication',
  'kbdinteractiveauthentication',
  'allowtcpforwarding',
  'maxauthtries',
  'logingracetime',
  'clientaliveinterval',
  'clientalivecountmax',
  'x11forwarding',
  'usepam',
  'maxsessions',
];
export class Host {
  constructor(root, port) {
    this.store = new Store(join(root, 'state'));
    this.root = root;
    this.panelPort = port;
    this.vm = new Virtual(this.store, root);
    if (this.store.get('resolver', null)?.pending) this.armDns();
  }
  async firewall(op, p) {
    ensure(
      exists('/usr/sbin/ufw'),
      '未安装 UFW。此页面仅管理 UFW 规则，不改动现有 nftables、云防火墙或 Docker 规则。',
      503,
    );
    const ufw = (args) => command('/usr/sbin/ufw', args);
    if (op === 'status')
      return {
        summary: await ufw(['status', 'numbered']),
        added: await ufw(['show', 'added']),
        mine: this.store.get('rules'),
      };
    const rules = this.store.get('rules');
    if (op === 'remove') {
      const item = record(rules, p.id);
      const configured = await ufw(['show', 'added']);
      ensure(
        configured.split('\n').some((line) => line.includes(item.desc) && line.includes(String(item.port))),
        '原 UFW 规则已变更。请先核对当前规则。',
      );
      await ufw(['--force', 'delete', ...item.args]);
      this.store.set(
        'rules',
        rules.filter((x) => x !== item),
      );
      return {};
    }
    const decision = one(p.decision, ['allow', 'deny']),
      source = addr(p.source),
      proto = one(p.proto, ['udp', 'tcp']),
      port = portOf(p.port);
    const ssh = await readSSH()
      .then(parsePorts)
      .catch(() => []);
    ensure(
      port !== this.panelPort && port !== 22 && ssh.length > 0 && !ssh.includes(port),
      '面板和 SSH 管理端口不允许在这里变更。',
    );
    ensure(decision !== 'deny' || source !== 'any', '拒绝规则必须指定来源地址。');
    const args = [decision, 'from', source, 'to', 'any', 'port', String(port), 'proto', proto];
    const token = id();
    const desc = 'mypanel-' + token.slice(0, 12);
    const preview = await ufw(['--dry-run', ...args, 'comment', desc]);
    if (op === 'preview') return { args, preview: preview.slice(0, 3000) };
    ensure(op === 'add', '防火墙操作不可用。');
    const before = await ufw(['show', 'added']);
    ensure(
      !rules.some((r) => r.args.join(' ') === args.join(' ')) &&
        !before.split('\n').some((line) => line.includes(String(port)) && line.includes(decision)),
      '发现相同端口规则，请先人工确认，避免覆盖。',
    );
    await ufw([...args, 'comment', desc]);
    const entry = { id: token, port, proto, decision, source, args, desc };
    this.store.set('rules', [entry, ...rules]);
    return entry;
  }
  async ssh(op, p) {
    if (op === 'fingerprints') return localFingerprint();
    const raw = await readSSH(),
      path = '/etc/ssh/sshd_config.d/00-mypanel.conf';
    const settings = Object.fromEntries(
      raw
        .split('\n')
        .map((s) => s.split(' '))
        .filter(([name]) => sshFlags.includes(name)),
    );
    if (op === 'status') {
      const sessions = await command('who', [], { cap: 131072 }).catch(() => '');
      return { settings, ports: parsePorts(raw), sessions, managed: exists(path) };
    }
    if (op === 'logs') return this.logs('ssh');
    ensure(['tune', 'reset'].includes(op), 'SSH 操作不可用。');
    const previous = exists(path) ? fs.readFileSync(path, 'utf8') : null;
    ensure(!previous || previous.startsWith('# Managed by mypanel\n'), '发现非托管的同名文件。');
    const fields = {};
    if (op === 'tune') {
      fields.MaxAuthTries = number(p.tries, 3, 10, '认证重试次数');
      fields.LoginGraceTime = number(p.grace, 30, 600, '登录等待时间');
      fields.ClientAliveInterval = number(p.alive, 15, 3600, '保活间隔');
      fields.ClientAliveCountMax = number(p.count, 2, 20, '保活次数');
      const next =
        '# Managed by mypanel\n' +
        Object.entries(fields)
          .map(([k, v]) => k + ' ' + v)
          .join('\n') +
        '\n';
      atomic(path, next);
    } else if (previous) fs.unlinkSync(path);
    try {
      await command('/usr/sbin/sshd', ['-t']);
      const after = await readSSH();
      ensure(
        Object.entries(fields).every(([k, v]) => after.split('\n').includes(k.toLowerCase() + ' ' + v)),
        'SSH 配置未引入此文件或已定义优先级更高的值。',
      );
      for (const opt of ['port', 'permitrootlogin', 'pubkeyauthentication', 'passwordauthentication']) {
        ensure(
          after
            .split('\n')
            .filter((l) => l.startsWith(opt + ' '))
            .join() ===
            raw
              .split('\n')
              .filter((l) => l.startsWith(opt + ' '))
              .join(),
          'SSH 关键配置发生变化，已取消。',
        );
      }
      await command('systemctl', ['reload', 'ssh.service']);
    } catch (e) {
      if (previous) atomic(path, previous);
      else fs.rmSync(path, { force: true });
      throw e;
    }
    return {};
  }
  async logs(scope) {
    const units = scope === 'system' ? ['--priority=warning'] : ['-u', unitName(scope) + '.service'];
    return safeLogs(
      await command('journalctl', ['--no-pager', '--quiet', '-o', 'short-iso', '-n', '180', ...units], {
        cap: 524288,
      }),
    );
  }
  async service(op, p) {
    if (op === 'list') {
      const raw = await command(
        'systemctl',
        [
          'show',
          '-p',
          'Id,Description,LoadState,ActiveState,UnitFileState',
          ...services.map((s) => s + '.service'),
        ],
        { allowed: [0, 1, 4] },
      );
      return raw
        .split(/\n{2,}/)
        .map((section) =>
          Object.fromEntries(
            section
              .split('\n')
              .filter(Boolean)
              .map((line) => [line.split('=')[0], line.slice(line.indexOf('=') + 1)]),
          ),
        )
        .filter((u) => u.LoadState === 'loaded' && services.includes(u.Id?.replace(/\.service$/, '')))
        .filter((u, i, all) => all.findIndex((v) => v.Id === u.Id) === i);
    }
    const name = unitName(p.name);
    if (op === 'logs') return this.logs(name);
    ensure(
      !['ssh', 'sshd', 'ufw', 'docker', 'mypanel-web'].includes(name),
      '此服务涉及管理连接，请使用服务器终端维护。',
    );
    const action = one(op, ['start', 'stop', 'restart', 'reload', 'enable', 'disable']);
    await command('systemctl', [action, name + '.service'], { timeout: 60000 });
    return {};
  }
  async process(op, p) {
    const pid = number(p.pid, 2, 4194304, 'PID');
    const dir = '/proc/' + pid;
    const [name, uid, stat] = [
      fs.readFileSync(dir + '/comm', 'utf8').trim(),
      fs.statSync(dir).uid,
      fs.readFileSync(dir + '/stat', 'utf8'),
    ];
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' '),
      start = fields[19];
    const cgroup = fs.readFileSync(dir + '/cgroup', 'utf8');
    const protectedProcess =
      uid < 1000 ||
      /mypanel|ssh\.service|docker\.service/.test(cgroup) ||
      /^(ssh|sshd|systemd|login|sudo|docker|containerd|cron|bash|sh|zsh)$/.test(name);
    if (op === 'detail')
      return {
        pid,
        name,
        uid,
        start,
        protected: protectedProcess,
        status: fs
          .readFileSync(dir + '/status', 'utf8')
          .split('\n')
          .filter((l) =>
            /^(State|Pid|PPid|Uid|Gid|Threads|VmRSS|VmSize|FDSize|voluntary_ctxt_switches):/.test(l),
          )
          .join('\n'),
      };
    ensure(!protectedProcess && String(p.start) === start && name === p.name, '进程受保护或已发生变化。');
    ensure(op === 'terminate', '仅支持正常结束指定用户进程。');
    process.kill(pid, 'SIGTERM');
    return {};
  }
  async close() {
    clearTimeout(this.dnsTimeout);
    const state = this.store.get('resolver', null);
    if (state?.pending) await this.resolver('restore', { id: state.id });
  }
  armDns() {
    clearTimeout(this.dnsTimeout);
    const record = this.store.get('resolver', null);
    if (!record?.pending) return;
    this.dnsTimeout = setTimeout(
      () =>
        this.resolver('restore', { id: record.id, auto: true }).catch(() => {
          // An unavailable resolver or intervening external change must not trigger a blind overwrite.
          this.dnsTimeout = setTimeout(() => this.armDns(), 60000);
          this.dnsTimeout.unref();
        }),
      Math.max(1000, record.until - Date.now()),
    );
    this.dnsTimeout.unref();
  }
  async resolver(op, p) {
    ensure(exists('/usr/bin/resolvectl'), '本机未提供 systemd-resolved，暂不支持按网卡设置 DNS。', 503);
    // Serialize snapshots with edits and timer callbacks so a second view
    // can refresh while the first view is confirming the same DNS state.
    return this.store.lock('resolver', async () => {
      const ctl = (args) =>
        command('/usr/bin/resolvectl', args, {
          timeout: 8000,
          failure: () => '无法访问 systemd-resolved，或网卡由其他服务管理。',
        });
      const before = this.store.get('resolver', null);
      if (p.auto && op === 'restore' && (!before?.pending || before.id !== p.id)) return {};
      if (op === 'list') {
        const raw = await ctl(['dns']);
        return { raw, item: before };
      }
      const target = op === 'set' ? p.target : before?.target;
      match(target, /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}$/, '无效网卡名称。');
      ensure(
        target !== 'lo' && !/^(docker|veth|br-|virbr)/.test(target) && exists('/sys/class/net/' + target),
        '请选择普通主机网卡。',
      );
      const get = async () => {
        const output = await ctl(['dns', target]);
        const match = output.match(/^Link (\d+) \([^)]+\):\s*(.*)$/);
        ensure(match, '无法确认接口的 DNS 状态。');
        const list = match[2].split(/\s+/).filter(Boolean);
        ensure(
          list.every((a) => isIP(a) && !a.includes('%')),
          '此接口包含特殊 DNS 配置，请在主机上单独维护。',
        );
        return { link: match[1], list };
      };
      const now = await get(),
        same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      const write = async (values) => ctl(['dns', target, ...(values.length ? values : [''])]);
      if (op === 'set') {
        ensure(!before, '请先确认或还原前一次更改。');
        const servers = [
          ...new Set(
            text(p.addresses, 300, 'DNS 服务器')
              .split(/[\s,，]+/)
              .filter(Boolean),
          ),
        ];
        ensure(
          servers.length >= 1 && servers.length <= 4 && servers.every((ip) => isIP(ip) && !ip.includes('%')),
          '请填写 1 至 4 个 DNS 服务器的 IP。',
        );
        ensure(!same(now.list, servers), '该接口已使用相同的 DNS 地址。');
        const item = {
          id: id(),
          target,
          link: now.link,
          prior: now.list,
          servers,
          pending: true,
          until: Date.now() + 120000,
        };
        this.store.set('resolver', item);
        this.armDns();
        try {
          await write(servers);
          const current = await get();
          ensure(
            current.link === now.link && same(current.list, servers),
            '解析器未采用指定地址，请使用标准格式的 IP。',
          );
        } catch (e) {
          try {
            const current = await get();
            if (current.link === now.link && same(current.list, servers)) await write(now.list);
            this.store.set('resolver', null);
            clearTimeout(this.dnsTimeout);
          } catch {}
          throw e;
        }
        return item;
      }
      ensure(before && before.id === key(p.id), 'DNS 状态已变更，请刷新。');
      if (!same(before.servers, now.list) || before.link !== now.link) {
        // NetworkManager, DHCP, or the administrator changed the link. Do not overwrite that change.
        this.store.set('resolver', null);
        clearTimeout(this.dnsTimeout);
        throw new Notice('网卡配置已由其他程序更新。已保留当前配置，取消原来的还原记录。', 409);
      }
      if (op === 'confirm') {
        ensure(before.pending && before.until > Date.now(), '已过确认时间，请刷新。');
        this.store.set('resolver', { ...before, pending: false });
        clearTimeout(this.dnsTimeout);
        return {};
      }
      ensure(op === 'restore', 'DNS 操作不可用。');
      await write(before.prior);
      const restored = await get();
      ensure(same(restored.list, before.prior), '未能核实还原状态，请检查网卡配置。');
      this.store.set('resolver', null);
      clearTimeout(this.dnsTimeout);
      return {};
    });
  }
  async system(op, p) {
    if (op === 'info') {
      const zone = await command('timedatectl', ['show', '--property=Timezone', '--value']).catch(() => null);
      const ntp = await command('timedatectl', ['show', '--property=NTPSynchronized', '--value']).catch(
        () => null,
      );
      return {
        zone,
        ntp,
        time: Date.now(),
        hostname: await command('hostname'),
        hosts: fs.readFileSync('/etc/hosts', 'utf8'),
        swap: fs.readFileSync('/proc/swaps', 'utf8'),
      };
    }
    if (op === 'hostname') {
      const name = match(
        p.name,
        /^[a-z][a-z0-9-]{0,61}[a-z0-9]$/,
        '主机名为 2 到 63 位小写字母、数字和横线。',
      );
      await command('hostnamectl', ['set-hostname', name]);
      return {};
    }
    if (op === 'zone') {
      const zone = match(
        p.zone,
        /^(?:UTC|[a-zA-Z][a-zA-Z0-9_+-]*(?:\/[a-zA-Z][a-zA-Z0-9_+-]*){1,2})$/,
        '时区格式错误。',
      );
      await command('timedatectl', ['set-timezone', zone]);
      return {};
    }
    if (op === 'ntp') {
      await command('timedatectl', ['set-ntp', 'true']);
      return {};
    }
    if (op === 'disks') {
      const raw = await command('lsblk', ['-bJ', '-o', 'NAME,TYPE,SIZE,FSTYPE,MOUNTPOINT,MODEL,RO,RM']);
      return JSON.parse(raw).blockdevices;
    }
    if (op === 'diskHealth') {
      const name = match(p.name, /^(?:sd[a-z]+|vd[a-z]+|nvme\d+n\d+|xvd[a-z]+)$/, '无效设备名。');
      return command('smartctl', ['-H', '-A', '/dev/' + name], { allowed: [0, 4, 8, 16, 32, 64, 128] });
    }
    if (op === 'ports') return command('ss', ['-H', '-lntu']);
    if (op === 'routes') return command('ip', ['route', 'show']);
    if (op === 'connections') return command('ss', ['-s']);
    if (op === 'mirrors') {
      const urls = text(p.urls ?? '', 1500, '镜像加速', true)
        .split(/\s+/)
        .filter(Boolean);
      ensure(
        urls.length <= 10 &&
          urls.every((u) => /^https:\/\/[a-zA-Z0-9][a-zA-Z0-9.-]+(?::\d{1,5})?\/?$/.test(u)),
        '请逐行填写 HTTPS 镜像加速地址。',
      );
      const file = '/etc/docker/daemon.json';
      ensure(exists('/usr/bin/dockerd') && exists('/etc/docker'), '未找到 Docker 或配置目录。');
      const old = exists(file) ? fs.readFileSync(file, 'utf8') : null;
      let config = {};
      try {
        config = JSON.parse(old || '{}');
      } catch {
        throw new Notice('当前 daemon.json 不是有效 JSON。');
      }
      config['registry-mirrors'] = urls;
      const tmp = join(this.root, 'daemon-check.json');
      atomic(tmp, JSON.stringify(config, null, 2) + '\n');
      await command('/usr/bin/dockerd', ['--validate', '--config-file', tmp]);
      if (old) atomic(join(this.root, 'daemon-before.json'), old);
      atomic(file, fs.readFileSync(tmp));
      fs.unlinkSync(tmp);
      return { pendingRestart: true };
    }
    throw new Notice('系统操作不可用。');
  }
  async handle(op, p) {
    const [kind, action] = op.split('.');
    if (kind === 'logs') return this.logs(p.scope);
    if (kind === 'vm') return this.vm.handle(action, p);
    if (kind === 'resolver') return this.resolver(action, p);
    if (kind === 'service') return this.service(action, p);
    if (kind === 'process') return this.process(action, p);
    if (kind === 'system') return this.system(action, p);
    if (kind === 'ssh') return this.ssh(action, p);
    if (kind === 'firewall') return this.firewall(action, p);
    throw new Notice('未支持此主机操作。');
  }
}
