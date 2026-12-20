import fs from 'node:fs';
import { join } from 'node:path';
import * as http from 'node:http';
import * as https from 'node:https';
import { createHash } from 'node:crypto';
import {
  Store,
  mkdir,
  ensure,
  Notice,
  text,
  id,
  rpc,
  one,
  match,
  number,
  logLine,
  readLines,
  record,
  sockets,
  DATA,
  message,
  atomic,
  key,
} from './base.mjs';
import { Files, FileTransfers, inside } from './files.mjs';
import { Sites } from './sites.mjs';
import { EdgeAPI } from './edge-api.mjs';
import { Monitor, UsageRules, processList, networkInfo, diskList } from './monitor.mjs';
import { remoteQuery } from './remote.mjs';
import { transfer, archiveAction } from './resources.mjs';
import { Terminal } from './terminal.mjs';
import { Alerts } from './alerts.mjs';
import { Tasks } from './tasks.mjs';
import { dnsAction } from './dns.mjs';
import { appList } from './docker.mjs';
import { composeSpec } from './compose.mjs';
const defaults = {
  alias: 'mypanel',
  idle: 15,
  theme: 'light',
  accent: 'blue',
  refresh: 3,
  hideAddress: true,
  cpu: 90,
  memory: 90,
  disk: 85,
  cert: 21,
};
const readonly = new Set(
  'alerts.list sessions.list home.summary home.metrics monitor.series monitor.overview monitor.alerts system.disks system.network system.process usage.list sites.list sites.stats sites.analytics sites.logs sites.config sites.integrity sites.check certs.list certs.download files.list files.read files.download files.trash templates.list stacks.list stacks.validate links.list hosts.list sync.list docker.ping docker.resource docker.overview docker.containers docker.images docker.volumes docker.networks docker.registries docker.config docker.compose.list docker.compose.validate docker.compose.read docker.db.list docker.db.users docker.db.sync docker.db.catalog docker.db.inspect docker.db.backups docker.db.download host.ssh.status host.ssh.logs host.firewall.status host.firewall.preview host.service.list host.service.logs host.process.detail host.system.disks host.system.info host.resolver.list host.system.routes host.system.ports host.system.connections host.system.diskHealth host.logs host.vm.overview host.vm.list host.vm.templates host.vm.images host.vm.networks host.vm.pools settings.read logs.panel apps.list tasks.list tasks.logs tasks.availability snapshots.list snapshots.download dns.list dns.lookup dns.export dns.cloudList memo.read tools.report tools.checksum tools.convert terminal.exchange terminal.disconnect'.split(
    ' ',
  ),
);
const writes = new Set(
  (
    'alerts.ack sessions.revoke sites.save sites.toggle sites.baseline sites.lock sites.delete sites.guard sites.policy certs.generate certs.import certs.replace certs.delete ' +
    'files.mkdir files.create files.write files.upload files.delete files.restore files.purge files.move files.copy files.rename ' +
    'archive.pack archive.extract archive.publish transfer.begin transfer.chunk transfer.abort transfer.finish ' +
    'templates.save templates.delete stacks.save stacks.delete links.save links.delete links.query hosts.save hosts.delete ' +
    'docker.activity docker.bundle docker.prepare docker.setup docker.install docker.runtime docker.create docker.imagePull docker.imageRemove docker.imageTag docker.networkCreate docker.networkRemove docker.networkLink docker.volumeCreate docker.volumeRemove docker.preferences docker.registrySave docker.registryDelete ' +
    'docker.compose.save docker.compose.restore docker.compose.up docker.compose.down docker.compose.start docker.compose.stop docker.compose.restart docker.compose.delete ' +
    'docker.db.install docker.db.create docker.db.describe docker.db.remove docker.db.userAdd docker.db.userRemove docker.db.userPassword docker.db.drop docker.db.browse docker.db.backup docker.db.restore docker.db.import docker.db.deleteBackup ' +
    'host.vm.manage host.vm.networkCreate host.vm.poolCreate host.vm.templateSave host.vm.templateDelete host.vm.create host.service.start host.service.stop host.service.restart host.service.reload host.service.enable host.service.disable ' +
    'host.resolver.set host.resolver.confirm host.resolver.restore host.ssh.tune host.ssh.reset host.system.mirrors host.system.hostname host.system.zone host.system.ntp host.firewall.add host.firewall.remove host.process.terminate ' +
    'usage.save usage.delete usage.reset settings.save tasks.save tasks.toggle tasks.import tasks.run tasks.delete snapshots.create snapshots.restore snapshots.delete snapshots.upload snapshots.import ' +
    'dns.cloudSave dns.cloudDelete dns.save dns.delete tools.clean memo.save terminal.connect sync.push sync.pull'
  ).split(' '),
);
export function isRead(op, p) {
  if (op === 'docker.bundle' || op === 'snapshots.upload') return ['abort', 'chunk'].includes(p.action);
  if (op === 'transfer.begin') return p.upload === false;
  if (['transfer.chunk', 'transfer.abort', 'transfer.finish'].includes(op)) return true;
  if (op === 'docker.activity') return ['logs', 'detail', 'stats'].includes(p.action);
  if (op === 'docker.runtime') return p.action === 'read';
  if (op === 'docker.db.browse') return ['get', 'page', 'columns', 'detail'].includes(p.action);
  if (op === 'host.vm.manage') return p.action === 'info';
  return readonly.has(op);
}
for (const op of ['status', 'config', 'logs']) readonly.add('xray.' + op);
for (const op of ['validate', 'prepare', 'apply', 'rollback', 'start', 'stop', 'restart'])
  writes.add('xray.' + op);
const noAudit = new Set(
  'terminal.exchange terminal.disconnect home.metrics monitor.series home.summary monitor.overview apps.list'.split(
    ' ',
  ),
);
export class Manager {
  constructor(config, { dir = DATA, call = rpc, monitor } = {}) {
    this.dir = mkdir(dir);
    this.config = config;
    this.call = call;
    this.store = new Store(join(dir, 'state'));
    this.files = new Files(dir, this.store);
    this.web = new Sites(dir, this.store, this.files, config);
    this.edge = new EdgeAPI(this);
    this.web.edge = this.edge;
    this.stream = new FileTransfers(dir, this.files, this.store);
    this.monitor = monitor || new Monitor(dir);
    this.monitor.usage = new UsageRules(this.store);
    this.terminal = new Terminal(this.store);
    this.alerts = new Alerts(this.store, () => this.report());
    this.tasks = new Tasks(this);
    this.log = join(dir, 'events.ndjson');
    this.settings = { ...defaults, ...this.store.get('preferences', {}) };
    this.cacheUntil = 0;
  }
  start() {
    this.web.start();
    this.alerts.start();
    this.monitor.start();
    this.tasks.start();
    this.web.reconcile().catch(() => this.audit('sites.reload', false, 'system'));
  }
  close() {
    this.web.stop();
    this.alerts.close();
    if (this.monitor.usage?.rows.length)
      try {
        this.monitor.usage.save();
      } catch {}
    this.monitor.stop();
    this.tasks.stop();
    this.terminal.close();
    this.stream.close();
  }
  audit(op, ok, scope = 'manage', ip) {
    const row = { at: Date.now(), op, ok, scope };
    if (ip)
      row.peer = ip.includes(':')
        ? ip.split(':').slice(0, 3).join(':') + '…'
        : ip.split('.').slice(0, 3).join('.') + '.*';
    try {
      logLine(this.log, row);
      return true;
    } catch {
      return false;
    }
  }
  capabilities() {
    return {
      docker: fs.existsSync(sockets.docker),
      host: fs.existsSync(sockets.host),
      web: fs.existsSync(this.web.socket),
      edge: this.edge.enabled && fs.existsSync(sockets.edge),
    };
  }
  async installed(force = false) {
    if (!force && this.cache && Date.now() < this.cacheUntil) return this.cache;
    const available = this.capabilities();
    if (!available.docker) return { docker: false, rows: [], db: [], count: null, running: null };
    this.cacheUntil = Date.now() + 12000;
    this.cache = this.call('docker', 'inventory', {}, 16000)
      .then(({ all, databases }) => ({
        docker: true,
        databases,
        rows: all.filter((x) => x.app && appList.some((v) => v.key === x.app)),
        count: all.length,
        running: all.filter((x) => x.state === 'running').length,
      }))
      .catch((e) => ({ docker: false, error: message(e), rows: [], db: [], count: null, running: null }));
    return this.cache;
  }
  async summary(force = false) {
    const sites = this.web.list(),
      apps = await this.installed(force),
      tasks = this.store.get('tasks'),
      caps = this.capabilities();
    let traffic;
    if (sites.length) {
      try {
        const x = await this.web.analytics({ minutes: 60 });
        traffic = {
          ...x.total,
          at: x.at,
          partial: x.rows.some((v) => v.invalid || v.gap || v.pending || v.unavailable),
        };
      } catch {
        traffic = { error: true };
      }
    }
    return {
      sites: sites.length,
      traffic,
      active: sites.filter((x) => x.active).length,
      certs: this.store.get('certs').length,
      databases: apps.docker ? apps.databases : null,
      apps: apps.rows,
      containers: apps.count,
      running: apps.running,
      enabledTasks: tasks.filter((x) => x.enabled).length,
      caps,
      ready: apps.docker,
      error: apps.error,
      notes: this.store.get('memo', { content: '' }).content,
      settings: this.settings,
    };
  }
  async report() {
    const x = await this.monitor.sample(),
      s = this.settings;
    const missing = [],
      alerts = await this.monitor.usage.alerts(x, missing),
      lines = [];
    const percent = (v) => (v ? Math.round((v[0] * 1000) / v[1]) / 10 : null);
    for (const [label, value, threshold] of [
      ['CPU', x.cpu, s.cpu],
      ['内存', percent(x.memory), s.memory],
      ['磁盘', percent(x.rootDisk), s.disk],
    ]) {
      if (value === null) {
        missing.push(label);
        continue;
      }
      lines.push(label + ' ' + value + '%');
      if (value >= threshold)
        alerts.push({
          topic: label,
          detail: label + ' 达到 ' + value + '%，设置阈值为 ' + threshold + '%。',
          link: 'monitor',
        });
    }
    const automatic = (await this.web.cert('list', {})).automatic
      .filter((x) => {
        if (x.active && !x.until) missing.push('cert-domain-' + x.domain);
        return x.active && x.until;
      })
      .map((x) => ({ id: 'domain-' + x.domain, name: x.domain, until: x.until }));
    const certs = [
      ...this.store.get('certs'),
      ...automatic,
      { id: 'panel', name: '面板 HTTPS', until: Date.parse(this.config.x509.validTo) },
    ];
    await this.edge?.report(alerts, missing, certs);
    for (const cert of certs) {
      const days = Math.ceil((cert.until - Date.now()) / 86400000);
      if (days <= s.cert)
        alerts.push({
          key: 'cert-' + cert.id,
          topic: '证书',
          detail: cert.name + (days <= 0 ? ' 已到期或即将到期。' : ' 还剩 ' + days + ' 天到期。'),
          link: cert.id === 'panel' ? 'security' : cert.id === 'edge' ? 'xray' : 'certs',
        });
    }
    const tasks = this.store.get('tasks');
    for (const t of tasks.filter((x) => x.last?.ok === false))
      alerts.push({
        key: 'task-' + t.id,
        topic: '计划任务',
        detail: '“' + t.name + '” 上次执行失败。',
        link: 'tasks',
      });
    lines.push(
      '网站 ' + this.web.list().length + ' 个',
      '任务 ' + tasks.length + ' 个',
      '告警 ' + alerts.length + ' 条',
    );
    const ack = new Set(this.alerts.rows.filter((r) => r.ack && !r.resolved).map((r) => r.key));
    for (const item of alerts) if (ack.has(item.key || item.topic)) item.ack = true;
    return { at: x.at, lines, alerts, missing };
  }
  async checkSite(ref, probe = {}) {
    const item = record(this.web.list(), ref);
    ensure(item.active, '站点已停用。');
    const begin = performance.now(),
      tls = item.tls !== 'off',
      domain = item.domains[0];
    probe.domain = domain;
    probe.port = item.port;
    probe.tls = tls;
    const ca = item.tls === 'manual' ? fs.readFileSync(this.web.certificate(item.cert).crt) : undefined;
    return new Promise((resolve, reject) => {
      const req = (tls ? https : http).get(
        {
          host: '127.0.0.1',
          port: item.port,
          servername: domain,
          headers: { Host: domain + ':' + item.port },
          agent: false,
          ca,
          method: 'HEAD',
          signal: AbortSignal.timeout(5500),
        },
        (res) => {
          res.resume();
          probe.status = res.statusCode;
          probe.httpMs = Math.ceil(performance.now() - begin);
          const desc = 'HTTP ' + res.statusCode + '，' + probe.httpMs + ' ms';
          if (res.statusCode >= 400) reject(new Notice(desc, 422));
          else resolve(desc);
        },
      );
      req.on('error', () => reject(new Notice('本机访问失败，请检查站点状态、证书和目标服务。', 422)));
    });
  }
  configuration(op, p) {
    if (op === 'read')
      return {
        settings: this.settings,
        caps: this.capabilities(),
        host: this.config.host,
        port: this.config.port,
        version: '2.1.0',
        root: '/opt/mypanel',
        platform: process.platform,
      };
    ensure(op === 'save', '设置操作无效。');
    const s = { ...this.settings, ...p };
    const next = {
      alias: text(s.alias, 22, '面板别名'),
      hideAddress: !!s.hideAddress,
      theme: one(s.theme, ['light', 'dark', 'auto']),
      accent: one(s.accent, ['blue', 'teal', 'violet']),
      idle: number(s.idle, 3, 15, '空闲分钟'),
      refresh: one(+s.refresh, [0, 3, 5, 10, 30]),
      cpu: number(s.cpu, 1, 100),
      disk: number(s.disk, 1, 100),
      memory: number(s.memory, 1, 100),
      cert: number(s.cert, 1, 90, '证书提醒天数'),
    };
    this.store.set('preferences', next);
    this.settings = next;
    return next;
  }
  records(name, op, p) {
    const rows = this.store.get(name);
    if (op === 'list') return rows;
    if (op === 'validate' && name === 'stacks') return composeSpec(p.content, p.public);
    if (op === 'delete') {
      const row = record(rows, p.id);
      this.store.set(
        name,
        rows.filter((x) => x !== row),
      );
      return {};
    }
    ensure(op === 'save', '记录操作无效。');
    const old = p.id ? record(rows, p.id) : null;
    const item = { id: old?.id || id(), name: text(p.name, 64, '名称'), updated: Date.now() };
    ensure(rows.length < 250 || old, '请先清理不再使用的记录。');
    if (name === 'links') {
      item.engine = one(p.engine, ['mysql', 'postgres', 'redis', 'mongo']);
      item.host = match(p.host, /^[a-z0-9.-]{1,253}$/i, '请输入主机名或 IPv4。');
      item.port = number(p.port);
      item.base = p.base ? match(p.base, /^[A-Za-z_][A-Za-z0-9_-]{0,62}$/, '数据库名称无效。') : '';
      item.username = match(p.username, /^[a-zA-Z0-9_.-]{1,63}$/, '请输入数据库用户名。');
    } else {
      item.content = text(p.content, 120000, '模板内容');
      if (name === 'stacks') composeSpec(item.content, false);
    }
    this.store.set(name, old ? rows.map((x) => (x === old ? item : x)) : [item, ...rows]);
    return item;
  }
  async tools(op, p) {
    if (op === 'report') return this.report();
    if (op === 'checksum') {
      const data = text(p.content, 1000000, '内容', true);
      return {
        sha256: createHash('sha256').update(data).digest('hex'),
        sha512: createHash('sha512').update(data).digest('hex'),
        bytes: Buffer.byteLength(data),
      };
    }
    if (op === 'convert') {
      const value = text(p.content, 100000, '内容');
      try {
        if (p.mode === 'json') return JSON.stringify(JSON.parse(value), null, 2);
        if (p.mode === 'decode') return Buffer.from(value, 'base64').toString();
        if (p.mode === 'encode') return Buffer.from(value).toString('base64');
        if (p.mode === 'time') return new Date(+value * (value.length === 10 ? 1000 : 1)).toISOString();
        if (p.mode === 'url') return encodeURIComponent(value);
        return decodeURIComponent(value);
      } catch {
        throw new Notice('请核对输入格式。');
      }
    }
    if (op === 'clean') {
      const rows = this.store.get('trash');
      let n = 0;
      for (const item of rows.filter((v) => Date.now() - v.at > 7 * 86400000)) {
        await this.web.handle('files', 'purge', { id: item.id });
        n++;
      }
      return { count: n };
    }
    throw new Notice('工具不可用。');
  }
  async handle(action, input, session) {
    const [group, ...rest] = action.split('.'),
      op = rest.join('.'),
      p = input;
    if (action === 'home.summary') return this.summary(p.force === true);
    if (action === 'home.metrics' || action === 'monitor.overview') return this.monitor.sample();
    if (action === 'monitor.series') return this.monitor.series(p.range || 'live');
    if (action === 'monitor.alerts') return this.report();
    if (group === 'alerts') return this.alerts.handle(op, p);
    if (group === 'xray') return this.edge.handle(op, p, session);
    if (group === 'sessions') return session.control(op, p);
    if (group === 'usage') return this.monitor.usage.handle(op, p, await this.monitor.sample());
    if (action === 'system.disks') return diskList();
    if (action === 'system.network') return networkInfo();
    if (action === 'system.process') return processList();
    if (action === 'apps.list') return { catalog: appList, ...(await this.installed(p.force === true)) };
    if (action === 'logs.panel')
      return readLines(this.log, 1000).filter((x) => !p.scope || x.scope === p.scope);
    if (action === 'sites.check') return this.checkSite(p.id);
    if (action === 'memo.read') return this.store.get('memo', { content: '' });
    if (action === 'memo.save')
      return this.store.set('memo', { content: text(p.content, 2000, '备忘录', true) });
    if ((action === 'sites.list' || action === 'certs.list') && this.edge.enabled) {
      const result = await this.web.handle(group, op, p);
      return { ...result, edge: await this.edge.inventory() };
    }
    if (['files', 'sites', 'certs'].includes(group)) return this.web.handle(group, op, p);
    if (action === 'links.query') return remoteQuery(this.store, p);
    if (['templates', 'stacks', 'links'].includes(group)) return this.records(group, op, p);
    if (group === 'docker' || group === 'host') {
      if (!isRead(action, p)) this.cacheUntil = 0;
      if (group === 'docker' && ['bundle', 'db.import', 'runtime'].includes(op))
        return this.call(group, op, { ...p, owner: session.owner });
      return this.call(group, op, p);
    }
    if (group === 'archive') return archiveAction(this, op, p);
    if (group === 'transfer') return this.stream.handle(op, p, session);
    if (group === 'sync') return transfer(this, op, p, session);
    if (group === 'terminal') return this.terminal.handle(op, p, session);
    if (group === 'hosts') {
      const result = this.terminal.hosts(op, p);
      if (op === 'list' && !result.local.length && this.capabilities().host)
        result.local = await this.call('host', 'ssh.fingerprints', {}).catch(() => []);
      return result;
    }
    if (group === 'dns') return dnsAction(this.store, op, p);
    if (group === 'settings') return this.configuration(op, p);
    if (group === 'tasks') return this.tasks.handle(op, p);
    if (group === 'snapshots') return this.tasks.snapshots(op, { ...p, owner: session.owner });
    if (group === 'tools') return this.tools(op, p);
    throw new Notice('未知管理操作。', 404);
  }
  async dispatch(body, session, ip) {
    ensure(
      body &&
        typeof body === 'object' &&
        typeof body.op === 'string' &&
        /^[a-zA-Z]{2,20}(?:\.[a-zA-Z]{2,28}){1,3}$/.test(body.op),
      '请求格式错误。',
    );
    const op = body.op,
      p = body.input || {};
    ensure(p && Object.getPrototypeOf(p) === Object.prototype, '操作参数错误。');
    ensure(readonly.has(op) || writes.has(op), '管理操作不存在。', 404);
    const read = isRead(op, p);
    const audit =
      op.startsWith('xray.') ||
      (!noAudit.has(op) && (!read || op === 'transfer.begin' || /download|logs|browse|\.read$/.test(op)));
    try {
      if (!read) ensure(session.elevated, '请重新验证管理密码。', 428);
      const result = await this.handle(op, p, session);
      if (audit) this.audit(op, true, 'manage', ip);
      return result;
    } catch (e) {
      if (audit) this.audit(op, false, 'manage', ip);
      throw e;
    }
  }
}
