import parse from '../vendor/yaml.cjs';
import { match, ensure, text, number, one, slug, Notice } from './base.mjs';
export const imageName = (v) =>
  match(
    v,
    /^(?=.{1,230}$)(?:[a-z0-9]+(?:[._-][a-z0-9]+)*(?::\d{1,5})?\/)?(?:[a-z0-9]+(?:[._-][a-z0-9]+)*\/)*[a-z0-9]+(?:[._-][a-z0-9]+)*(?::[a-zA-Z0-9_][\w.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/,
    '镜像名称无效，例如 nginx:alpine。'
  );
export const dockerName = (v) =>
  match(v, /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,126}$/, 'Docker 资源名称或编号无效。');
export function checkPorts(v, publicAllowed = false) {
  const value = typeof v === 'string' ? v.split(/[\s,]+/).filter(Boolean) : v;
  ensure(Array.isArray(value) && value.length <= 16, '端口映射最多 16 组。');
  return value.map((item) => {
    ensure(typeof item === 'string', '端口映射请使用字符串。');
    const m = /^(?:(127\.0\.0\.1|0\.0\.0\.0):)?(\d+):(\d+)(\/(?:tcp|udp))?$/.exec(item);
    ensure(m, '请输入 主机端口:容器端口，可加 /udp。');
    ensure(m[1] !== '0.0.0.0' || publicAllowed, '公网端口需要显式允许。');
    const host = m[1] || (publicAllowed ? '0.0.0.0' : '127.0.0.1');
    const n = number(m[2], 1024, 65535);
    return host + ':' + n + ':' + number(m[3]) + (m[4] || '');
  });
}
function dict(v) {
  ensure(v && Object.getPrototypeOf(v) === Object.prototype, '请使用键值表。');
  return v;
}
function keys(v, allowed) {
  for (const k of Object.keys(dict(v)))
    ensure(allowed.includes(k), '为避免改变主机权限，当前未开放配置字段 ' + k.slice(0, 50) + '。');
}
export function environment(v = {}) {
  if (typeof v === 'string')
    v = v
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  if (Array.isArray(v)) {
    ensure(v.length <= 80, '环境变量过多。');
    v = Object.fromEntries(
      v.map((line) => {
        const a = text(line, 2048, '环境变量').indexOf('=');
        ensure(a > 0, '每行格式为 KEY=VALUE。');
        return [line.slice(0, a), line.slice(a + 1)];
      })
    );
  }
  const entries = Object.entries(dict(v));
  ensure(entries.length <= 80, '环境变量过多。');
  return Object.fromEntries(
    entries.map(([k, v]) => {
      match(k, /^[A-Za-z_][A-Za-z0-9_]{0,80}$/, '环境变量名称无效。');
      ensure(
        !/passw|passwd|pwd|secret|token|private|credential|api_?key|access_?key/i.test(k),
        '请勿在环境配置中保存密码或密钥。数据库请从数据库页面创建。'
      );
      ensure(
        ['string', 'number', 'boolean'].includes(typeof v) &&
          !/[\\$\r\n\0]/.test(String(v)) &&
          String(v).length <= 2048,
        '环境变量必须为单行常量。'
      );
      return [k, String(v)];
    })
  );
}
export const restart = (v) =>
  one(v || 'unless-stopped', ['unless-stopped', 'always', 'on-failure', 'no'], '重启策略');
export function composeSpec(content, publicAllowed = false) {
  text(content, 120000, '编排内容');
  ensure(!content.includes('$'), '请填写明确值，不允许从主机读取环境变量。');
  let raw;
  try {
    raw = parse(content, { maxAliasCount: 0, uniqueKeys: true, strict: true, version: '1.2' });
  } catch {
    throw new Notice('YAML 解析失败，请检查缩进、重复键或别名。');
  }
  keys(raw, ['version', 'services', 'volumes', 'networks']);
  const serviceNames = Object.keys(dict(raw.services));
  ensure(serviceNames.length && serviceNames.length <= 15, '每个编排需要 1 至 15 个服务。');
  const out = { services: {}, networks: {}, volumes: {} };
  for (const kind of ['networks', 'volumes']) {
    for (const [name, v] of Object.entries(dict(raw[kind] ?? {}))) {
      slug(name);
      ensure(!Object.hasOwn(Object.prototype, name), '请修改资源名称。');
      keys(v ?? {}, []);
      out[kind][name] = {};
    }
  }
  for (const [name, s] of Object.entries(raw.services)) {
    slug(name);
    ensure(!Object.hasOwn(Object.prototype, name), '请修改服务名称。');
    keys(s, [
      'image',
      'ports',
      'restart',
      'volumes',
      'environment',
      'networks',
      'depends_on',
      'mem_limit',
      'cpus',
      'read_only',
      'command',
      'expose',
    ]);
    const item = {
      image: imageName(s.image),
      restart: restart(s.restart),
      ports: checkPorts(s.ports ?? [], publicAllowed),
      environment: environment(s.environment),
      security_opt: ['no-new-privileges:true'],
      pids_limit: 384,
    };
    if (s.read_only === true) item.read_only = true;
    if (s.mem_limit) item.mem_limit = match(String(s.mem_limit), /^[1-9]\d{0,5}[mMgG]$/, '内存示例为 512m。');
    if (s.cpus !== undefined) {
      ensure(+s.cpus >= 0.05 && +s.cpus <= 64, 'CPU 配额无效。');
      item.cpus = +s.cpus;
    }
    if (s.command) {
      ensure(Array.isArray(s.command) && s.command.length < 80, '容器命令请使用参数数组。');
      item.command = s.command.map((a) => text(a, 1000, '启动参数'));
    }
    if (s.volumes) {
      ensure(Array.isArray(s.volumes) && s.volumes.length <= 20, '挂载配置无效。');
      item.volumes = s.volumes.map((v) => {
        const m = typeof v === 'string' && /^([a-z][\w-]{0,39}):(\/[a-zA-Z0-9_\-./]+)(?::(ro|rw))?$/.exec(v);
        ensure(
          m && !m[2].includes('..') && Object.hasOwn(out.volumes, m[1]),
          '编排只允许声明的命名卷，例如 data:/var/lib/data。'
        );
        return v;
      });
    }
    if (s.expose) {
      ensure(Array.isArray(s.expose), 'expose 需要数组。');
      item.expose = s.expose.map((n) => String(number(n)));
    }
    for (const field of ['depends_on', 'networks'])
      if (s[field]) {
        ensure(
          Array.isArray(s[field]) &&
            s[field].every((v) =>
              field === 'depends_on'
                ? v !== name && serviceNames.includes(v)
                : Object.hasOwn(out.networks, slug(v))
            ),
          '依赖服务或网络不存在。'
        );
        item[field] = s[field];
      }
    out.services[name] = item;
  }
  return out;
}
