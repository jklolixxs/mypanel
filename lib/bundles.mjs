// Bounded, short-lived uploads kept away from public files and Docker mounts.
import fs from 'node:fs';
import { join } from 'node:path';
import { id, key, mkdir, text, one, number, ensure } from './base.mjs';
export const chunkSize = 1024 * 1024;
const limits = { backup: 64 * chunkSize, runtime: 32 * chunkSize, snapshot: 48 * chunkSize };
export class PrivateTransfers {
  constructor(dir, kinds = ['backup', 'runtime']) {
    this.kinds = kinds;
    this.dir = mkdir(join(dir, 'incoming'));
    this.transfers = new Map();
    for (const file of fs.readdirSync(this.dir)) {
      if (/^[0-9a-f]{24}[.]part$/.test(file) && fs.lstatSync(join(this.dir, file)).isFile())
        fs.unlinkSync(join(this.dir, file));
    }
    this.expiration = setInterval(() => this.expire(), 60000);
    this.expiration.unref();
  }
  drop(t) {
    this.transfers.delete(t.ref);
    fs.rmSync(t.path, { force: true });
  }
  revoke(owner) {
    for (const t of this.transfers.values()) if (!owner || t.owner === owner) this.drop(t);
  }
  close() {
    this.revoke();
    clearInterval(this.expiration);
  }
  expire() {
    for (const item of this.transfers.values()) if (Date.now() - item.at > 600000) this.drop(item);
  }
  lookup(p) {
    const t = this.transfers.get(key(p.ref));
    ensure(t && p.owner === t.owner, '上传已失效，请重新选择文件。', 410);
    return t;
  }
  handle(p) {
    const action = one(p.action, ['begin', 'abort', 'chunk']);
    if (action === 'begin') {
      this.expire();
      const kind = one(p.kind, this.kinds);
      const owner = text(p.owner, 128, '会话');
      const size = number(p.size, 1, limits[kind], '文件大小（字节）');
      ensure(this.transfers.size < 4, '同时上传任务过多，请稍后重试。', 429);
      const ref = id(),
        path = join(this.dir, ref + '.part');
      fs.writeFileSync(path, '', { mode: 0o600, flag: 'wx' });
      this.transfers.set(ref, { ref, kind, owner, size, path, offset: 0, at: Date.now() });
      return { ref, block: chunkSize };
    }
    const t = this.lookup(p);
    if (action === 'abort') {
      this.drop(t);
      return {};
    }
    ensure(t.offset === p.offset && t.offset < t.size, '分片偏移无效。');
    const buf = Buffer.from(text(p.data, 1400000, '上传数据'), 'base64');
    ensure(
      buf.length === Math.min(t.size - t.offset, chunkSize) && fs.lstatSync(t.path).size === t.offset,
      '上传数据长度不匹配。'
    );
    fs.appendFileSync(t.path, buf);
    t.offset += buf.length;
    t.at = Date.now();
    return { offset: t.offset };
  }
  take(p, kind) {
    const t = this.lookup(p);
    ensure(t.kind === kind && t.size === t.offset, '文件未完全上传或类型不匹配。');
    try {
      const data = fs.readFileSync(t.path);
      ensure(data.length === t.size, '上传期间文件发生变化。');
      return data;
    } finally {
      this.drop(t);
    }
  }
}
// Only publish an optional index entry after the new file has been flushed and closed.
export function saveBundle(path, data, publish) {
  const fd = fs.openSync(path, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    return publish?.();
  } catch (e) {
    try {
      fs.unlinkSync(path);
    } catch {}
    throw e;
  }
}
// Publish synchronously before removal. If the file cannot be removed, keep it
// discoverable so a user or the next scheduled rotation can retry.
export function removeBundle(path, rows, item, publish) {
  publish(rows.filter((entry) => entry !== item));
  try {
    fs.rmSync(path, { force: true });
  } catch (e) {
    publish(rows);
    throw e;
  }
}
export function partOf(file, size, offset) {
  const at = number(offset, 0, size - 1, '下载偏移');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd),
      block = Buffer.alloc(Math.min(size - at, chunkSize));
    ensure(
      stat.isFile() && size === stat.size && fs.readSync(fd, block, 0, block.length, at) === block.length,
      '备份文件已改变。'
    );
    return { data: block.toString('base64'), offset: at + block.length };
  } finally {
    fs.closeSync(fd);
  }
}
