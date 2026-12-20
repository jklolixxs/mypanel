import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { hostName, equal } from '../security.mjs';
import { ensure, match, number, text, id, Notice, record } from './base.mjs';
export const fingerprint = (key) =>
  'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
export function localFingerprint() {
  const result = [];
  for (const type of ['ed25519', 'ecdsa', 'rsa']) {
    try {
      const fields = fs
        .readFileSync('/etc/ssh/ssh_host_' + type + '_key.pub', 'utf8')
        .trim()
        .split(/\s+/);
      result.push({ type, value: fingerprint(Buffer.from(fields[1], 'base64')) });
    } catch {}
  }
  return result;
}
function target(data) {
  let host;
  try {
    host = hostName(data.host);
  } catch {
    throw new Notice('请输入主机名或 IPv4 地址。');
  }
  const port = number(data.port);
  const username = match(data.username, /^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/, 'SSH 用户名格式错误。');
  const pin = match(
    data.pin,
    /^SHA256:[a-zA-Z0-9/+]{43}$/,
    '请从可信渠道取得 SSH 主机公钥指纹，格式为 SHA256:…'
  );
  return { host, port, username, pin };
}
export function connection(p) {
  const { pin, ...settings } = target(p);
  if (p.privateKey) {
    settings.privateKey = text(p.privateKey, 16000, 'SSH 私钥');
    if (p.passphrase) settings.passphrase = text(p.passphrase, 256, '私钥口令');
  } else settings.password = text(p.password, 512, 'SSH 密码');
  return { settings, pin };
}
export class Terminal {
  constructor(store) {
    this.store = store;
    this.streams = new Map();
    this.sweep = setInterval(() => {
      for (const [n, c] of this.streams) {
        if (!c.alive() || Date.now() - c.touched > 45000) this.end(n);
      }
    }, 10000);
    this.sweep.unref();
  }
  end(n) {
    const c = this.streams.get(n);
    if (!c) return;
    this.streams.delete(n);
    c.channel?.close();
    c.client.end();
    setTimeout(() => c.client.destroy(), 1000).unref();
  }
  drop(owner) {
    for (const [n, c] of this.streams) if (c.owner === owner) this.end(n);
  }
  close() {
    clearInterval(this.sweep);
    for (const n of this.streams.keys()) this.end(n);
  }
  async connect(p, session) {
    const { default: Client } = await import('../vendor/ssh.cjs');
    ensure(this.streams.size < 6, '并发终端已达上限，请断开闲置连接。', 429);
    const { pin, settings } = connection(p);
    const cols = number(p.cols || 100, 10, 400, '列数'),
      rows = number(p.rows || 24, 3, 180, '行数');
    const client = new Client();
    const ref = id(),
      item = {
        client,
        channel: null,
        owner: session.owner,
        alive: session.alive,
        touched: Date.now(),
        queued: [],
        bytes: 0,
        done: false,
      };
    this.streams.set(ref, item);
    let denied = false,
      done = false;
    return new Promise((resolve, reject) => {
      const fail = () => {
        if (done) {
          item.done = true;
          return;
        }
        done = true;
        clearTimeout(timer);
        this.end(ref);
        reject(
          new Notice(
            denied
              ? 'SSH 主机指纹不匹配，已中止连接。'
              : 'SSH 连接未建立，请核对主机、端口、账号和认证方式。',
            422
          )
        );
      };
      const timer = setTimeout(fail, 20000);
      client.once('ready', () => {
        if (done) return;
        client.shell({ term: 'xterm-256color', rows, cols }, (err, ch) => {
          if (err || done || !session.alive()) return fail();
          clearTimeout(timer);
          done = true;
          item.channel = ch;
          const append = (chunk) => {
            item.queued.push(Buffer.from(chunk));
            item.bytes += chunk.length;
            if (item.bytes > 262144) ch.pause();
          };
          ch.on('data', append);
          ch.stderr.on('data', append);
          ch.on('error', () => {
            item.done = true;
          });
          ch.on('close', () => {
            item.done = true;
          });
          resolve({ ref });
        });
      });
      client.on('error', fail);
      client.on('close', fail);
      try {
        client.connect({
          ...settings,
          hostVerifier: (key) => {
            const valid = equal(pin, fingerprint(key));
            denied = !valid;
            return valid;
          },
          readyTimeout: 15000,
          keepaliveInterval: 15000,
          keepaliveCountMax: 2,
        });
      } catch {
        fail();
      }
    });
  }
  hosts(op, p) {
    const rows = this.store.get('hosts');
    if (op === 'list') return { rows, local: localFingerprint() };
    if (op === 'save') {
      const old = p.id ? record(rows, p.id) : null;
      const item = { id: old?.id || id(), name: text(p.name, 64, '名称'), ...target(p) };
      this.store.set('hosts', old ? rows.map((x) => (x === old ? item : x)) : [...rows, item]);
      return item;
    }
    if (op === 'delete') {
      const row = record(rows, p.id);
      this.store.set(
        'hosts',
        rows.filter((x) => x !== row)
      );
      return {};
    }
    throw new Notice('未知主机操作。');
  }
  async handle(op, p, session) {
    if (op === 'connect') return this.connect(p, session);
    const c = this.streams.get(p.ref);
    ensure(c && c.owner === session.owner && c.channel, '终端已断开，请重新连接。', 410);
    if (op === 'disconnect') {
      this.end(p.ref);
      return {};
    }
    if (op === 'exchange') {
      c.touched = Date.now();
      if (!c.done && p.data) c.channel.write(text(p.data, 16384, '输入', true));
      if (!c.done && p.cols && p.rows)
        c.channel.setWindow(number(p.rows, 3, 180), number(p.cols, 10, 400), 0, 0);
      if (!c.bytes && !c.done && !p.data)
        await new Promise((resolve) => {
          const done = () => {
            clearTimeout(timer);
            c.channel.off('data', done);
            resolve();
          };
          const timer = setTimeout(done, 450);
          c.channel.once('data', done);
        });
      const data = Buffer.concat(c.queued);
      c.bytes = 0;
      c.queued = [];
      c.channel.resume();
      if (c.done) this.end(p.ref);
      return { data: data.toString('base64'), done: c.done };
    }
    throw new Notice('无效终端操作。');
  }
}
