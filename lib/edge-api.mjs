import fs from 'node:fs';
import { digest, ensure, key, number, one, record } from './base.mjs';
import { equal, token } from '../security.mjs';
import { changes } from './edge.mjs';
import { fields, visibleFields, protectedFields, domainName, verifyTLS } from './edge-profile.mjs';

const read = ['status', 'config', 'logs'];
const eligible = (s) =>
  s.active &&
  s.loopback === true &&
  s.port >= 1024 &&
  s.tls === 'off' &&
  !s.force &&
  ['proxy', 'static'].includes(s.type);

// A selected origin must be a registered, local-only website. The caller can never supply an upstream URL.
function checkBindings(panel, sites, config, expected) {
  const domain = domainName(config.domain);
  const ports = [443, number(config.webPort, 1024), number(config.xhttpPort, 1024)];
  ensure(
    panel.host !== domain && !ports.includes(panel.port) && new Set(ports).size === 3,
    '联动域名或端口冲突，请使用独立于面板的域名和端口。',
    409,
  );
  for (const row of sites) {
    if (!row.active) continue;
    ensure(
      !ports.includes(row.port) && !(row.force && ports.includes(row.plainPort)),
      '已有网站占用联动端口，请先调整站点。',
      409,
    );
    const targets = row.type === 'proxy' ? row.targets : (row.routes || []).map((r) => r.target);
    for (const target of targets) {
      const u = new URL(target);
      ensure(
        !['127.0.0.1', 'localhost', '0.0.0.0', '[::1]', domain].includes(u.hostname) ||
          !ports.includes(+(u.port || (u.protocol === 'https:' ? 443 : 80))),
        '站点代理目标与联动监听端口冲突。',
        409,
      );
    }
  }
  if (config.originSite === '') return 0;
  const site = sites.find((s) => s.id === key(config.originSite));
  ensure(
    site && eligible(site) && site.domains.includes(domain) && (!expected || site.port === expected),
    '网站来源需要启用、绑定相同域名并仅监听本机 HTTP 高端口。请先在 Xray 页更换或解除关联。',
    409,
  );
  return site.port;
}
function bindingIssue(panel, sites, active) {
  if (!active) return '';
  try {
    checkBindings(panel, sites, active.config, active.originPort);
    return '';
  } catch (e) {
    return e.status === 409 ? e.message : '网站来源或端口异常，请检查联动配置。';
  }
}

export class EdgeAPI {
  constructor(manager, now = Date.now) {
    this.m = manager;
    this.enabled = manager.config.edge === true;
    this.now = now;
    this.sessions = new Map();
  }
  forget(owner) {
    this.sessions.delete(owner);
  }
  account(session, lite) {
    ensure(session?.owner && session.alive?.(), '请先登录管理员账号。', 401);
    const now = this.now();
    for (const [k, v] of this.sessions) if (now >= v.until && now >= (v.pending?.expires || 0)) this.forget(k);
    let entry = this.sessions.get(session.owner);
    if (!entry) {
      entry = { until: 0 };
      this.sessions.set(session.owner, entry);
    }
    if (now >= entry.until) Object.assign(entry, { until: now + 60000, reads: 0, writes: 0 });
    ensure(lite ? ++entry.reads <= 90 : ++entry.writes <= 30, '联动请求过于频繁，请稍后再试。', 429);
    return entry;
  }
  call(op, input = {}) {
    return this.m.call('edge', op, input, read.includes(op) ? 5000 : 155000);
  }
  async inventory() {
    if (!this.enabled) return undefined;
    try {
      const { active, activeUnavailable } = await this.m.call('edge', 'config', {}, 1800);
      if (activeUnavailable) return { unavailable: true };
      if (active) {
        const { certId, originSite, domain } = active.config;
        return { certId, originSite, domain };
      }
    } catch {
      return { unavailable: true };
    }
  }
  // The existing alert collector runs once per minute even when the page is closed.
  async report(alerts, missing, certs) {
    if (!this.enabled) return;
    const warn = (key, detail) => alerts.push({ key, topic: 'Xray 联动', detail, link: 'xray' });
    if (!this.m.config.proxied) warn('edge-proxy', '管理代理不可用，当前使用内置 HTTPS。');
    try {
      const state = await this.m.call('edge', 'status', {}, 1800);
      if (state.logFailure) warn('edge-events', '运行日志写入失败，请检查磁盘与权限。');
      if (state.state === 'degraded') warn('edge-process', '进程与预期状态不一致，请检查服务和运行日志。');
      if (state.recovered) warn('edge-index', '已从备份恢复提交记录，请核对版本后再启动。');
      if (state.state === 'busy') {
        missing.push('edge-process', 'edge-binding', 'edge-profile', 'cert-edge');
        return;
      }
      if (!state.version) return;
      const { active, revision } = await this.m.call('edge', 'config', {}, 1800);
      if (state.revision !== revision) {
        missing.push('edge-binding', 'edge-profile', 'cert-edge');
        return;
      }
      if (!active) {
        warn('edge-profile', '当前配置不可读，请检查版本文件和权限。');
        missing.push('edge-binding', 'cert-edge');
        return;
      }
      const issue = bindingIssue(this.m.config, this.m.web.list(), active);
      if (issue) warn('edge-binding', issue);
      else if (state.desired && active.originPort && !(await this.m.web.ready()))
        warn('edge-binding', '关联的本机网站服务未就绪，请检查网站网关。');
      if (!certs.some((c) => c.id === active.config.certId && c.fingerprint === active.fingerprint))
        certs.push({ id: 'edge', name: 'Xray 联动证书副本', until: active.until });
    } catch {
      warn('edge-service', '无法查询联动服务，请检查本机控制接口。');
      missing.push('edge-events', 'edge-process', 'edge-index', 'edge-binding', 'edge-profile', 'cert-edge');
    }
  }
  // Called inside the same web lock as changes to websites and the certificate inventory.
  async guard(rows, deleting) {
    if (!this.enabled) return;
    const { active, desired, activeUnavailable } = await this.call('config');
    ensure(!activeUnavailable || !desired, '当前版本不可读。请先停止联动，再恢复配置。', 409);
    if (!active) return;
    ensure(active.config.certId !== deleting, '当前联动证书正在使用，请先在 Xray 页更换证书。', 409);
    // While authorization was revoked the origin could have been deleted. Do not lock out
    // unrelated website edits. Every start, rollback or application still rechecks all bindings.
    if (desired === false && bindingIssue(this.m.config, this.m.web.list(), active)) return;
    checkBindings(this.m.config, rows, active.config, active.originPort);
  }
  async binding(config, expected) {
    const port = checkBindings(this.m.config, this.m.web.list(), config, expected);
    if (port) ensure(await this.m.web.ready(), '未确认本机网站服务就绪。请检查网站服务或改用内置页。', 503);
    return port;
  }
  async candidate(config) {
    fields(config, [...visibleFields, ...protectedFields]);
    const originPort = await this.binding(config);
    const row = record(this.m.store.get('certs'), config.certId);
    const { crt, pem } = this.m.web.certificate(row.id);
    const tls = { chain: fs.readFileSync(crt, 'utf8'), key: fs.readFileSync(pem, 'utf8') };
    const meta = verifyTLS(tls, domainName(config.domain));
    ensure(meta.fingerprint === row.fingerprint, '证书与所选记录不一致，请检查证书文件。', 409);
    return { config, originPort, tls };
  }
  async handle(op, input, session) {
    const lite = read.includes(op);
    const owner = this.account(session, lite);
    if (lite) fields(input, []);
    if (op === 'status' && !this.enabled) return { state: 'disabled', enabled: false };
    ensure(this.enabled, '联动服务尚未启用，请先在服务器上启用。', 503);
    if (lite) {
      const result = await this.call(op);
      if (op === 'status') return { ...result, enabled: true, panelProxy: !!this.m.config.proxied };
      if (op === 'logs') return result;
      const sites = this.m.web.list();
      return {
        ...result,
        bindingIssue: bindingIssue(this.m.config, sites, result.active),
        previousIssue: bindingIssue(this.m.config, sites, result.previous),
        certificates: this.m.store
          .get('certs')
          .map(({ id, name, until, fingerprint, type }) => ({ id, name, until, fingerprint, type })),
        sites: sites.filter(eligible).map(({ id, name, port, domains }) => ({ id, name, port, domains })),
      };
    }
    ensure(session.elevated, '请重新验证管理密码。', 428);
    const prepare = op === 'prepare';
    const action = prepare ? one(input.action, changes, '确认操作') : one(op, ['validate', ...changes]);
    const editing = ['apply', 'validate'].includes(action);
    fields(input, [
      'revision',
      ...(editing ? ['config'] : []),
      ...(prepare ? ['action'] : op === 'validate' ? [] : ['ticket']),
    ]);
    const revision = key(input.revision);
    if (editing) {
      fields(input.config, [...visibleFields, ...protectedFields]);
      ensure(Buffer.byteLength(JSON.stringify(input.config)) <= 16384, '联动配置超过大小限制。', 413);
    }
    const fingerprint = digest(JSON.stringify([action, revision, input.config]));
    if (prepare) {
      const state = await this.call('status');
      ensure(state.revision === revision && !state.operation, '状态已变化或正在执行其他操作，请刷新。', 409);
      ensure(session.alive(), '会话已结束。', 401);
      const ticket = token(24),
        expires = this.now() + 60000;
      owner.pending = { fingerprint, hash: digest(ticket), expires };
      return { ticket, expires };
    }
    if (op !== 'validate') {
      const pending = owner.pending;
      delete owner.pending;
      ensure(
        pending &&
          pending.expires > this.now() &&
          typeof input.ticket === 'string' &&
          input.ticket.length === 32 &&
          equal(pending.hash, digest(input.ticket)) &&
          equal(pending.fingerprint, fingerprint),
        '确认已失效或内容有变，请重新确认。',
        409,
      );
    }
    ensure(!this.m.store.locks.has('web'), '网站或联动正在变更，请稍后重试。', 409);
    return this.m.store.lock('web', async () => {
      const args = { revision };
      if (editing) Object.assign(args, await this.candidate(input.config));
      else if (op !== 'stop') {
        const state = await this.call('config');
        const entry = op === 'rollback' ? state.previous : state.active;
        ensure(state.revision === revision && entry, '没有匹配的版本，请刷新后再试。', 409);
        await this.binding(entry.config, entry.originPort);
      }
      ensure(session.alive(), '会话已结束。', 401);
      if (op !== 'validate') {
        ensure(
          this.m.audit('xray.' + op, true, 'intent', session.peer),
          '审计记录写入失败，未发送控制命令。请检查面板磁盘和权限。',
          503,
        );
      }
      return this.call(op, args);
    });
  }
}
