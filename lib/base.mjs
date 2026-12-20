import fs from 'node:fs';
import { join, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { request } from 'node:http';
export const ROOT = '/opt/mypanel',
  DATA = ROOT + '/data';
export const id = () => randomBytes(12).toString('hex');
export const digest = (value) => createHash('sha256').update(value).digest('hex');
export class Notice extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
export function ensure(test, message, status = 400) {
  if (!test) throw new Notice(message, status);
}
export const message = (e) =>
  e instanceof Notice
    ? e.message
    : {
        ENOENT: '找不到文件或依赖，请刷新列表并检查安装。',
        ENOSPC: '磁盘空间不足，请先释放空间。',
        EEXIST: '名称已存在，请更换名称。',
        EACCES: '当前服务无访问权限，请检查服务授权。',
        EPERM: '系统拒绝此操作。',
        ENOTEMPTY: '目录非空。',
        ECONNREFUSED: '服务没有响应，请检查运行状态。',
        ETIMEDOUT: '连接超时，请稍后重试。',
        EADDRINUSE: '端口已被占用。',
      }[e?.code] || '操作未完成，请检查依赖、参数和服务状态。';
export const text = (v, max = 120, name = '内容', optional = false) => {
  ensure(
    typeof v === 'string' && (optional || v.trim()) && v.length <= max && !v.includes('\0'),
    name + '不能为空，最多 ' + max + ' 个字符。'
  );
  return v;
};
export const one = (v, allowed, label = '选项') => {
  ensure(allowed.includes(v), label + '无效。');
  return v;
};
export function number(v, min = 1, max = 65535, name = '端口') {
  ensure(
    (typeof v === 'number' || typeof v === 'string') &&
      /^\d+$/.test(String(v)) &&
      Number.isSafeInteger(+v) &&
      +v >= min &&
      +v <= max,
    name + '应为 ' + min + ' 到 ' + max + ' 之间的整数。'
  );
  return +v;
}
export function match(v, pattern, description) {
  ensure(typeof v === 'string' && pattern.test(v), description);
  return v;
}
export const slug = (v) =>
  match(
    v,
    /^[a-z][a-z0-9_-]{0,39}$/,
    '名称需以小写字母开头，最多 40 位，只可包含小写字母、数字、横线和下划线。'
  );
export const key = (v) => match(v, /^[0-9a-f]{24}$/, '记录编号无效。');
export const record = (rows, v) => {
  const row = rows.find((x) => x.id === key(v));
  ensure(row, '记录已变更，请刷新。', 409);
  return row;
};
export function mkdir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
export function atomic(file, content, mode = 0o600) {
  const tmp = join(dirname(file), '.mp-' + id());
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // Windows can briefly deny replacement while another handle is closing. Retry the
    // same rename only. Never remove the committed file, and never retry Linux errors.
    for (let n = 0; ; n++) {
      try {
        fs.renameSync(tmp, file);
        break;
      } catch (e) {
        if (process.platform !== 'win32' || !['EPERM', 'EBUSY'].includes(e.code) || n >= 4) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8 * 2 ** n);
      }
    }
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
export function readJSON(file, initial) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return structuredClone(initial);
    throw new Notice('数据文件无法读取。为防止覆盖，请检查磁盘和备份。', 503);
  }
}
export class Store {
  constructor(directory) {
    this.dir = mkdir(directory);
    this.locks = new Map();
  }
  file(name) {
    return join(this.dir, slug(name) + '.json');
  }
  get(name, initial = []) {
    return readJSON(this.file(name), initial);
  }
  set(name, value) {
    atomic(this.file(name), JSON.stringify(value) + '\n');
    return value;
  }
  async lock(name, task) {
    const previous = this.locks.get(name) || Promise.resolve();
    const current = previous.catch(() => {}).then(task);
    this.locks.set(name, current);
    try {
      return await current;
    } finally {
      if (this.locks.get(name) === current) this.locks.delete(name);
    }
  }
}
export function lastBytes(file, limit = 65536) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const block = Buffer.alloc(Math.min(size, limit));
    fs.readSync(fd, block, 0, block.length, size - block.length);
    return block.toString('utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return '';
    throw e;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
export function logLine(file, row) {
  if ((fs.statSync(file, { throwIfNoEntry: false })?.size || 0) > 2 * 1024 * 1024)
    fs.renameSync(file, file + '.1');
  fs.appendFileSync(file, JSON.stringify(row) + '\n', { mode: 0o600 });
}
export function readLines(file, count = 300) {
  return lastBytes(file, 262144)
    .split('\n')
    .slice(-count - 1)
    .reverse()
    .flatMap((s) => {
      try {
        return [JSON.parse(s)];
      } catch {
        return [];
      }
    });
}
export function run(bin, args, options = {}) {
  const {
    timeout = 15000,
    cap = 1024 * 1024,
    input,
    env = {},
    cwd,
    allowed = [0],
    binary = false,
    failure,
  } = options;
  const title = bin.split('/').pop();
  return new Promise((resolve, reject) => {
    let size = 0,
      err = 0,
      stopped = false;
    const stdout = [],
      stderr = [];
    const child = spawn(bin, args, {
      windowsHide: true,
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      env: {
        PATH:
          process.platform === 'win32'
            ? process.env.PATH
            : '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
        LANG: 'C.UTF-8',
        LC_ALL: 'C.UTF-8',
        ...env,
      },
    });
    function stop(reason) {
      stopped = true;
      child.kill('SIGKILL');
      reject(reason);
    }
    const timer = setTimeout(
      () => stop(new Notice(title + ' 超时。请先刷新列表核对实际状态。', 504)),
      timeout
    );
    child.once('error', (e) => {
      clearTimeout(timer);
      reject(e.code === 'ENOENT' ? new Notice('未安装 ' + title + ' 或服务不可用。', 503) : e);
    });
    child.stdout.on('data', (d) => {
      if ((size += d.length) > cap) stop(new Notice('输出过大，已中止。请缩小范围。', 413));
      else stdout.push(d);
    });
    child.stderr.on('data', (d) => {
      if (options.includeStderr && (size += d.length) <= cap) stdout.push(d);
      if ((err += d.length) < 16384) stderr.push(d);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.once('close', (code) => {
      clearTimeout(timer);
      if (stopped) return;
      if (!allowed.includes(code))
        return reject(
          new Notice(
            failure?.(Buffer.concat(stderr).toString(), code) || title + ' 执行失败，请核对配置和运行状态。',
            422
          )
        );
      const data = Buffer.concat(stdout);
      resolve(binary ? data : data.toString('utf8').trimEnd());
    });
  });
}
export function localRequest(
  socket,
  path,
  body,
  {
    type = 'application/json',
    timeout = 15000,
    cap = 12 * 1024 * 1024,
    unavailable = '本机服务未启动。',
  } = {}
) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: socket,
        path,
        method: body === undefined ? 'GET' : 'POST',
        agent: false,
        signal: AbortSignal.timeout(timeout),
        headers:
          body === undefined ? {} : { 'content-type': type, 'content-length': Buffer.byteLength(body) },
      },
      (res) => {
        const parts = [];
        let total = 0;
        res.on('data', (b) => {
          if ((total += b.length) > cap) res.destroy(new Notice('响应超过限制。', 413));
          else parts.push(b);
        });
        res.on('error', reject);
        res.on('end', () => resolve({ code: res.statusCode, data: Buffer.concat(parts).toString('utf8') }));
      }
    );
    req.once('error', (e) =>
      reject(new Notice(e.name === 'AbortError' ? '等待服务超时，请先刷新状态。' : unavailable, 503))
    );
    req.end(body);
  });
}
export const sockets = { docker: '/run/mypanel-docker/control.sock', host: '/run/mypanel-host/control.sock', edge: '/run/mypanel-edge/control.sock' };
export async function rpc(kind, op, input = {}, timeout = 310000) {
  one(kind, ['docker', 'host', 'edge']);
  const res = await localRequest(sockets[kind], '/run', JSON.stringify({ op, input }), {
    timeout,
    unavailable:
      (kind === 'edge' ? 'OpenResty 与 Xray 联动' : kind === 'host' ? '主机管理' : 'Docker 管理') +
      '尚未启用。请在服务器终端执行 sudo bash /opt/mypanel/app/install enable-' +
      kind +
      '。',
  });
  let parsed;
  try {
    parsed = JSON.parse(res.data);
  } catch {
    throw new Notice('本机管理服务返回了无效结果。', 502);
  }
  ensure(res.code === 200, parsed.error || '管理服务执行失败。', res.code);
  return parsed.result;
}
