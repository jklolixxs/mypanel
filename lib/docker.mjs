import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { request } from 'node:http';
import { isIPv4 } from 'node:net';
import { unpackZip, writeTree } from './resources.mjs';
import { PrivateTransfers } from './bundles.mjs';
import fs from 'node:fs';
import {
  mkdir,
  Store,
  run,
  one,
  ensure,
  Notice,
  match,
  text,
  number,
  id,
  atomic,
  record,
  slug,
  message,
  digest,
} from './base.mjs';
import { dockerName, imageName, checkPorts, environment, restart, composeSpec } from './compose.mjs';
import { Databases } from './databases.mjs';
import { installWordPress, retryWordPress } from './cms.mjs';

export const catalog = [
  {
    key: 'nginx',
    title: 'Nginx',
    category: 'Web 服务',
    image: 'nginx:alpine',
    port: 80,
    about: '静态资源与 HTTP 服务',
  },
  {
    key: 'httpd',
    title: 'Apache HTTP Server',
    category: 'Web 服务',
    image: 'httpd:2.4-alpine',
    port: 80,
    about: 'Apache Web 服务',
  },
  {
    key: 'caddy',
    title: 'Caddy',
    category: 'Web 服务',
    image: 'caddy:2-alpine',
    port: 80,
    about: '轻量 HTTP 服务器',
  },
  {
    key: 'wordpress',
    title: 'WordPress',
    category: '建站',
    image: 'wordpress:php8.3-apache',
    port: 80,
    volume: '/var/www/html',
    about: '内容管理与博客 · 连接 MySQL',
  },
  {
    key: 'nextcloud',
    title: 'Nextcloud',
    category: '协作',
    image: 'nextcloud:stable-apache',
    port: 80,
    volume: '/var/www/html',
    about: '私人云盘与团队文件协作',
  },
  {
    key: 'adminer',
    title: 'Adminer',
    category: '管理工具',
    image: 'adminer:5',
    port: 8080,
    about: '数据库网页管理',
  },
  {
    key: 'gitea',
    title: 'Gitea',
    category: '开发',
    image: 'gitea/gitea:1',
    port: 3000,
    volume: '/data',
    about: 'Git 代码托管',
  },
  {
    key: 'uptime',
    title: 'Uptime Kuma',
    category: '监控',
    image: 'louislam/uptime-kuma:1',
    port: 3001,
    volume: '/app/data',
    about: '站点可用性监控',
  },
  {
    key: 'grafana',
    title: 'Grafana',
    category: '监控',
    image: 'grafana/grafana:latest',
    port: 3000,
    volume: '/var/lib/grafana',
    about: '指标与日志可视化',
  },
  {
    key: 'prometheus',
    title: 'Prometheus',
    category: '监控',
    image: 'prom/prometheus:latest',
    port: 9090,
    volume: '/prometheus',
    about: '时间序列数据采集',
  },
  {
    key: 'vaultwarden',
    title: 'Vaultwarden',
    category: '管理工具',
    image: 'vaultwarden/server:latest',
    port: 80,
    volume: '/data',
    about: '自托管密码管理服务',
  },
  { key: 'mysql', title: 'MySQL', category: '数据库', image: 'mysql:8.4', port: 3306, about: '关系型数据库' },
  {
    key: 'postgres',
    title: 'PostgreSQL',
    category: '数据库',
    image: 'postgres:16-alpine',
    port: 5432,
    about: '对象关系型数据库',
  },
  {
    key: 'redis',
    title: 'Redis',
    category: '数据库',
    image: 'redis:7-alpine',
    port: 6379,
    about: '内存键值存储',
  },
  { key: 'mongo', title: 'MongoDB', category: '数据库', image: 'mongo:7', port: 27017, about: '文档数据库' },
  {
    key: 'python',
    title: 'Python',
    category: '运行环境',
    image: 'python:3.13-alpine',
    port: 8000,
    about: 'Python 3.13 项目',
    command: ['python', 'main.py'],
    sample:
      'from http.server import HTTPServer, SimpleHTTPRequestHandler\nHTTPServer(("0.0.0.0",8000), SimpleHTTPRequestHandler).serve_forever()\n',
    filename: 'main.py',
  },
  {
    key: 'node',
    title: 'Node.js',
    category: '运行环境',
    image: 'node:24-alpine',
    port: 3000,
    about: 'Node.js 24 项目',
    command: ['node', 'server.js'],
    sample:
      "require('node:http').createServer((req,res)=>res.end('Node.js ready')).listen(3000,'0.0.0.0');\n",
    filename: 'server.js',
  },
  {
    key: 'php',
    title: 'PHP',
    category: '运行环境',
    image: 'php:8.4-apache',
    port: 80,
    about: 'PHP 8.4 + Apache',
    sample: "<?php echo 'PHP ready';\n",
    filename: 'index.php',
  },
];
export const appList = catalog.map(({ command, sample, filename, volume, ...a }) => ({
  ...a,
  volume: !!volume,
}));
const jsonLines = (s) =>
  s
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const commandId = (v) => match(v, /^[0-9a-f]{64}$/, '请选择有效容器编号。');
const projectName = (v) =>
  match(v, /^[a-z][a-z0-9_-]{0,35}$/, '项目名仅支持小写字母、数字、下划线或横线，最长 36 位。');
const format = '{{json .}}';
function describeError(stderr) {
  const cases = [
    [/already in use|port is already allocated|address already/i, '端口或名称已被占用。'],
    [/no such|not found/i, '资源不存在，请刷新列表或检查镜像名。'],
    [/permission denied|access denied|unauthorized/i, '权限不足，请检查 Docker 授权和仓库登录信息。'],
    [
      /Cannot connect|daemon is running|connect: connection refused/i,
      '无法连接 Docker Engine，请检查守护进程。',
    ],
    [/is not running|is stopped/i, '目标服务尚未运行。'],
    [/conflict|in use|active endpoints|being used|must be stopped/i, '资源正在使用，请先停止或解除关联。'],
    [/timeout|deadline exceeded|network is unreachable/i, '连接超时，请检查仓库网络。'],
    [/no space left/i, '磁盘可用空间不足。'],
    [/rate limit|toomanyrequests/i, '镜像仓库限流，请稍后再试。'],
    [/not a docker command|unknown command.*compose|compose.*not found/i, '需要安装 Docker Compose 插件。'],
  ];
  return cases.find(([re]) => re.test(stderr))?.[1] || 'Docker 执行失败，请检查资源、镜像版本和运行状态。';
}
function networkOptions(p) {
  const subnet = (p.subnet || '').trim(),
    gateway = (p.gateway || '').trim();
  if (!subnet && !gateway) return [];
  const [base, prefix, ...rest] = subnet.split('/');
  ensure(!rest.length && isIPv4(base), '请提供私有 IPv4 网段，例如 172.28.0.0/24。');
  const bits = number(prefix, 8, 30, '前缀');
  const ip = (v) => v.split('.').reduce((n, b) => n * 256 + Number(b), 0);
  const count = 2 ** (32 - bits),
    first = ip(base);
  const blocks = [
    ['10.0.0.0', 8],
    ['172.16.0.0', 12],
    ['192.168.0.0', 16],
  ];
  ensure(
    first % count === 0 && blocks.some(([b, n]) => first >= ip(b) && first + count <= ip(b) + 2 ** (32 - n)),
    '请使用首地址对齐的私有 IPv4 网段。'
  );
  if (gateway)
    ensure(
      isIPv4(gateway) && ip(gateway) > first && ip(gateway) < first + count - 1,
      '网关必须是所选子网中的可用 IPv4 地址。'
    );
  return ['--subnet', subnet, ...(gateway ? ['--gateway', gateway] : [])];
}
export class Docker {
  constructor(dir) {
    this.root = mkdir(dir);
    this.store = new Store(join(dir, 'state'));
    this.projects = mkdir(join(dir, 'projects'));
    this.config = mkdir(join(dir, 'client'));
    this.bundles = new PrivateTransfers(this.root);
    this.db = new Databases(this);
  }
  cmd(args, options = {}) {
    return run('/usr/bin/docker', ['--host', 'unix:///var/run/docker.sock', ...args], {
      cwd: this.root,
      env: { HOME: this.root, DOCKER_CONFIG: this.config, DOCKER_CLI_HINTS: 'false' },
      failure: describeError,
      ...options,
    });
  }
  list(args) {
    return this.cmd([...args, '--format', format], { cap: 4194304 }).then(jsonLines);
  }
  async containers() {
    // Fetch only the public fields we display, using a single engine snapshot.
    const fields = ['ID', 'Names', 'Image', 'State', 'Status', 'Ports', 'Networks', 'CreatedAt'];
    const labels = { app: 'io.mypanel.app', role: 'io.mypanel.role', project: 'com.docker.compose.project' };
    const query = [
      ...fields.map((k) => '"' + k + '":{{json .' + k + '}}'),
      ...Object.entries(labels).map(([k, v]) => '"' + k + '":{{json (.Label "' + v + '")}}'),
    ];
    const data = jsonLines(
      await this.cmd(['ps', '-a', '--no-trunc', '--format', '{' + query.join(',') + '}'], { cap: 4194304 })
    );
    const apps = this.store.get('applications');
    return data.map((c) => ({
      id: c.ID,
      application: apps.find((x) => x.container === c.ID),
      name: c.Names,
      image: c.Image,
      state: c.State,
      status: c.Status,
      ports: c.Ports,
      networks: c.Networks,
      created: c.CreatedAt,
      app: c.app,
      role: c.role,
      project: c.project,
    }));
  }
  async overview() {
    const [version, cs, images, volumes, networks, disk, mirrors, compose] = await Promise.all([
      this.cmd(['version', '--format', '{{.Server.Version}}']),
      this.containers(),
      this.list(['image', 'ls']),
      this.list(['volume', 'ls']),
      this.list(['network', 'ls']),
      this.list(['system', 'df']).catch(() => []),
      this.cmd(['info', '--format', '{{json .RegistryConfig.Mirrors}}'])
        .then(JSON.parse)
        .catch(() => []),
      this.cmd(['compose', 'version', '--short']).catch(() => null),
    ]);
    const running = cs.filter((c) => c.state === 'running').length;
    return {
      version,
      containers: cs.length,
      running,
      stopped: cs.filter((c) => /^(exited|created|dead)$/.test(c.state)).length,
      images: images.length,
      volumes: volumes.length,
      networks: networks.length,
      compose,
      projects: new Set([
        ...cs.map((x) => x.project).filter(Boolean),
        ...this.store.get('projects').map((x) => 'mp-' + x.name),
      ]).size,
      registries: this.store.get('registries').length,
      disk,
      socket: 'unix:///var/run/docker.sock',
      mirrors: mirrors || [],
    };
  }
  async resource(p) {
    const type = one(p.type, ['image', 'network', 'volume']);
    const name = type === 'image' ? imageName(p.name) : dockerName(p.name);
    const id = (value) =>
      String(value || '')
        .replace(/^sha256:/, '')
        .slice(0, 12);
    if (type === 'image') {
      // Limit the projection at the Docker CLI so environment variables and build
      // commands never reach the panel process.
      const fmt =
        '{"id":{{json .Id}},"tags":{{json .RepoTags}},"digests":{{json .RepoDigests}},"arch":{{json .Architecture}},"os":{{json .Os}},"created":{{json .Created}},"size":{{.Size}},"ports":{{json .Config.ExposedPorts}},"layers":{{json .RootFS.Layers}}}';
      const image = JSON.parse(await this.cmd(['image', 'inspect', '--format', fmt, name]));
      const linked = await this.list(['ps', '-a', '--filter', 'ancestor=' + name]);
      return {
        ...image,
        layers: image.layers?.length || 0,
        ports: Object.keys(image.ports || {}),
        containers: linked.map((c) => ({ name: c.Names, state: c.State, id: id(c.ID) })),
      };
    }
    if (type === 'volume') {
      const fmt =
        '{"name":{{json .Name}},"created":{{json .CreatedAt}},"driver":{{json .Driver}},"scope":{{json .Scope}}}';
      const volume = JSON.parse(await this.cmd(['volume', 'inspect', '--format', fmt, name]));
      const linked = await this.list(['ps', '-a', '--filter', 'volume=' + name]);
      return { ...volume, containers: linked.map((c) => ({ name: c.Names, state: c.State, id: id(c.ID) })) };
    }
    const fmt =
      '{"id":{{json .Id}},"name":{{json .Name}},"driver":{{json .Driver}},"created":{{json .Created}},"internal":{{json .Internal}},"addresses":{{json .IPAM.Config}},"containers":{{json .Containers}}}';
    const network = JSON.parse(await this.cmd(['network', 'inspect', '--format', fmt, name]));
    return {
      ...network,
      addresses: (network.addresses || []).map((x) => ({ subnet: x.Subnet, gateway: x.Gateway })),
      containers: Object.entries(network.containers || {}).map(([key, row]) => ({
        id: id(key),
        name: row.Name,
        v4: row.IPv4Address,
        v6: row.IPv6Address,
      })),
    };
  }
  async activity(p) {
    const container = commandId(p.id);
    const action = one(p.action, [
      'start',
      'stop',
      'restart',
      'pause',
      'unpause',
      'remove',
      'logs',
      'stats',
      'detail',
      'rename',
      'update',
    ]);
    if (action === 'logs') {
      const args = [
        'logs',
        '--timestamps',
        '--tail',
        String(number(p.lines ?? 150, 1, 500, '日志行数')),
        container,
      ];
      return this.cmd(args, { cap: 524288, includeStderr: true });
    }
    if (action === 'stats') return (await this.list(['stats', '--no-stream', container]))[0] || {};
    if (action === 'detail') {
      const raw = await this.cmd([
        'inspect',
        '--type',
        'container',
        '--format',
        '{"created":{{json .Created}},"image":{{json .Config.Image}},"name":{{json .Name}},"state":{{json .State.Status}},"restart":{{json .HostConfig.RestartPolicy.Name}},"memory":{{.HostConfig.Memory}},"cpu":{{.HostConfig.NanoCpus}},"ports":{{json .NetworkSettings.Ports}},"network":{{json .HostConfig.NetworkMode}},"restarts":{{.RestartCount}}}',
        container,
      ]);
      return JSON.parse(raw);
    }
    if (action === 'remove') {
      ensure(
        !this.store.get('databases').some((x) => x.container === container),
        '请从数据库页面移除此实例，以保留备份信息。'
      );
      const apps = this.store.get('applications'),
        app = apps.find((x) => x.container === container);
      await this.cmd(['rm', container]);
      if (app) {
        this.store.set(
          'applications',
          apps.filter((x) => x !== app)
        );
        const db = this.db.databases().find((x) => x.id === app.mysql);
        if (db) await this.cmd(['network', 'disconnect', app.network, db.container]).catch(() => {});
        await this.cmd(['network', 'rm', app.network]).catch(() => {});
      }
      return {};
    }
    if (action === 'rename') {
      ensure(!this.store.get('databases').some((x) => x.container === container), '数据库容器不允许改名。');
      await this.cmd(['rename', container, dockerName(p.name)]);
      return {};
    }
    if (action === 'update') {
      const args = ['update'];
      if (p.restart) args.push('--restart', restart(p.restart));
      if (p.memory !== undefined && p.memory !== '') {
        const size = number(p.memory, 32, 1048576, '内存');
        args.push('--memory', size + 'm', '--memory-swap', size * 2 + 'm');
      }
      if (p.cpus !== undefined && p.cpus !== '') {
        const quota = Number(p.cpus);
        ensure(quota >= 0.05 && quota <= 64, 'CPU 配额范围为 0.05 至 64。');
        args.push('--cpus', String(quota));
      }
      ensure(args.length > 1, '请选择要更新的配置。');
      await this.cmd([...args, container]);
      return {};
    }
    await this.cmd([action, container], { timeout: 60000 });
    return {};
  }
  async pull(image, registry, username, secret) {
    const ref = imageName(image);
    if (!registry) {
      await this.cmd(['pull', ref], { timeout: 265000, cap: 4194304 });
      return {};
    }
    const repo = record(this.store.get('registries'), registry);
    ensure(ref.startsWith(repo.host + '/'), '请使用已选仓库的完整镜像路径。');
    const dir = mkdir(join(this.root, 'auth-' + id()));
    const options = { env: { DOCKER_CONFIG: dir, HOME: dir }, timeout: 265000, cap: 4194304 };
    try {
      await this.cmd(
        [
          'login',
          repo.host,
          '--username',
          match(username, /^[\w@.+-]{1,120}$/, '用户名无效。'),
          '--password-stdin',
        ],
        { ...options, input: text(secret, 4096, '访问令牌') + '\n' }
      );
      await this.cmd(['pull', ref], options);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return {};
  }
  async imageReady(image) {
    const available = await this.cmd(['image', 'ls', '-q', '--filter', 'reference=' + imageName(image)]);
    if (!available) await this.pull(image);
  }
  async create(p, app) {
    const name = slug(p.name),
      image = imageName(app?.image || p.image);
    const role = app ? (app.category === '运行环境' ? 'runtime' : 'app') : 'container';
    const tag = id();
    const args = [
      'run',
      '-d',
      '--name',
      name,
      '--label',
      'io.mypanel.role=' + role,
      '--label',
      'io.mypanel.created=' + tag,
      '--restart',
      restart(p.restart || this.store.get('preferences', {}).defaultRestart),
      '--security-opt=no-new-privileges',
      '--pids-limit',
      '384',
      '--log-opt',
      'max-size=10m',
      '--log-opt',
      'max-file=3',
    ];
    if (app) args.push('--label', 'io.mypanel.app=' + app.key);
    const publicAllowed = !app && p.public === true;
    for (const port of checkPorts(
      app ? number(p.port, 1024, 65535) + ':' + app.port : p.ports || '',
      publicAllowed
    ))
      args.push('--publish', port);
    if (p.memory) args.push('--memory', number(p.memory, 32, 1048576, '内存') + 'm');
    if (p.cpus) {
      ensure(Number(p.cpus) >= 0.05 && Number(p.cpus) <= 64, 'CPU 配额范围为 0.05 至 64。');
      args.push('--cpus', String(Number(p.cpus)));
    }
    if (p.network) {
      const net = dockerName(p.network);
      ensure(
        net !== 'host' &&
          (await this.list(['network', 'ls'])).some(
            (v) => v.Name === net && ['bridge', 'null'].includes(v.Driver)
          ),
        '仅支持普通网桥网络或 none。'
      );
      args.push('--network', net);
    }
    const env = environment(app ? {} : p.env || '');
    const envPath = join(this.root, 'env-' + id());
    if (Object.keys(env).length) args.push('--env-file', envPath);
    if (app?.volume) {
      const target = 'mp-' + name + '-data';
      ensure(
        !(await this.list(['volume', 'ls'])).some((v) => v.Name === target),
        '此名称对应的数据卷已存在。请使用其他名称，避免覆盖旧数据。'
      );
      args.push('--mount', 'type=volume,src=' + target + ',dst=' + app.volume);
    }
    if (!app && p.volume) {
      const volume = dockerName(p.volume),
        target = match(p.target, /^\/[A-Za-z0-9_./-]{1,200}$/, '卷目标须为容器中的绝对路径。');
      ensure(
        !target.includes('..') && volume.startsWith('mp-') && !volume.startsWith('mp-db-'),
        '仅允许使用面板创建的非数据库命名卷。'
      );
      const label = await this.cmd([
        'volume',
        'inspect',
        '--format',
        '{{index .Labels "io.mypanel.role"}}',
        volume,
      ]);
      ensure(label === 'volume', '请选择由面板创建的普通卷。');
      args.push('--mount', 'type=volume,src=' + volume + ',dst=' + target);
    }
    if (role === 'runtime') {
      const dir = mkdir(join(this.root, 'runtime', name));
      const entry = join(dir, app.filename);
      if (!fs.existsSync(entry)) atomic(entry, app.sample, 0o644);
      fs.chmodSync(dir, 0o755);
      fs.chmodSync(entry, 0o644);
      const dest = app.key === 'php' ? '/var/www/html' : '/app';
      args.push('--mount', 'type=bind,src=' + dir + ',dst=' + dest + ',readonly', '--workdir', dest);
    }
    await this.imageReady(image);
    try {
      if (Object.keys(env).length)
        atomic(
          envPath,
          Object.entries(env)
            .map(([k, v]) => k + '=' + v)
            .join('\n') + '\n'
        );
      const out = await this.cmd([...args, image, ...(app?.command || [])], { timeout: 50000 });
      return { id: out.split('\n').pop(), name };
    } catch (e) {
      // docker run can leave a created but unusable container when the host port is busy.
      const own = await this.cmd([
        'ps',
        '-aq',
        '--no-trunc',
        '--filter',
        'status=created',
        '--filter',
        'label=io.mypanel.created=' + tag,
      ]).catch(() => '');
      if (/^[0-9a-f]{64}$/.test(own)) await this.cmd(['rm', own]).catch(() => {});
      throw e;
    } finally {
      fs.rmSync(envPath, { force: true });
    }
  }
  async runtime(p) {
    const action = one(p.action, ['read', 'save', 'publish', 'rollback']);
    const row = (await this.containers()).find((c) => c.id === commandId(p.id) && c.role === 'runtime');
    const app = catalog.find((x) => x.key === row?.app && x.filename);
    ensure(app, '运行环境不可用。');
    const path = join(this.root, 'runtime', slug(row.name)),
      file = join(path, app.filename);
    const mounts = JSON.parse(
      await this.cmd(['inspect', '--type', 'container', '--format', '{{json .Mounts}}', row.id])
    );
    ensure(
      mounts.some(
        (m) =>
          m.Type === 'bind' &&
          m.Source === path &&
          m.RW === false &&
          m.Destination === (app.key === 'php' ? '/var/www/html' : '/app')
      ),
      '运行环境没有匹配的只读代码目录。'
    );
    const history = mkdir(join(this.root, 'versions')),
      prior = join(history, row.id);
    const get = () => {
      const st = fs.lstatSync(file);
      ensure(st.isFile() && st.size <= 524288, '入口文件必须为不超过 512 KiB 的普通文件。');
      const content = fs.readFileSync(file, 'utf8');
      return {
        filename: app.filename,
        content,
        hash: digest(content),
        previous: !!fs.lstatSync(prior, { throwIfNoEntry: false })?.isDirectory(),
      };
    };
    if (action === 'read') return get();
    const previous = get();
    if (p.hash) ensure(p.hash === previous.hash, '入口文件已经变更，请重新打开编辑器。', 409);
    if (action === 'rollback') ensure(previous.previous, '没有可回退的版本。');
    ensure(['running', 'exited', 'restarting'].includes(row.state), '请先恢复或停止当前容器。');
    const info = await this.activity({ id: row.id, action: 'detail' });
    const endpoint = info.ports?.[app.port + '/tcp']?.find((v) => v.HostIp === '127.0.0.1');
    const port = endpoint ? number(endpoint.HostPort, 1024, 65535) : null;
    const confirm = async () => {
      if (!port) return;
      const until = Date.now() + 15000;
      while (Date.now() < until) {
        const ok = await new Promise((resolve) => {
          const req = request(
            {
              host: '127.0.0.1',
              port,
              path: '/',
              method: 'HEAD',
              agent: false,
              signal: AbortSignal.timeout(1500),
            },
            (res) => {
              res.resume();
              resolve(res.statusCode < 500);
            }
          );
          req.on('error', () => resolve(false));
          req.end();
        });
        if (ok) return;
        await delay(500);
      }
      throw new Notice('15 秒内未能收到可用的 HTTP 响应。', 422);
    };
    const stop = () => this.cmd(['stop', '--time', '8', row.id], { timeout: 30000 });
    const start = () => this.cmd(['start', row.id], { timeout: 40000 });
    const prepared = join(history, '.mp-' + id()),
      old = join(history, '.mp-' + id());
    const wasLive = ['running', 'restarting'].includes(row.state);
    let stopped = false,
      changed = false,
      parked = false;
    try {
      if (action === 'publish') {
        const files = await unpackZip(this.bundles.take(p, 'runtime'));
        const entry = files.find((f) => f.name === app.filename);
        ensure(
          entry &&
            entry.data.length > 0 &&
            entry.data.length <= 524288 &&
            Buffer.from(entry.data.toString()).equals(entry.data),
          '请将 UTF-8 入口文件 ' + app.filename + ' 放在压缩包根目录，大小不超过 512 KiB。'
        );
        ensure(
          files.every(
            (f) => !f.name.split('/').some((n) => n.startsWith('.') || /\.(?:pem|key|p12|pfx|kdbx)$/i.test(n))
          ),
          '请移除隐藏文件与密钥文件。'
        );
        writeTree(prepared, files);
        const setAccess = (folder) => {
          fs.chmodSync(folder, 0o755);
          for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
            const child = join(folder, item.name);
            if (item.isDirectory()) setAccess(child);
            else fs.chmodSync(child, 0o644);
          }
        };
        setAccess(prepared);
      } else if (action === 'save') {
        const content = text(p.content, 524288, '源文件');
        ensure(Buffer.byteLength(content) <= 524288, '源文件上限为 512 KiB。');
        fs.cpSync(path, prepared, { recursive: true, force: false, errorOnExist: true });
        atomic(join(prepared, app.filename), content, 0o644);
        fs.chmodSync(join(prepared, app.filename), 0o644);
      }
      if (wasLive) await stop();
      stopped = true;
      fs.renameSync(path, old);
      parked = true;
      fs.renameSync(action === 'rollback' ? prior : prepared, path);
      changed = true;
      if (wasLive) {
        await start();
        await confirm();
      }
      if (action !== 'rollback' && previous.previous) fs.rmSync(prior, { recursive: true });
      fs.renameSync(old, prior);
      parked = false;
      return { checked: !!(port && wasLive), filename: app.filename };
    } catch (err) {
      if (!stopped) throw err;
      try {
        if (changed) {
          if (wasLive) await stop();
          fs.renameSync(path, action === 'rollback' ? prior : prepared);
        }
        if (parked) fs.renameSync(old, path);
        if (wasLive) await start();
      } catch {
        throw new Notice('发布失败，自动回退未完成。请检查容器及私有运行目录中的上一版文件。', 500);
      }
      throw new Notice(message(err) + ' 已恢复上一版代码。', 422);
    } finally {
      if (fs.existsSync(prepared)) fs.rmSync(prepared, { recursive: true, force: true });
    }
  }
  async project(op, p) {
    const rows = this.store.get('projects');
    const runCompose = (name, body, args) =>
      this.cmd(
        [
          'compose',
          '--project-name',
          'mp-' + projectName(name),
          '--project-directory',
          this.projects,
          ...(body ? ['--file', '-'] : []),
          ...args,
        ],
        { input: body ? JSON.stringify(body) : undefined, timeout: 270000, cap: 4194304 }
      );
    if (op === 'list') {
      const all = await this.cmd(['compose', 'ls', '--all', '--format', 'json']).then(JSON.parse);
      return [
        ...rows.map((item) => ({
          id: item.id,
          name: item.name,
          managed: true,
          at: item.at,
          public: item.public,
          previous: !!item.previous,
          status: all.find((a) => a.Name === 'mp-' + item.name)?.Status || '未运行',
        })),
        ...all
          .filter((v) => !rows.some((r) => 'mp-' + r.name === v.Name))
          .map((v) => ({ name: v.Name, managed: false, status: v.Status })),
      ];
    }
    if (op === 'validate') {
      const spec = composeSpec(p.content, p.public === true);
      await runCompose('validate', spec, ['config', '--quiet']);
      return spec;
    }
    if (op === 'save') {
      const existing = p.id ? record(rows, p.id) : null;
      const name = existing?.name || projectName(p.name);
      if (!existing) {
        const all = await this.project('list', {});
        ensure(!all.some((v) => v.name === name || v.name === 'mp-' + name), '同名项目已存在。');
      }
      if (existing && p.at != null) ensure(existing.at === p.at, '项目已被其他操作更新，请刷新后重试。', 409);
      const spec = composeSpec(p.content, p.public === true);
      await runCompose(name, spec, ['config', '--quiet']);
      const item = {
        id: existing?.id || id(),
        name,
        content: p.content,
        at: Date.now(),
        public: p.public === true,
      };
      if (existing) {
        item.previous =
          existing.content === item.content && existing.public === item.public
            ? existing.previous
            : { content: existing.content, public: existing.public, at: existing.at };
      }
      this.store.set('projects', existing ? rows.map((r) => (r === existing ? item : r)) : [item, ...rows]);
      if (p.deploy !== false) {
        try {
          await runCompose(name, spec, ['up', '--no-build', '-d', '--remove-orphans']);
        } catch (e) {
          throw new Notice('文件已保存，部署未完成，请检查项目状态。' + message(e), 422);
        }
      }
      return { id: item.id };
    }
    const item = record(rows, p.id);
    if (op === 'read') return item;
    if (op === 'restore') {
      ensure(item.previous && item.at === p.at, '上一版不存在或定义已变化，请刷新。', 409);
      const old = item.previous;
      await runCompose(item.name, composeSpec(old.content, old.public), ['config', '--quiet']);
      const updated = {
        ...item,
        content: old.content,
        public: old.public,
        at: Date.now(),
        previous: { content: item.content, public: item.public, at: item.at },
      };
      this.store.set(
        'projects',
        rows.map((x) => (x === item ? updated : x))
      );
      return { id: item.id };
    }
    const command = one(op, ['up', 'stop', 'start', 'restart', 'down', 'delete']);
    const args =
      command === 'up'
        ? ['up', '--no-build', '-d', '--remove-orphans']
        : [command === 'delete' ? 'down' : command];
    // A saved draft may rename or remove live services. Let Compose discover the
    // deployed project by name for lifecycle commands. Only "up" applies a draft.
    await runCompose(item.name, command === 'up' ? composeSpec(item.content, item.public) : null, args);
    if (op === 'delete')
      this.store.set(
        'projects',
        rows.filter((x) => x !== item)
      );
    return {};
  }
  async handle(op, p) {
    switch (op) {
      case 'overview':
        return this.overview();
      case 'resource':
        return this.resource(p);
      case 'ping':
        return this.cmd(['version', '--format', '{{.Server.Version}}']);
      case 'containers':
        return this.containers();
      case 'inventory':
        return { all: await this.containers(), databases: this.db.databases().length };
      case 'activity':
        return this.activity(p);
      case 'create':
        return this.create(p);
      case 'prepare': {
        const app = catalog.find((v) => v.key === p.app);
        ensure(app, '请从应用商店选择。');
        await this.imageReady(app.image);
        return {};
      }
      case 'setup':
        return retryWordPress(this, p);
      case 'install': {
        const app = catalog.find((v) => v.key === p.app);
        ensure(app && app.category !== '数据库', '请从数据库页面创建实例。');
        if (app.key === 'wordpress') return installWordPress(this, app, p);
        return this.create(
          { port: p.port, name: p.name, restart: p.restart, memory: p.memory, cpus: p.cpus },
          app
        );
      }
      case 'runtime':
        return this.runtime(p);
      case 'bundle':
        return this.bundles.handle(p);
      case 'images':
        return (await this.list(['image', 'ls'])).map(({ Repository, Tag, ID, Size, CreatedAt, Digest }) => ({
          Repository,
          Tag,
          ID,
          Size,
          CreatedAt,
          Digest,
        }));
      case 'networks':
        return (await this.list(['network', 'ls'])).map(
          ({ Name, Driver, ID, Scope, Internal, CreatedAt }) => ({
            Name,
            Driver,
            ID,
            Scope,
            Internal,
            CreatedAt,
          })
        );
      case 'volumes':
        return (await this.list(['volume', 'ls'])).map(({ Name, Driver, Scope, Labels }) => ({
          Name,
          Driver,
          Scope,
          managed: typeof Labels === 'string' && Labels.split(',').includes('io.mypanel.role=volume'),
        }));
      case 'imagePull':
        return this.pull(p.image, p.registry, p.username, p.secret);
      case 'imageTag':
        await this.cmd(['image', 'tag', imageName(p.image), imageName(p.to)]);
        return {};
      case 'imageRemove':
        await this.cmd(['image', 'rm', imageName(p.image)]);
        return {};
      case 'networkCreate':
        await this.cmd([
          'network',
          'create',
          '--driver',
          'bridge',
          '--label',
          'io.mypanel.role=network',
          ...(p.internal ? ['--internal'] : []),
          ...networkOptions(p),
          slug(p.name),
        ]);
        return {};
      case 'networkRemove': {
        const name = dockerName(p.name);
        ensure(!['bridge', 'host', 'none'].includes(name), '系统网络不可移除。');
        await this.cmd(['network', 'rm', name]);
        return {};
      }
      case 'networkLink': {
        const name = dockerName(p.name);
        ensure(!['host', 'none'].includes(name), '请选择可用网桥。');
        await this.cmd(['network', one(p.action, ['connect', 'disconnect']), name, commandId(p.id)]);
        return {};
      }
      case 'volumeCreate': {
        const name = 'mp-' + slug(p.name);
        ensure(!name.startsWith('mp-db-'), '此名称已保留。');
        ensure(!(await this.list(['volume', 'ls'])).some((x) => x.Name === name), '该卷已存在。');
        await this.cmd(['volume', 'create', '--label', 'io.mypanel.role=volume', name]);
        return {};
      }
      case 'volumeRemove': {
        const name = dockerName(p.name);
        ensure(!this.store.get('databases').some((x) => x.volume === name), '请先移除使用中的数据库。');
        await this.cmd(['volume', 'rm', name]);
        return {};
      }
      case 'registries':
        return this.store.get('registries');
      case 'registrySave': {
        const host = match(
          p.host,
          /^(?=.{3,224}$)[a-z0-9][a-z0-9.-]*\.[a-z0-9-]+(?::\d{1,5})?$/,
          '请填写仓库主机，例如 registry.example.com。'
        );
        const rows = this.store.get('registries');
        ensure(!rows.some((v) => v.host === host), '仓库已存在。');
        const item = { id: id(), name: text(p.name, 60, '名称'), host };
        this.store.set('registries', [item, ...rows]);
        return item;
      }
      case 'registryDelete': {
        const rows = this.store.get('registries'),
          item = record(rows, p.id);
        this.store.set(
          'registries',
          rows.filter((x) => x !== item)
        );
        return {};
      }
      case 'config': {
        const raw = await this.cmd([
          'info',
          '--format',
          '{"version":{{json .ServerVersion}},"driver":{{json .Driver}},"root":{{json .DockerRootDir}},"cgroup":{{json .CgroupDriver}},"logging":{{json .LoggingDriver}},"mirrors":{{json .RegistryConfig.Mirrors}},"cpu":{{.NCPU}},"memory":{{.MemTotal}}}',
        ]);
        return {
          ...JSON.parse(raw),
          defaultRestart: this.store.get('preferences', {}).defaultRestart || 'unless-stopped',
          socket: 'unix:///var/run/docker.sock',
        };
      }
      case 'preferences':
        this.store.set('preferences', { defaultRestart: restart(p.restart) });
        return {};
      default:
        if (op.startsWith('compose.')) return this.project(op.slice(8), p);
        if (op.startsWith('db.')) return this.db.handle(op.slice(3), p);
        throw new Notice('容器操作无效。');
    }
  }
}
