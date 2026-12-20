import fs from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { mkdir, ensure, text, match, id, key, record, digest, atomic, Notice } from './base.mjs';
const MAX = 4 * 1024 * 1024;
export function parts(path = '') {
  text(path, 750, '路径', true);
  const a = path
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean);
  ensure(
    a.length <= 36 &&
      !a.some(
        (v) =>
          v === '.' ||
          v === '..' ||
          /[\x00-\x1f\\:*?"<>|]/.test(v) ||
          v.startsWith('.mp-') ||
          Buffer.byteLength(v) > 200
      ),
    '路径或文件名无效。'
  );
  return a;
}
export const leaf = (name) => {
  const p = parts(name);
  ensure(p.length === 1 && p[0] === name, '名称中不能包含路径。');
  return p[0];
};
export function inside(root, relative = '', { newFile = false, folder = false } = {}) {
  const segments = parts(relative);
  let path = root;
  const verify = (name, dir) => {
    const st = fs.lstatSync(name);
    ensure(dir ? st.isDirectory() : st.isFile() || st.isDirectory(), '不允许操作链接或特殊文件。');
    return st;
  };
  verify(root, true);
  for (let i = 0; i < segments.length; i++) {
    path = join(path, segments[i]);
    if (i === segments.length - 1 && newFile) {
      ensure(!fs.lstatSync(path, { throwIfNoEntry: false }), '目标已存在。');
      continue;
    }
    verify(path, folder || i < segments.length - 1);
  }
  return path;
}
function binary(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const st = fs.fstatSync(fd);
    ensure(st.isFile() && st.size <= MAX, '仅能读取不大于 4 MiB 的普通文件。');
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
export function walkStatus(root, max = 3000) {
  const out = {};
  let total = 0;
  function visit(rel) {
    const dir = inside(root, rel, { folder: true });
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = rel ? rel + '/' + d.name : d.name;
      if (d.isDirectory()) {
        visit(name);
        continue;
      }
      ensure(d.isFile(), '发现特殊文件。');
      const data = binary(join(dir, d.name));
      total += data.length;
      ensure(total <= 33554432 && Object.keys(out).length < max, '目录内容超过 32 MiB 或文件数量超限。');
      out['/' + name] = digest(data);
    }
  }
  visit('');
  return out;
}
export class Files {
  constructor(dir, store) {
    this.root = mkdir(join(dir, 'files'));
    this.trash = mkdir(join(dir, 'trash'));
    this.store = store;
    mkdir(join(this.root, 'sites'));
    mkdir(join(this.root, 'uploads'));
  }
  checkProtected(rel, strict = false) {
    const p = parts(rel);
    ensure(p.length > 0 && !(p.length === 1 && ['sites', 'uploads'].includes(p[0])), '此目录由面板维护。');
    if (p[0] !== 'sites' || p.length < 2) return;
    const site = this.store.get('sites').find((x) => x.name === p[1]);
    ensure(!site?.locked, '该站点已启用写保护，请在网站防篡改中先解除。');
    if (strict) ensure(!site || p.length > 2, '请从网站管理中先移除站点。');
  }
  async handle(op, p) {
    const rel = parts(p.path).join('/'),
      file = inside(this.root, rel);
    if (op === 'list') {
      const rows = fs.readdirSync(file, { withFileTypes: true }).filter((d) => d.isDirectory() || d.isFile());
      ensure(rows.length <= 3500, '单个目录项目过多。');
      return {
        path: rel,
        managed: rel === 'sites' ? this.store.get('sites').map((x) => x.name) : [],
        rows: rows
          .map((d) => {
            const s = fs.lstatSync(join(file, d.name));
            return {
              name: d.name,
              dir: s.isDirectory(),
              size: s.size,
              mtime: s.mtimeMs,
              mode: (s.mode & 511).toString(8),
            };
          })
          .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'zh-CN')),
      };
    }
    if (op === 'read' || op === 'download') {
      const data = binary(file);
      if (op === 'read')
        ensure(
          !data.includes(0) && data.length <= 524288 && Buffer.from(data.toString()).equals(data),
          '仅可编辑 512 KiB 以内的 UTF-8 文本，请下载后查看。'
        );
      return {
        name: basename(file),
        data: data.toString(op === 'read' ? 'utf8' : 'base64'),
        hash: digest(data),
      };
    }
    if (op === 'trash')
      return this.store.get('trash').filter((x) => fs.existsSync(join(this.trash, key(x.id))));
    if (op === 'restore' || op === 'purge') {
      const rows = this.store.get('trash'),
        item = record(rows, p.id),
        from = join(this.trash, item.id);
      if (op === 'restore') {
        this.checkProtected(item.path, true);
        fs.renameSync(from, inside(this.root, item.path, { newFile: true }));
      } else fs.rmSync(from, { recursive: true });
      this.store.set(
        'trash',
        rows.filter((e) => e.id !== item.id)
      );
      return {};
    }
    if (op === 'mkdir' || op === 'create' || op === 'upload') {
      const dest = (rel ? rel + '/' : '') + leaf(p.name);
      this.checkProtected(dest);
      const path = inside(this.root, dest, { newFile: true });
      if (op === 'mkdir') fs.mkdirSync(path, { mode: 0o700 });
      else {
        const bytes =
          op === 'upload'
            ? Buffer.from(text(p.data, 5600000, '文件', true), 'base64')
            : Buffer.from(text(p.data ?? '', 524288, '内容', true));
        ensure(bytes.length <= MAX, '文件不能超过 4 MiB。');
        fs.writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
      }
      return {};
    }
    this.checkProtected(rel, true);
    if (op === 'write') {
      ensure(digest(binary(file)) === p.hash, '文件已被其他操作更改，请刷新后重新编辑。', 409);
      const data = Buffer.from(text(p.data, 524288, '内容', true));
      ensure(data.length <= 524288, '文件不能超过 512 KiB。');
      atomic(file, data);
      return { hash: digest(data) };
    }
    if (op === 'rename' || op === 'move' || op === 'copy') {
      const to =
        op === 'rename' ? [...parts(rel).slice(0, -1), leaf(p.name)].join('/') : parts(p.to).join('/');
      this.checkProtected(to, true);
      ensure(!to.startsWith(rel + '/'), '无法移动到自身子目录。');
      const dest = inside(this.root, to, { newFile: true });
      if (op === 'copy') fs.writeFileSync(dest, binary(file), { flag: 'wx', mode: 0o600 });
      else fs.renameSync(file, dest);
      return {};
    }
    if (op === 'delete') {
      const item = { id: id(), path: rel, at: Date.now() };
      this.store.set('trash', [item, ...this.store.get('trash')]);
      fs.renameSync(file, join(this.trash, item.id));
      return {};
    }
    throw new Notice('不支持的文件操作。');
  }
}

// Each request uses a bounded buffer. Uncommitted files never enter a published directory.
const MAX_TRANSFER = 128 * 1024 * 1024,
  BLOCK = 1024 * 1024;
export class FileTransfers {
  constructor(dir, files, store) {
    this.dir = mkdir(join(dir, 'incoming'));
    this.files = files;
    this.store = store;
    this.active = new Map();
    for (const name of fs.readdirSync(this.dir)) {
      const file = join(this.dir, name);
      if (/^[a-f0-9]{24}\.stage$/.test(name) && fs.lstatSync(file).isFile()) fs.unlinkSync(file);
    }
    this.timer = setInterval(() => this.expire(), 60000);
    this.timer.unref();
  }
  drop(owner) {
    for (const [key, v] of this.active) if (v.owner === owner) this.discard(key);
  }
  expire() {
    for (const [key, v] of this.active) if (Date.now() - v.time > 600000) this.discard(key);
  }
  discard(key) {
    const task = this.active.get(key);
    if (!task) return;
    this.active.delete(key);
    if (task.file) fs.rmSync(task.file, { force: true });
  }
  close() {
    clearInterval(this.timer);
    for (const key of this.active.keys()) this.discard(key);
  }
  async handle(op, p, session) {
    return this.store.lock('web', () => {
      const root = this.files.root;
      if (op === 'begin') {
        ensure(this.active.size < 4, '同时传输文件过多，请稍后重试。', 429);
        const dest = parts(p.path).join('/');
        if (p.upload === true) this.files.checkProtected(dest);
        const upload = p.upload === true,
          ref = id(),
          info = { owner: session.owner, ref, time: Date.now(), dest, upload, offset: 0 };
        if (upload) {
          ensure(Number.isInteger(p.size) && p.size >= 0 && p.size <= MAX_TRANSFER, '一次最多上传 128 MiB。');
          inside(root, dest, { newFile: true });
          info.size = p.size;
          info.file = join(this.dir, ref + '.stage');
          fs.writeFileSync(info.file, '', { flag: 'wx', mode: 0o600 });
        } else {
          const path = inside(root, dest);
          const st = fs.lstatSync(path);
          ensure(st.isFile() && st.size <= MAX_TRANSFER, '只支持下载 128 MiB 以内的普通文件。');
          Object.assign(info, { size: st.size, inode: st.ino, mtime: st.mtimeMs });
        }
        this.active.set(ref, info);
        return { ref, size: info.size, block: BLOCK };
      }
      const info = this.active.get(p.ref);
      ensure(info && info.owner === session.owner, '文件传输已结束。', 410);
      info.time = Date.now();
      if (op === 'abort') {
        this.discard(info.ref);
        return {};
      }
      ensure(info.offset === p.offset, '传输偏移量不一致，请重试。');
      const amount = Math.min(info.size - info.offset, BLOCK);
      if (op === 'chunk' && amount > 0) {
        let data;
        if (info.upload) {
          const block = Buffer.from(text(p.data, 1400000, '上传数据'), 'base64');
          ensure(block.length === amount && fs.lstatSync(info.file).size === info.offset, '分片长度不一致。');
          fs.appendFileSync(info.file, block);
        } else {
          const path = inside(root, info.dest);
          const fd = fs.openSync(path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
          try {
            const st = fs.fstatSync(fd),
              buf = Buffer.alloc(amount);
            ensure(
              st.isFile() &&
                st.ino === info.inode &&
                st.size === info.size &&
                st.mtimeMs === info.mtime &&
                fs.readSync(fd, buf, 0, amount, info.offset) === amount,
              '下载期间文件已更改。',
              409
            );
            data = buf.toString('base64');
          } finally {
            fs.closeSync(fd);
          }
        }
        info.offset += amount;
        return { offset: info.offset, data };
      }
      ensure(op === 'finish' && info.offset === info.size, '文件尚未完全传输。');
      if (info.upload) {
        this.files.checkProtected(info.dest);
        ensure(fs.lstatSync(info.file).size === info.size, '文件长度不符。');
        const out = inside(root, info.dest, { newFile: true });
        fs.renameSync(info.file, out);
        info.file = null;
      }
      this.discard(info.ref);
      return { size: info.size };
    });
  }
}
