import fs from 'node:fs';
import { posix, join } from 'node:path';
import { promisify } from 'node:util';
import { connection, fingerprint } from './terminal.mjs';
import { equal } from '../security.mjs';
import { ensure, id, slug, record, Notice, digest, one, atomic, mkdir } from './base.mjs';
import { inside, parts, leaf, walkStatus } from './files.mjs';
import { saveBundle } from './bundles.mjs';
const MAX_FILE = 4194304,
  MAX_TOTAL = 33554432,
  MAX_ITEMS = 3000;
function checkSize(size, total) {
  ensure(Number.isSafeInteger(size) && size >= 0 && size <= MAX_FILE, '单文件不能超过 4 MiB。');
  ensure(total + size <= MAX_TOTAL, '文件总量上限为 32 MiB。');
}
function relative(name) {
  const partsOfName = parts(name);
  ensure(partsOfName.length && partsOfName.join('/') === name, '目录中的文件名不受支持。');
  return partsOfName;
}
export function gather(folder) {
  const files = [];
  for (const [path, sha] of Object.entries(walkStatus(folder))) {
    const name = path.slice(1);
    relative(name);
    const data = fs.readFileSync(inside(folder, name));
    ensure(digest(data) === sha, '文件已变更，请重试。');
    files.push({ name, data });
  }
  ensure(files.length, '所选目录没有文件。');
  return files;
}
export function writeTree(folder, files) {
  ensure(!fs.lstatSync(folder, { throwIfNoEntry: false }), '目标目录已存在。');
  ensure(files.length > 0 && files.length <= MAX_ITEMS, '文件数量应为 1 到 3000 个。');
  let total = 0;
  const stage = join(folder, '..', '.mp-' + id());
  fs.mkdirSync(stage, { mode: 0o700 });
  try {
    for (const { name, data } of files) {
      const components = relative(name);
      checkSize(data.length, total);
      total += data.length;
      mkdir(join(stage, ...components.slice(0, -1)));
      const target = inside(stage, name, { newFile: true });
      fs.writeFileSync(target, data, { flag: 'wx', mode: 0o600 });
    }
    ensure(!fs.lstatSync(folder, { throwIfNoEntry: false }), '目标目录已存在。');
    fs.renameSync(stage, folder);
    return { count: files.length, size: total };
  } catch (e) {
    fs.rmSync(stage, { recursive: true, force: true });
    throw e;
  }
}
async function openSftp(host, auth, session, work) {
  const { default: Client } = await import('../vendor/ssh.cjs');
  const { pin, settings } = connection({
    ...host,
    password: auth.password,
    privateKey: auth.privateKey,
    passphrase: auth.passphrase,
  });
  const client = new Client();
  let mismatch = false,
    abort;
  const ended = new Promise((_, reject) => {
    abort = reject;
  });
  const stop = () => {
    abort(
      new Notice(
        mismatch ? 'SSH 主机指纹不匹配，已取消传输。' : 'SFTP 连接中断，请核对授权、主机指纹和服务状态。',
        422
      )
    );
  };
  const interval = setInterval(() => {
    if (!session.alive()) stop();
  }, 1000);
  const timer = setTimeout(() => abort(new Notice('传输超时，请检查远端临时目录。', 504)), 180000);
  try {
    client.on('error', stop);
    client.on('close', stop);
    const ready = new Promise((resolve, reject) => {
      client.once('ready', () => client.sftp((err, sftp) => (err ? stop() : resolve(sftp))));
      client.connect({
        ...settings,
        hostVerifier: (key) => {
          mismatch = !equal(pin, fingerprint(key));
          return !mismatch;
        },
        readyTimeout: 15000,
        keepaliveInterval: 12000,
        keepaliveCountMax: 2,
      });
    });
    const sftp = await Promise.race([ready, ended]);
    sftp.on('error', stop);
    const send = async (method, ...argv) => {
      ensure(session.alive(), '会话已结束。', 401);
      return Promise.race([promisify(sftp[method].bind(sftp))(...argv), ended]);
    };
    return await work(send, sftp);
  } catch (e) {
    if (e instanceof Notice) throw e;
    throw new Notice('SFTP 操作未完成。请核对登录状态、目录、权限和可用空间。', 422);
  } finally {
    clearTimeout(timer);
    clearInterval(interval);
    client.end();
    setTimeout(() => client.destroy(), 700).unref();
  }
}
function publicFile(name) {
  const tree = relative(name);
  ensure(
    !tree.some((s) => (s.startsWith('.') && s !== '.well-known') || /\.(?:pem|key|p12|pfx|kdbx)$/i.test(s)),
    '传输仅支持公开站点资源，请先移除隐藏文件及密钥文件。'
  );
  return tree;
}
async function receiveData(send, path, expected) {
  const handle = await send('open', path, 'r');
  try {
    const s = await send('fstat', handle);
    ensure(s.isFile() && s.size === expected, '远端文件大小已变化。');
    const data = Buffer.alloc(expected);
    let offset = 0;
    while (offset < expected) {
      const taken = await send('read', handle, data, offset, Math.min(expected - offset, 32768), offset);
      ensure(taken > 0, '接收长度不符。');
      offset += taken;
    }
    return data;
  } finally {
    await send('close', handle);
  }
}
async function receive(send, sftp, base) {
  const files = [];
  let total = 0,
    count = 0;
  async function read(dir) {
    const path = posix.join(base, dir);
    ensure((await send('lstat', path)).isDirectory(), '只支持主目录内的普通目录。');
    const items = await send('readdir', path);
    for (const item of items) {
      ensure(++count <= MAX_ITEMS, '目录和文件数量不能超过 3000 项。');
      const name = dir ? dir + '/' + leaf(item.filename) : leaf(item.filename);
      publicFile(name);
      const file = posix.join(base, name),
        stat = await send('lstat', file);
      if (stat.isDirectory()) {
        await read(name);
        continue;
      }
      ensure(stat.isFile(), '只支持普通文件及目录。');
      checkSize(stat.size, total);
      const data = await receiveData(send, file, stat.size);
      total += data.length;
      files.push({ name, data });
    }
  }
  await read('');
  return files;
}
async function transmit(send, sftp, files, base, remote) {
  const staging = posix.join(base, 'mypanel-staging-' + id());
  const dest = posix.join(base, remote);
  const exists = async (p) => {
    try {
      await send('lstat', p);
      return true;
    } catch (e) {
      if (e.code === 2) return false;
      throw e;
    }
  };
  ensure(!(await exists(dest)), '远端目标已存在，请使用新目录。');
  const seen = new Set();
  let total = 0;
  await send('mkdir', staging, { mode: 0o700 });
  try {
    for (const { name, data } of files) {
      const components = publicFile(name);
      let folder = staging;
      for (const dir of components.slice(0, -1)) {
        folder = posix.join(folder, dir);
        if (!seen.has(folder)) {
          await send('mkdir', folder, { mode: 0o700 });
          seen.add(folder);
        }
      }
      const path = posix.join(staging, name);
      await send('writeFile', path, data, { flag: 'wx', mode: 0o600 });
      const check = await receiveData(send, path, data.length);
      ensure(digest(check) === digest(data), '远端文件核对失败。');
      total += data.length;
    }
    ensure(!(await exists(dest)), '远端同名目录已存在，请重新选择目标。');
    await send('rename', staging, dest);
    return { count: files.length, size: total };
  } catch (e) {
    throw new Notice(
      '上传未完成。目标未覆盖，请在远端主目录核对暂存目录 ' + posix.basename(staging) + '。',
      422
    );
  }
}
export async function transfer(manager, op, p, session) {
  const store = manager.store,
    root = manager.files.root;
  if (op === 'list') return store.get('transfers');
  one(op, ['push', 'pull']);
  const node = record(store.get('hosts'), p.hostId),
    remote = slug(p.remote);
  const upload = op === 'push';
  const site = upload ? record(manager.web.list(), p.site) : null;
  const local = upload ? 'sites/' + site.name : 'uploads/' + slug(p.name);
  if (upload) ensure(site.type === 'static', '仅支持推送静态网站。');
  const rows = store.get('transfers'),
    task = { id: id(), at: Date.now(), node: node.name, op, local, remote, ok: false };
  ensure(!manager.transferring, '已有一项传输正在执行，请稍后再试。', 409);
  manager.transferring = true;
  try {
    let input;
    if (upload) {
      input = await store.lock('web', () => gather(inside(root, local, { folder: true })));
      input.forEach((file) => publicFile(file.name));
    } else inside(root, local, { newFile: true });
    const result = await openSftp(node, p, session, async (send, sftp) => {
      const base = await send('realpath', '.');
      ensure(base && base !== '/' && base.startsWith('/'), '请使用具有独立主目录的 SSH 用户。');
      if (upload) return transmit(send, sftp, input, base, remote);
      const files = await receive(send, sftp, posix.join(base, remote));
      ensure(session.alive(), '会话已结束。');
      return store.lock('web', () => writeTree(inside(root, local, { newFile: true }), files));
    });
    Object.assign(task, result, { ok: true });
    return task;
  } finally {
    manager.transferring = false;
    task.elapsed = Date.now() - task.at;
    store.set('transfers', [task, ...rows].slice(0, 200));
  }
}

export async function unpackZip(buffer) {
  const { default: zip } = await import('../vendor/zip.cjs');
  let archive;
  try {
    archive = await zip.reader.fromBufferPromise(buffer, { strictFileNames: true, validateEntrySizes: true });
    ensure(archive.entryCount <= MAX_ITEMS, '压缩包最多包含 3000 项。');
    const files = [],
      names = new Set();
    let total = 0;
    for await (const entry of archive.eachEntry()) {
      const type = (entry.externalFileAttributes >>> 16) & 0xf000;
      ensure(
        [0, 0x4000, 0x8000].includes(type) && !entry.isEncrypted(),
        '不能解压特殊文件、链接或加密文件。'
      );
      if (entry.fileName.endsWith('/')) {
        relative(entry.fileName.slice(0, -1));
        continue;
      }
      const name = entry.fileName;
      relative(name);
      checkSize(entry.uncompressedSize, total);
      ensure(!names.has(name), '压缩包中有重复文件。');
      names.add(name);
      const stream = await archive.openReadStreamPromise(entry);
      let n = 0;
      const chunks = [];
      for await (const chunk of stream) {
        n += chunk.length;
        ensure(n <= entry.uncompressedSize, '解压长度不匹配。');
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks);
      ensure(
        data.length === entry.uncompressedSize && zip.crc(data) === entry.crc32,
        '文件校验失败，请重新上传。'
      );
      total += data.length;
      files.push({ name, data });
    }
    return files;
  } catch (e) {
    if (e instanceof Notice) throw e;
    throw new Notice('无法读取 ZIP，请核对文件格式、大小和目录名称。');
  } finally {
    if (archive?.isOpen) archive.close();
  }
}
export async function makeZip(files) {
  const { default: zip } = await import('../vendor/zip.cjs');
  const out = new zip.writer.ZipFile(),
    chunks = [];
  const finish = new Promise((resolve, reject) => {
    out.on('error', reject);
    out.outputStream.on('error', reject);
    out.outputStream.on('data', (chunk) => chunks.push(chunk));
    out.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
  });
  for (const item of files) out.addBuffer(item.data, item.name, { mode: 0o100600 });
  out.end();
  return finish;
}
export async function archiveAction(manager, op, p) {
  const root = manager.files.root;
  return manager.store.lock('web', async () => {
    if (op === 'extract') {
      const archive = inside(root, p.path);
      const st = fs.lstatSync(archive);
      ensure(
        st.isFile() && st.size <= MAX_TOTAL && archive.toLowerCase().endsWith('.zip'),
        '仅支持不大于 32 MiB 的 ZIP。'
      );
      const files = await unpackZip(fs.readFileSync(archive));
      const dest = 'uploads/' + slug(p.name);
      return { ...writeTree(inside(root, dest, { newFile: true }), files), dest };
    }
    if (op === 'pack') {
      const path = parts(p.path).join('/');
      ensure(path, '请选择子目录。');
      const tree = gather(inside(root, path, { folder: true }));
      const dest = 'uploads/' + slug(p.name) + '.zip';
      const data = await makeZip(tree);
      checkArchive(data);
      saveBundle(inside(root, dest, { newFile: true }), data);
      return { dest, count: tree.length, size: data.length };
    }
    if (op === 'publish') {
      const site = record(manager.web.list(), p.site);
      ensure(site.type === 'static' && !site.locked, '只能发布到未锁定的静态站点。');
      const source = parts(p.path);
      ensure(source.length >= 2 && source[0] === 'uploads', '请选择 uploads 内的来源目录。');
      const files = gather(inside(root, source.join('/'), { folder: true }));
      for (const f of files) publicFile(f.name);
      ensure(
        files.some((x) => x.name === 'index.html'),
        '当前目录未包含 index.html。请选择包含网站首页的目录。'
      );
      const folder = inside(root, 'sites/' + site.name, { folder: true });
      const prior = 'uploads/previous-' + id().slice(0, 12);
      const previous = inside(root, prior, { newFile: true });
      const stage = join(root, '.mp-' + id());
      const result = writeTree(stage, files);
      try {
        fs.renameSync(folder, previous);
        try {
          fs.renameSync(stage, folder);
        } catch (e) {
          fs.renameSync(previous, folder);
          throw e;
        }
      } finally {
        if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
      }
      return { ...result, prior };
    }
    throw new Notice('未知归档操作。');
  });
}
function checkArchive(data) {
  ensure(data.length <= MAX_TOTAL, '压缩结果超过 32 MiB，请分开打包。');
}
