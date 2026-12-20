import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { connect } from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import { atomic, ensure, Notice, localRequest, run } from './base.mjs';
import { listeners } from './edge-profile.mjs';

export const programs = { web: '/usr/local/openresty/nginx/sbin/nginx', xray: '/usr/local/bin/xray' };
const alive = (child) => !!child?.pid && child.exitCode === null && child.signalCode === null;
async function until(task, ms, reason) {
  const end = Date.now() + ms;
  do {
    if (await task()) return;
    await delay(100);
  } while (Date.now() < end);
  throw new Notice(reason, 504);
}
function available([host, port]) {
  return new Promise((resolve, reject) => {
    const s = createServer((c) => c.destroy());
    s.once('error', (e) =>
      reject(
        e.code === 'EACCES' || e.code === 'EPERM'
          ? new Notice('缺少监听端口的权限。', 403)
          : new Notice('端口 ' + port + ' 已占用或不可用。', 409),
      ),
    );
    s.listen({ host, port, exclusive: true }, () => s.close(resolve));
  });
}
// Match the listening socket in the child's own descriptor table, not just any TCP server on that port.
function owns(child, ports) {
  if (!alive(child)) return false;
  try {
    const root = '/proc/' + child.pid;
    const fds = new Set();
    for (const name of fs.readdirSync(root + '/fd')) {
      try {
        fds.add(fs.readlinkSync(root + '/fd/' + name));
      } catch {}
    }
    const lines = fs
      .readFileSync(root + '/net/tcp', 'utf8')
      .trim()
      .split('\n')
      .slice(1)
      .map((line) => line.trim().split(/\s+/));
    return ports.every(([ip, port]) =>
      lines.some(
        (cols) =>
          cols[3] === '0A' &&
          fds.has('socket:[' + cols[9] + ']') &&
          cols[1] ===
            (ip === '127.0.0.1' ? '0100007F' : '00000000') +
              ':' +
              port.toString(16).toUpperCase().padStart(4, '0'),
      ),
    );
  } catch {
    return false;
  }
}
function handshake(g) {
  return new Promise((resolve) => {
    const s = connect({
      host: '127.0.0.1',
      port: 443,
      servername: g.p.domain,
      ca: g.tls.chain,
      allowPartialTrustChain: true,
      ALPNProtocols: ['h2'],
      minVersion: 'TLSv1.3',
      rejectUnauthorized: true,
    });
    const finish = (ok) => {
      s.destroy();
      resolve(ok);
    };
    s.once('secureConnect', () =>
      finish(
        s.authorized && s.alpnProtocol === 'h2' && s.getPeerCertificate().fingerprint256 === g.meta.fingerprint,
      ),
    );
    s.setTimeout(1800, () => finish(false));
    s.once('error', () => finish(false));
    s.once('close', () => resolve(false));
  });
}

const problems = [
  [/address already in use|bind\(\).*failed.*98/i, 'port', '端口已被占用'],
  [/permission denied|operation not permitted/i, 'permission', '服务权限不足'],
  [/certificate|key values mismatch/i, 'certificate', '证书加载或证书链检查失败'],
  [/timeout|timed out/i, 'timeout', '连接或操作超时'],
  [/connection refused|upstream prematurely/i, 'upstream', '本机上游连接失败'],
  [/no such file|not found/i, 'missing', '找不到所需文件或组件'],
  [/unknown directive|invalid parameter|configuration .*failed/i, 'config', '配置或模块不兼容'],
  [/TLS handshake|ssl_do_handshake/i, 'tls', 'TLS 握手未完成'],
  [/invalid request|invalid user|invalid connection/i, 'client', '连接校验未通过'],
];
// Log only finite categories, never child output, configuration paths, peers, headers or identities.
export function eventClass(line) {
  for (const [pattern, kind, label] of problems) if (pattern.test(line)) return { kind, label };
  return { kind: 'runtime', label: '服务产生运行提示，请核对状态和配置。' };
}

export class EdgeProcesses {
  constructor(root, emit, bin = programs) {
    this.root = root;
    this.emit = emit;
    this.bin = bin;
    this.children = {};
    this.expected = new WeakSet();
    this.conf = join(root, 'openresty.conf');
    this.env = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C', HOME: root, GOMAXPROCS: '2' };
  }
  status() {
    const status = {};
    for (const k of ['web', 'xray']) {
      const c = this.children[k];
      status[k] = { running: alive(c), pid: alive(c) ? c.pid : null, since: alive(c) ? c.started : null };
      try {
        fs.accessSync(this.bin[k], fs.constants.X_OK);
        status[k].installed = true;
      } catch {
        status[k].installed = false;
      }
    }
    return status;
  }
  async test(g) {
    const status = this.status();
    ensure(
      status.web.installed && status.xray.installed,
      '需要可执行的 OpenResty 和 Xray。请核对安装位置及服务权限。',
      503,
    );
    for (const [kind, args] of [
      ['xray', ['run', '-test', '-c', join(g.dir, 'xray.json')]],
      ['web', ['-t', '-p', this.root + '/', '-c', join(g.dir, 'nginx.conf')]],
    ]) {
      const label = kind === 'web' ? 'OpenResty' : 'Xray';
      await run(this.bin[kind], args, {
        cwd: this.root,
        env: this.env,
        timeout: 9500,
        cap: 65536,
        failure: (stderr) => label + ' 配置测试失败。' + eventClass(stderr).label,
      });
    }
  }
  async ports(g, old) {
    const entries = listeners(g.p);
    for (const [k, v] of Object.entries(entries)) {
      const child = this.children[k === 'web' ? 'web' : 'xray'];
      if (old && alive(child)) {
        const oldAddresses = listeners(old.p);
        if (owns(child, [oldAddresses[k]]) && oldAddresses[k][1] === v[1] && oldAddresses[k][0] === v[0])
          continue;
        if (k === 'reality' && owns(child, [oldAddresses[k]])) continue;
      }
      await available(v);
    }
  }
  launch(kind, args) {
    const child = spawn(this.bin[kind], args, {
      cwd: this.root,
      env: this.env,
      shell: false,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.started = Date.now();
    this.children[kind] = child;
    let logged = 0,
      count = 0;
    const report = (d) => {
      if (Date.now() - logged >= 60000) {
        count = 0;
        logged = Date.now();
      }
      if (++count > 30) return;
      const line = d.toString('utf8', 0, 2048);
      if (!/warn|error|fail|emerg|alert|crit|denied|not found/i.test(line)) return;
      const { kind: code, label } = eventClass(line);
      this.emit(kind, code, label, false);
    };
    child.stderr.on('data', report);
    child.stdout.on('data', report);
    child.on('error', () => this.emit(kind, 'process', '进程启动或信号发送失败。', false));
    child.once('exit', () => {
      if (!this.expected.has(child)) this.emit(kind, 'exit', '进程意外退出，请检查配置后重新启动。', false);
    });
    return child;
  }
  async kill(kind) {
    const child = this.children[kind];
    if (!alive(child)) return;
    this.expected.add(child);
    child.kill('SIGTERM');
    try {
      await until(() => !alive(child), 3000, '等待进程停止超时。');
    } catch {
      if (alive(child)) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (e) {
          if (e.code !== 'ESRCH') throw e;
        }
        await until(() => !alive(child), 1800, '进程未停止。');
      }
    }
  }
  async stop() {
    await this.kill('xray');
    await this.kill('web');
  }
  async generation() {
    try {
      const r = await localRequest(join(this.root, 'ready.sock'), '/generation', undefined, {
        timeout: 450,
        cap: 100,
      });
      return r.code === 200 ? r.data : '';
    } catch {
      return '';
    }
  }
  async configure(g) {
    const { web, reality, xhttp } = listeners(g.p);
    const newBytes = fs.readFileSync(join(g.dir, 'nginx.conf'));
    const xbytes = fs.readFileSync(join(g.dir, 'xray.json'));
    const sameX =
      alive(this.children.xray) && this.xbytes?.equals(xbytes) && owns(this.children.xray, [reality, xhttp]);
    // Recheck the exact immutable candidate immediately before switching the live file.
    await this.test(g);
    if (!sameX) await this.kill('xray');
    atomic(this.conf, newBytes);
    if (alive(this.children.web)) {
      ensure(this.children.web.kill('SIGHUP'), 'OpenResty 重载信号未送达。', 502);
    } else {
      const sock = join(this.root, 'ready.sock');
      if (fs.lstatSync(sock, { throwIfNoEntry: false })?.isSocket()) fs.unlinkSync(sock);
      this.launch('web', ['-p', this.root + '/', '-c', this.conf]);
    }
    await until(
      async () => {
        ensure(alive(this.children.web), 'OpenResty 进程未启动，检查端口或权限。', 502);
        return owns(this.children.web, [web]) && (await this.generation()) === g.id;
      },
      6000,
      'OpenResty 未确认新的配置版本。',
    );
    if (!sameX) {
      this.launch('xray', ['run', '-c', join(g.dir, 'xray.json')]);
      this.xbytes = xbytes;
    }
    await until(
      () => {
        ensure(alive(this.children.xray), 'Xray 进程未启动，检查端口或权限。', 502);
        return owns(this.children.xray, [reality, xhttp]);
      },
      5500,
      '未确认 Xray 持有指定监听端口。',
    );
    await until(() => handshake(g), 4800, '联动入口的 TLS、证书或 HTTP/2 检查未通过。');
  }
  async restart(g) {
    await this.kill('xray');
    await this.configure(g);
  }
  async restore(g, running) {
    await this.stop();
    if (g) {
      await this.test(g);
      atomic(this.conf, fs.readFileSync(join(g.dir, 'nginx.conf')));
      if (running) await this.configure(g);
    } else fs.rmSync(this.conf, { force: true });
  }
}
