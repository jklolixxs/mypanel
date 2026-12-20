import fs from 'node:fs';
import { join } from 'node:path';
import { atomic, ensure, id, key, logLine, mkdir, Notice, number, one, readJSON, readLines } from './base.mjs';
import { fields, openrestyConfig, profile, summary, verifyTLS, xrayConfig } from './edge-profile.mjs';
import { EdgeProcesses } from './edge-runtime.mjs';

export const initialRevision = '0'.repeat(24);
export const changes = ['apply', 'rollback', 'start', 'stop', 'restart'];
const operations = ['status', 'config', 'logs', 'validate', ...changes];
const json = (v) => JSON.stringify(v) + '\n';
function syncDirectory(path) {
  const fd = fs.openSync(path, 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function secureRead(path, max = 262144) {
  const st = fs.lstatSync(path);
  ensure(
    st.isFile() && st.nlink === 1 && st.size <= max && !(st.mode & 0o077),
    '联动文件类型、大小或权限异常。',
    503,
  );
  return fs.readFileSync(path, 'utf8');
}

export class Edge {
  constructor(dir, engine, activation = '') {
    this.activation = activation;
    this.root = mkdir(dir);
    this.versions = mkdir(join(dir, 'versions'));
    mkdir(join(dir, 'logs'));
    this.current = join(dir, 'current.json');
    this.log = join(dir, 'events.ndjson');
    this.runtime = engine || new EdgeProcesses(dir, (...args) => this.event(...args));
    this.busy = '';
    this.failed = false;
  }
  event(source, kind, label, ok = true) {
    try {
      logLine(this.log, { at: Date.now(), source, kind, label, ok });
    } catch {
      this.logFailure = true;
    }
  }
  state() {
    const s = readJSON(this.current, { version: '', previous: '', revision: initialRevision, desired: false });
    if (s.version) key(s.version);
    if (s.previous) key(s.previous);
    key(s.revision);
    ensure(typeof s.desired === 'boolean' && (!s.desired || s.version), '联动状态异常。', 503);
    return s;
  }
  base(v) {
    return join(this.versions, key(v));
  }
  erase(v) {
    fs.rmSync(this.base(v), { recursive: true, force: true });
  }
  prune(s) {
    try {
      for (const file of fs.readdirSync(this.versions))
        if (/^[a-f\d]{24}$/.test(file) && file !== s.version && file !== s.previous) this.erase(file);
    } catch {
      this.event('edge', 'retention', '旧备份清理失败。', false);
    }
  }
  material(g) {
    return {
      'profile.json': json({ p: g.p, originPort: g.originPort, created: g.created, meta: g.meta }),
      'site.crt': g.tls.chain,
      'site.key': g.tls.key,
      'xray.json': json(xrayConfig(g.p)),
      'nginx.conf': openrestyConfig(g.p, g.dir, g.id, g.originPort),
    };
  }
  load(v, verify = true) {
    if (!v) return null;
    const dir = this.base(v);
    ensure(fs.lstatSync(dir).isDirectory(), '联动版本目录异常。', 503);
    const raw = JSON.parse(secureRead(join(dir, 'profile.json')));
    const g = { ...raw, dir, id: v };
    if (verify) {
      g.p = profile(g.p);
      g.tls = { chain: secureRead(join(dir, 'site.crt')), key: secureRead(join(dir, 'site.key')) };
      g.meta = verifyTLS(g.tls, g.p.domain);
      for (const [name, expected] of Object.entries(this.material(g)))
        ensure(
          secureRead(join(dir, name)) === expected,
          '联动文件发生变化，已拒绝加载。请重新校验或恢复。',
          409,
        );
    }
    return g;
  }
  describe(g) {
    if (!g) return null;
    return {
      version: g.id,
      created: g.created,
      config: summary(g.p),
      fingerprint: g.meta.fingerprint,
      until: g.meta.until,
      originPort: g.originPort,
    };
  }
  status() {
    const state = this.state(),
      processes = this.runtime.status();
    const healthy = processes.web.running && processes.xray.running;
    const unexpected = state.desired ? !healthy : processes.web.running || processes.xray.running;
    return {
      revision: state.revision,
      version: state.version,
      previous: state.previous,
      desired: state.desired,
      state: this.busy
        ? 'busy'
        : this.failed || unexpected
          ? 'degraded'
          : !state.version
            ? 'empty'
            : healthy
              ? 'running'
              : 'stopped',
      operation: this.busy,
      processes,
      logFailure: !!this.logFailure,
    };
  }
  async stage(input, old) {
    fields(input, ['revision', 'config', 'tls', 'originPort']);
    const p = profile(input.config, old?.p);
    const originPort = p.originSite ? number(input.originPort, 1024) : 0;
    ensure(
      (p.originSite || !input.originPort) && ![p.webPort, p.xhttpPort].includes(originPort),
      '站点来源端口与联动配置冲突。',
      409,
    );
    const g = {
      p,
      tls: input.tls,
      meta: verifyTLS(input.tls, p.domain),
      id: id(),
      created: Date.now(),
      originPort,
    };
    g.dir = this.base(g.id);
    fs.mkdirSync(g.dir, { mode: 0o700 });
    try {
      for (const [file, data] of Object.entries(this.material(g))) atomic(join(g.dir, file), data);
      syncDirectory(g.dir);
      syncDirectory(this.versions);
      await this.runtime.test(g);
      await this.runtime.ports(g, old);
      return g;
    } catch (e) {
      this.erase(g.id);
      throw e;
    }
  }
  async initialize() {
    const s = this.state();
    // A fresh installer authorization never reopens the previous public listener.
    if (s.version && (s.activation || '') !== this.activation) {
      atomic(join(this.root, 'before.json'), json(s));
      Object.assign(s, { activation: this.activation, desired: false, revision: id() });
      atomic(this.current, json(s));
      syncDirectory(this.root);
      this.event('edge', 'authorized', '授权已更新。保留配置，等待面板确认启动。');
    }
    this.prune(s);
    if (!s.desired) return;
    this.busy = 'start';
    try {
      const g = this.load(s.version);
      await this.runtime.test(g);
      await this.runtime.ports(g);
      await this.runtime.configure(g);
      this.event('edge', 'recovered', '已恢复上次提交的运行版本。');
    } catch {
      this.failed = true;
      await this.runtime.stop().catch(() => {});
      this.event('edge', 'recovery', '启动恢复未完成，请检查证书、端口和依赖。', false);
    } finally {
      this.busy = '';
    }
  }
  async transact(op, input) {
    const s = this.state();
    ensure(key(input.revision) === s.revision, '配置或运行状态已变更，请刷新后重试。', 409);
    const old = this.load(s.version, false);
    const was = this.runtime.status();
    let staged,
      g,
      attempt = false,
      saved = false;
    try {
      if (op === 'apply' || op === 'validate') {
        g = staged = await this.stage(input, old);
        if (op === 'validate')
          return {
            valid: true,
            revision: s.revision,
            checks: ['profile', 'certificate', 'xray', 'openresty', 'ports'],
          };
      } else {
        fields(input, ['revision']);
        ensure(old, '尚未配置联动。', 409);
        if (op === 'rollback') ensure(s.previous, '没有可回滚的版本。', 409);
        if (op !== 'stop') {
          g = this.load(op === 'rollback' ? s.previous : s.version);
          await this.runtime.test(g);
          await this.runtime.ports(g, old);
        }
      }
      const change = op === 'apply' || op === 'rollback';
      const desired = change ? s.desired : op !== 'stop';
      if (op === 'start') ensure(!was.web.running && !was.xray.running, '已有进程运行，请使用重启。', 409);
      if (op === 'stop') ensure(was.web.running || was.xray.running || s.desired, '联动已停止。', 409);
      if (op === 'restart') ensure(was.web.running || was.xray.running || s.desired, '请先启动联动。', 409);
      const next = {
        activation: this.activation,
        version: change ? g.id : s.version,
        previous: change ? s.version : s.previous,
        desired,
        revision: id(),
      };
      // Back up the committed pointer before touching either live service. Its files are immutable.
      atomic(join(this.root, 'before.json'), json(s));
      syncDirectory(this.root);
      attempt = true;
      if (!desired) {
        if (op === 'stop') await this.runtime.stop();
        if (change) atomic(join(this.root, 'openresty.conf'), secureRead(join(g.dir, 'nginx.conf')));
      } else if (op === 'restart') await this.runtime.restart(g);
      else await this.runtime.configure(g);
      atomic(this.current, json(next));
      saved = true;
      syncDirectory(this.root);
      this.failed = false;
      staged = null;
      this.prune(next);
      this.event(
        'edge',
        op,
        {
          apply: '配置已提交。',
          rollback: '已回滚到上一份配置。',
          start: '联动已启动。',
          stop: '联动已停止。',
          restart: '进程已重启。',
        }[op],
      );
      return { revision: next.revision, version: next.version, desired: next.desired };
    } catch (e) {
      if (attempt) {
        try {
          if (saved) {
            atomic(this.current, json(s));
            syncDirectory(this.root);
          }
          if (s.desired) await this.runtime.restore(this.load(s.version), true);
          else {
            await this.runtime.stop();
            if (old) atomic(join(this.root, 'openresty.conf'), secureRead(join(old.dir, 'nginx.conf')));
            else fs.rmSync(join(this.root, 'openresty.conf'), { force: true });
          }
          this.failed = false;
          this.event('edge', 'restored', '应用未成功，已恢复上次提交的状态。', false);
        } catch {
          this.failed = true;
          if (saved) staged = null;
          this.event('edge', 'restoreFailed', '恢复尚未确认，已保留版本，请人工检查。', false);
          throw new Notice('联动变更失败，自动回滚未能确认。请检查服务与备份。', 503);
        }
        const known = e instanceof Notice;
        throw new Notice(
          (known ? e.message : '联动操作失败。') + ' 已恢复上次提交的状态。',
          known ? e.status : 502,
        );
      }
      throw e;
    } finally {
      if (staged) this.erase(staged.id);
    }
  }
  async handle(op, input) {
    one(op, operations, '联动操作');
    if (op === 'status' || op === 'logs' || op === 'config') {
      fields(input, []);
      if (op === 'logs') return { rows: readLines(this.log, 120) };
      if (op === 'status') return this.status();
      const s = this.state();
      return {
        revision: s.revision,
        active: this.describe(this.load(s.version, false)),
        previous: this.describe(this.load(s.previous, false)),
      };
    }
    ensure(!this.busy, '联动操作进行中，请稍后再试。', 409);
    this.busy = op;
    try {
      return await this.transact(op, input);
    } catch (e) {
      const status = e instanceof Notice ? e.status : 500;
      this.event('edge', op, '联动操作未完成，错误码 ' + status + '。', false);
      throw e;
    } finally {
      this.busy = '';
    }
  }
  async close() {
    await this.runtime.stop();
  }
}
