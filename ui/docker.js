import {
  C,
  E,
  D,
  small,
  strong,
  code,
  row,
  stack,
  split,
  kv,
  stamp,
  time,
  bytes,
  icon,
  b,
  ib,
  link,
  go,
  reload,
  pane,
  status,
  tip,
  empty,
  waiting,
  toast,
  api,
  select,
  modal,
  show,
  dump,
  field,
  opt,
  check,
  area,
  optional,
  pass,
  form,
  confirmAction,
  change,
  remove,
  blocked,
  failed,
  download,
  copy,
  actions,
  toolbar,
  navTabs,
  table,
  chartNumber,
  uploadBundle,
} from './common.js';
import { appIcon } from './dashboard.js';
import { templatesPage, webTabs } from './sites.js';
const tabs = [
  ['overview', '概览'],
  ['containers', '容器'],
  ['compose', '编排'],
  ['images', '镜像'],
  ['networks', '网络'],
  ['volumes', '存储卷'],
  ['registries', '仓库'],
  ['stacks', '编排模板'],
  ['config', '配置'],
];
const jump = (tab, other = {}) => go('docker', { tab, ...other });
const restartOptions = [
  ['unless-stopped', '除非手动停止'],
  ['always', '始终重启'],
  ['on-failure', '失败时重启'],
  ['no', '不自动重启'],
];
const dbTypes = ['mysql', 'postgres', 'redis', 'mongo'];
export const stateOf = (v) =>
  status(
    {
      running: '运行中',
      restarting: '重启中',
      exited: '已停止',
      created: '待启动',
      dead: '已终止',
      paused: '已暂停',
      missing: '未找到',
    }[v] || v,
    v === 'running' ? 'ok' : ['created', 'paused'].includes(v) ? 'warn' : v === 'dead' ? 'error' : '',
  );
export const hostPort = (name = 'port', v = 8080) =>
  field(name, '主机端口', v, 'number', {
    min: 1024,
    max: 65535,
    hint: '仅发布到 127.0.0.1。外部访问请在网站中配置反向代理。',
  });
const resources = () => [
  optional('memory', '内存限制（MiB）', '', 'number', {
    min: 32,
    max: 1048576,
    placeholder: '留空不额外限制',
  }),
  optional('cpus', 'CPU 限额', '', 'number', { min: 0.05, max: 64, step: 0.05, placeholder: '例如 0.5' }),
];
const adminFields = () => [
  field('title', '站点标题'),
  field('admin', 'WordPress 管理员'),
  field('email', '管理员邮箱', '', 'email'),
  pass('adminPassword', 'WordPress 管理员密码', {
    minLength: 16,
    maxLength: 120,
    hint: '16–120 位。请保存到密码管理器，面板不保存管理员密码。',
  }),
];
async function wordpress(app) {
  const { rows } = await api('docker.db.list');
  const servers = rows.filter((x) => x.engine === 'mysql' && x.state === 'running');
  if (!servers.length)
    return show(
      '先准备 MySQL',
      stack(
        tip(
          'WordPress 需要一个运行中的托管 MySQL 实例。可使用已有实例，面板将在其中单独建库并创建专用用户。',
        ),
        b('前往数据库', () => go('database', { engine: 'mysql' }), 'primary'),
      ),
    );
  const message = D('');
  form(
    '安装 WordPress',
    [
      field('name', '应用名称', 'wordpress'),
      hostPort('port', 8088),
      field('url', '最终访问地址', '', 'url', {
        placeholder: 'https://blog.example.com',
        hint: '安装时会写入 WordPress 设置。请填写独立域名，端口与本机应用端口分开。',
      }),
      opt(
        'mysql',
        'MySQL 实例',
        servers.map((x) => [x.id, x.name]),
      ),
      field('database', '新数据库名', 'wordpress', 'text', { hint: '3–30 位小写字母和数字，首位为字母。' }),
      ...adminFields(),
      opt('restart', '重启策略', restartOptions, 'unless-stopped'),
      ...resources(),
      message,
    ],
    async (p, m) => {
      message.replaceChildren(tip('正在检查或下载 WordPress 镜像。'));
      await api('docker.prepare', { app: 'wordpress' });
      if (!C.session || !m.dialog.open) return;
      message.replaceChildren(tip('正在连接 MySQL、创建数据库和安装站点，可能需要几分钟。'));
      try {
        await change('docker.install', { ...p, app: app.key }, 'WordPress 初始化成功，请绑定网站。', () =>
          go('apps', { category: '已安装' }),
        );
      } finally {
        message.replaceChildren();
      }
    },
    {
      intro: tip(
        '需要独立数据卷。安装后在已安装列表中选择“绑定网站”。在 WordPress 设置中决定是否允许搜索引擎收录。',
      ),
      submit: '安装并初始化',
      pending: '正在部署…',
    },
  );
}
function configureWordPress(x) {
  return form(
    '完成 WordPress 初始化',
    adminFields(),
    (p) => change('docker.setup', { ...p, id: x.id }, '初始化完成'),
    {
      intro: tip('已保留网站文件和数据库。再次初始化不会覆盖已安装的站点。'),
      submit: '继续初始化',
      pending: '正在初始化…',
    },
  );
}
function install(app) {
  if (app.key === 'wordpress') return wordpress(app);
  if (dbTypes.includes(app.key)) {
    go('database', { engine: app.key, create: true });
    return;
  }
  const base = app.port < 1024 ? 8080 : app.port;
  form(
    '安装 ' + app.title,
    [
      field('name', '实例名称', app.key),
      hostPort('port', base),
      opt('restart', '重启策略', restartOptions, 'unless-stopped'),
      ...resources(),
    ],
    (p) =>
      change('docker.install', { ...p, app: app.key }, app.title + ' 安装成功', () =>
        go(app.category === '运行环境' ? 'runtime' : 'apps', { category: '已安装' }),
      ),
    {
      intro: stack(
        tip('将使用镜像 ' + app.image + '。本地缺少时会从镜像仓库下载。'),
        app.volume && small('使用独立数据卷。'),
        app.key === 'nextcloud' &&
          tip(
            '初次启动需要时间。先通过受控的 SSH 隧道打开本机映射端口，完成管理员设置，再对外提供服务。',
            'warn',
          ),
      ),
      submit: '安装并启动',
      pending: '安装中…',
    },
  );
}
export function instanceAction(r, action, title) {
  const detail =
    action === 'remove'
      ? r.application
        ? '仅移除容器和专用网络，保留数据卷、数据库与用户。绑定的网站仍需单独处置。'
        : '将删除已停止的容器和容器内未挂载的数据，保留命名卷。'
      : r.name + ' 将执行“' + title + '”。';
  return confirmAction(
    title + ' ' + r.name,
    detail,
    () => change('docker.activity', { id: r.id, action }, '操作完成'),
    { submit: title, danger: action === 'remove', phrase: action === 'remove' ? r.name : null },
  );
}
function websites(x) {
  if (x.state !== 'running' || x.role === 'db' || (x.app === 'wordpress' && !x.application?.ready)) return [];
  return [
    ...new Set(
      [...String(x.ports || '').matchAll(/(?:^|,\s*)(?:127\.0\.0\.1|0\.0\.0\.0):(\d+)->\d+\/tcp/g)]
        .map((m) => +m[1])
        .filter((n) => n >= 1024 && n <= 65535),
    ),
  ];
}
function proxy(x) {
  const ports = websites(x);
  const next = (port) => {
    const name = x.name.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    const slug = (/^[a-z]/.test(name) ? name : 'app-' + name).slice(0, 40);
    const url = x.application?.url ? new URL(x.application.url) : null,
      https = url?.protocol === 'https:';
    const preset = url
      ? {
          domains: url.hostname,
          port: +url.port || (https ? 443 : 80),
          tls: https ? (url.port ? 'manual' : 'auto') : 'off',
        }
      : { port: port === 8080 ? 8081 : 8080 };
    const open = () =>
      go('sites', { create: true, type: 'proxy', name: slug, target: 'http://127.0.0.1:' + port, ...preset });
    if (x.app === 'nextcloud')
      return confirmAction(
        '确认完成 Nextcloud 设置',
        '请仅在管理员账号已创建并已配置对外域名之后开放访问。',
        open,
        { submit: '已设置，继续' },
      );
    return open();
  };
  if (ports.length === 1) return next(ports[0]);
  form(
    '选择网站的 HTTP 服务',
    [
      opt(
        'port',
        '目标端口',
        ports.map((p) => [p, '127.0.0.1:' + p]),
      ),
    ],
    (v) => next(+v.port),
    { submit: '配置网站' },
  );
}
function viewLogs(x) {
  const out = E('pre', 'output', '读取日志…'),
    toolbarBox = toolbar(),
    m = show(x.name + ' · 容器日志', stack(toolbarBox, out), 'large');
  let busy = false,
    rows = 200,
    live = false;
  const update = async () => {
    if (!m.dialog.open || busy) return;
    busy = true;
    try {
      const text = await api('docker.activity', { id: x.id, action: 'logs', lines: rows }, true);
      if (!m.dialog.open) return;
      const follow = out.scrollTop + out.clientHeight >= out.scrollHeight - 16;
      out.textContent = text || '暂无标准输出。';
      if (follow) out.scrollTop = out.scrollHeight;
    } catch (e) {
      if (m.dialog.open) out.textContent = e.message;
    } finally {
      busy = false;
    }
  };
  const start = b('自动刷新', () => {
    live = !live;
    start.textContent = live ? '暂停刷新' : '自动刷新';
    start.setAttribute('aria-pressed', String(live));
    if (live) update();
  });
  toolbarBox.append(
    select(
      [50, 100, 200, 500].map((n) => [n, '最后 ' + n + ' 行']),
      rows,
      (n) => {
        rows = +n;
        return update();
      },
      '日志行数',
    ),
    b('刷新', update, '', 'refresh-cw'),
    start,
  );
  const timer = setInterval(() => {
    if (live && !document.hidden) update();
  }, 4000);
  m.dialog.addEventListener('close', () => clearInterval(timer));
  update();
}
async function quotas(x) {
  const d = await api('docker.activity', { id: x.id, action: 'detail' });
  const memory = d.memory ? bytes(d.memory) : '未设置',
    cpu = d.cpu ? chartNumber(d.cpu / 1e9) + ' 核' : '未设置';
  form(
    '管理资源 · ' + x.name,
    [
      kv([
        ['现有内存限额', memory],
        ['现有 CPU 限额', cpu],
      ]),
      opt('restart', '重启策略', restartOptions, d.restart || 'no'),
      optional('memory', '新内存限额（MiB）', '', 'number', {
        min: 32,
        max: 1048576,
        placeholder: '留空保持当前限额',
        hint: '同时将内存和交换空间总额度设为此值的两倍。',
      }),
      optional('cpus', '新 CPU 限额', '', 'number', {
        min: 0.05,
        max: 64,
        step: 0.05,
        placeholder: '留空保持当前限额',
      }),
    ],
    (p) => change('docker.activity', { action: 'update', id: x.id, ...p }, '容器配置已更新'),
    {
      intro: tip('内存限额过低可能导致应用退出。编排创建的容器请同步修改 YAML，以免重新部署时覆盖。', 'warn'),
      submit: '应用配置',
    },
  );
}
async function usage(x) {
  const box = stack(waiting()),
    m = show('资源统计 · ' + x.name, box);
  let busy = false;
  const tick = async () => {
    if (!m.dialog.open || busy || document.hidden) return;
    busy = true;
    try {
      const d = await api('docker.activity', { id: x.id, action: 'stats' }, true);
      box.replaceChildren(
        kv([
          ['CPU', d.CPUPerc],
          ['内存', d.MemUsage],
          ['内存占比', d.MemPerc],
          ['网络', d.NetIO],
          ['磁盘', d.BlockIO],
          ['进程数', d.PIDs],
        ]),
        small('最后更新 ' + time(Date.now()) + ' · 每 5 秒采集'),
      );
    } catch (e) {
      box.replaceChildren(tip(e.message, 'warn'));
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, 5000);
  m.dialog.addEventListener('close', () => clearInterval(timer));
  await tick();
}
function manage(x) {
  const running = x.state === 'running',
    paused = x.state === 'paused';
  const m = modal(
    '管理容器 · ' + x.name,
    stack(
      kv([
        ['容器 ID', code(x.id)],
        ['镜像', x.image],
        ['状态', stateOf(x.state)],
        ['网络', x.networks],
        ['端口', x.ports || '无映射'],
        ['创建于', x.created],
      ]),
      toolbar(
        b('查看详情', async () =>
          dump('容器详情', await api('docker.activity', { id: x.id, action: 'detail' })),
        ),
        running && b('资源统计', () => usage(x)),
        b('日志', () => viewLogs(x)),
        running && b('暂停', () => instanceAction(x, 'pause', '暂停')),
        paused && b('恢复', () => instanceAction(x, 'unpause', '恢复')),
        b('资源与重启策略', () => quotas(x)),
        !!websites(x).length && b('绑定网站', () => proxy(x), 'secondary', 'globe'),
        x.application && b('应用数据库', () => go('database', { engine: 'mysql', id: x.application.mysql })),
        x.application && !x.application.ready && b('继续初始化', () => configureWordPress(x)),
        x.role === 'db' &&
          b('管理数据库', () => go('database', { engine: x.app, container: x.id }), 'secondary'),
        x.role === 'runtime' && b('项目部署', () => runtimeProject(x), 'secondary'),
        (!x.role || x.role === 'container') &&
          !x.project &&
          b('改名', () =>
            form('重命名容器', [field('name', '新名称', x.name)], (p) =>
              change('docker.activity', { action: 'rename', id: x.id, ...p }),
            ),
          ),
        !running &&
          !paused &&
          !x.project &&
          x.role !== 'db' &&
          b('删除容器', () => instanceAction(x, 'remove', '移除'), 'danger'),
      ),
    ),
  );
  m.foot.append(b('关闭', m.close));
}
async function createContainer(image = '') {
  const [networks, volumes, cfg] = await Promise.all([
    api('docker.networks'),
    api('docker.volumes'),
    api('docker.config'),
  ]);
  const fields = [
    field('name', '容器名称'),
    field('image', '镜像', image, 'text', { placeholder: 'nginx:alpine' }),
    optional('ports', '端口映射', '', 'text', {
      placeholder: '8080:80, 18080:8080/tcp',
      hint: '默认仅发布到回环地址，主机端口必须大于 1023。',
    }),
    check('public', '允许对所有 IPv4 地址发布端口', false, { hint: '此选项可使服务直接暴露至公网。' }),
    opt(
      'network',
      '网络',
      networks.filter((n) => ['bridge', 'null'].includes(n.Driver)).map((n) => n.Name),
      'bridge',
    ),
    opt(
      'volume',
      '数据卷',
      [
        ['', '不挂载'],
        ...volumes
          .filter((v) => v.managed && v.Name.startsWith('mp-') && !v.Name.startsWith('mp-db-'))
          .map((v) => v.Name),
      ],
      '',
      { required: false, hint: '仅支持面板创建的普通命名卷。' },
    ),
    field('target', '容器内路径', '/data', 'text', { when: (s) => !!s.volume }),
    area('env', '环境变量', '', {
      rows: 3,
      mono: true,
      required: false,
      hint: '每行 KEY=VALUE。请勿填写密码或令牌。',
    }),
    opt('restart', '重启策略', restartOptions, cfg.defaultRestart),
    ...resources(),
  ];
  form(
    '创建容器',
    fields,
    async (p) => {
      await change('docker.create', p, '容器已创建', () => jump('containers'));
    },
    { submit: '创建并启动', pending: '正在创建…' },
  );
}
export function containerTools(x, app = false) {
  const paused = x.state === 'paused',
    run = x.state === 'running';
  return actions(
    link(paused ? '恢复' : run ? '停止' : '启动', () =>
      instanceAction(x, paused ? 'unpause' : run ? 'stop' : 'start', paused ? '恢复' : run ? '停止' : '启动'),
    ),
    run && link('重启', () => instanceAction(x, 'restart', '重启')),
    link('日志', () => viewLogs(x)),
    app && x.application && !x.application.ready && link('继续初始化', () => configureWordPress(x)),
    app && x.role === 'runtime' && link('项目部署', () => runtimeProject(x)),
    app && !!websites(x).length && link('绑定网站', () => proxy(x)),
    app && x.role === 'db' && link('管理', () => go('database', { engine: x.app, container: x.id })),
    link('更多', () => manage(x)),
  );
}
const batchActions = {
  start: ['启动', ['exited', 'created'], '启动后将按容器已有配置占用端口和系统资源。'],
  stop: ['停止', ['running'], '停止容器会中断关联的网站、应用或数据库服务。'],
  restart: ['重启', ['running'], '重启期间关联服务会短暂中断，未保存的数据可能丢失。'],
};
function batchReason(item, current, allowed) {
  if (!/^[a-f0-9]{64}$/.test(item.id)) return '容器 ID 无效';
  if (!current) return '原容器已不存在';
  if (current.name !== item.name) return '容器已改名，请刷新后重选';
  if (current.state !== item.state) return '状态已变化，请刷新后重选';
  if (!allowed.includes(current.state))
    return allowed.includes('running') ? '仅适用于运行中的容器' : '仅适用于已停止或待启动的容器';
  return '';
}
async function batchContainers(action, checked) {
  if (!checked.length || !Object.hasOwn(batchActions, action)) return;
  const [title, allowed, warning] = batchActions[action];
  const version = C.version;
  const items = [...new Map(checked.map((x) => [x.id, x])).values()].map(({ id, name, state }) => ({
    id,
    name,
    state,
    result: D(''),
    current: D(''),
  }));
  let stopped = false,
    finished = false;
  const refresh = () => {
    if (finished && C.session && C.version === version) reload();
  };
  const body = stack(waiting('正在核对所选容器…'));
  const m = modal('批量' + title, body, { size: 'large', onClose: refresh });
  const active = () => m.dialog.open && C.session && C.version === version;
  const cancel = b('取消', m.close);
  m.foot.append(cancel);
  let inventory;
  try {
    inventory = new Map((await api('docker.containers')).map((x) => [x.id, x]));
  } catch (e) {
    if (active()) body.replaceChildren(tip('无法核对容器，未执行任何操作。' + e.message, 'error'));
    return;
  }
  if (!active()) return;
  function checkItem(item, current) {
    item.current.replaceChildren(stateOf(current?.state || 'missing'));
    const reason = batchReason(item, current, allowed);
    if (reason) item.result.replaceChildren(status('跳过', 'warn'), D('', small(reason)));
    return !reason;
  }
  const queue = items.filter((item) => checkItem(item, inventory.get(item.id)));
  for (const item of queue) item.result.append('等待执行');
  const total = items.length;
  let skipped = total - queue.length,
    succeeded = 0,
    failedCount = 0;
  const summary = E('strong', { role: 'status', 'aria-live': 'polite' });
  const progress = E('progress', { max: total, value: skipped, hidden: true, 'aria-label': '批量操作进度' });
  const note = queue.length
    ? warning + ' 将按下方顺序逐个执行。停止后续操作或关闭窗口不会撤销已发出的请求。'
    : '所选容器均不符合条件，未执行任何操作。';
  summary.textContent =
    '已选 ' + total + ' 个 · 待' + title + ' ' + queue.length + ' 个 · 跳过 ' + skipped + ' 个';
  body.replaceChildren(
    tip(note, queue.length ? 'warn' : 'info'),
    D('file-progress', summary, progress),
    table(
      [
        ['容器', (x) => D('', strong(x.name), D('', E('code', { title: x.id }, x.id.slice(0, 12))))],
        ['执行前状态', (x) => x.current],
        ['处理结果', (x) => x.result],
      ],
      items,
      { simple: true, size: 100 },
    ),
  );
  if (!queue.length) {
    cancel.textContent = '关闭';
    return;
  }
  const counter = E('span', { class: 'stat-item' });
  const stop = b(
    '停止后续操作',
    () => {
      stopped = true;
      stop.disabled = true;
      stop.textContent = '等待当前操作结束…';
    },
    'danger',
  );
  const update = () => {
    progress.value = skipped + succeeded + failedCount;
    counter.textContent = '已处理 ' + progress.value + ' / ' + total;
    summary.textContent =
      (finished ? (stopped ? '已停止' : '处理完成') : '正在' + title) +
      ' · 成功 ' +
      succeeded +
      ' · 失败 ' +
      failedCount +
      ' · 跳过 ' +
      skipped +
      (finished && stopped ? ' · 未执行 ' + (total - progress.value) : '');
  };
  async function run() {
    if (!active()) return;
    progress.hidden = false;
    m.foot.replaceChildren(counter, stop);
    stop.focus();
    m.body.scrollTop = 0;
    update();
    for (const item of queue) {
      if (stopped || !active()) break;
      item.result.replaceChildren('正在核对…');
      try {
        // Re-check this immutable ID immediately before dispatch, even after a long wait.
        const live = (await api('docker.containers')).find((x) => x.id === item.id);
        if (stopped || !active()) break;
        if (!checkItem(item, live)) {
          skipped++;
        } else {
          item.result.replaceChildren('正在' + title + '…');
          await api('docker.activity', { id: item.id, action });
          item.result.replaceChildren(status('成功', 'ok'));
          succeeded++;
        }
      } catch (e) {
        if (e.name === 'AbortError' || !active()) {
          stopped = true;
          break;
        }
        item.result.replaceChildren(status('失败', 'error'), D('', small(e.message)));
        failedCount++;
      }
      item.handled = true;
      update();
    }
    for (const item of queue) if (!item.handled) item.result.replaceChildren(status('未执行'));
    finished = true;
    if (!active()) return refresh();
    update();
    const done = b('完成并刷新', m.close, 'primary');
    m.foot.replaceChildren(counter, done);
    done.focus();
  }
  m.foot.append(b('确认' + title, run, action === 'start' ? 'primary' : 'destructive'));
}
async function containers() {
  const data = await api('docker.containers');
  const filter = C.params.filter;
  const visible = data
    .filter(
      (v) =>
        !filter ||
        (filter === 'stopped' && ['exited', 'created', 'dead'].includes(v.state)) ||
        v.state === filter,
    )
    .filter((x) => (C.params.id ? x.id === C.params.id : !C.params.name || x.name === C.params.name));
  // Selection belongs to the current paint only. Hidden rows can never enter a batch.
  let page = [];
  const boxes = new WeakMap();
  const selected = () => page.filter((x) => boxes.get(x).checked);
  const all = E('input', {
    type: 'checkbox',
    'aria-label': '全选本页',
    onchange: () => selectPage(all.checked),
  });
  const count = E('small', { role: 'status', 'aria-live': 'polite' });
  const buttons = Object.entries(batchActions).map(([action, [title]]) =>
    b('批量' + title, () => batchContainers(action, selected()), 'compact'),
  );
  const clear = link('清空选择', () => selectPage(false));
  function update() {
    const n = selected().length;
    all.disabled = !page.length;
    all.checked = n > 0 && n === page.length;
    all.indeterminate = n > 0 && !all.checked;
    count.textContent = '已选 ' + n + ' 个';
    for (const button of [...buttons, clear]) button.disabled = !n;
  }
  function selectPage(checked) {
    for (const x of page) boxes.get(x).checked = checked;
    update();
  }
  const nameCell = (x) => {
    const box = E('input', {
      type: 'checkbox',
      autocomplete: 'off',
      'aria-label': '选择容器 ' + x.name,
      onchange: update,
    });
    boxes.set(x, box);
    return actions(
      E('label', 'btn link', box),
      link(x.name, () => manage(x)),
    );
  };
  return table(
    [
      ['名称', nameCell, 'name'],
      ['状态', (x) => stateOf(x.state), 'state'],
      ['镜像', 'image'],
      ['端口', 'ports'],
      ['网络', 'networks'],
      ['运行情况', 'status'],
      ['操作', (x) => containerTools(x)],
    ],
    visible,
    {
      onPage: (rows) => {
        page = rows;
        selectPage(false);
      },
      tools: toolbar(
        b('创建容器', () => createContainer(), 'primary', 'plus'),
        select(
          [
            ['', '全部状态'],
            ['running', '运行中'],
            ['stopped', '已停止'],
            ['paused', '已暂停'],
          ],
          filter || '',
          (filter) => jump('containers', { filter }),
          '按状态筛选',
        ),
        (C.params.name || C.params.id) && b('查看全部', () => jump('containers')),
        b('刷新', reload, '', 'refresh-cw'),
        E(
          'label',
          { class: 'check-line', title: '筛选、排序、翻页或刷新后清空选择' },
          all,
          '全选本页',
          count,
        ),
        actions(...buttons, clear),
      ),
      empty: '未找到容器',
      hint: '从镜像创建容器，或前往应用商店安装。',
    },
  );
}
function metric(title, n, route, sym) {
  const el = b('', () => jump(route));
  el.append(row(icon(sym), small(title)), strong(n ?? '—'));
  return D('metric-box', el);
}
async function overview() {
  const [data, templates] = await Promise.all([api('docker.overview'), api('stacks.list')]);
  return stack(
    pane(
      '容器',
      toolbar(
        b('全部 ' + data.containers, () => jump('containers'), 'secondary'),
        b('已启动 ' + data.running, () => jump('containers', { filter: 'running' })),
        b('已停止 ' + data.stopped, () => jump('containers', { filter: 'stopped' })),
        b('创建容器', () => createContainer(), 'primary', 'plus'),
      ),
      status('Docker ' + data.version, 'ok'),
    ),
    D(
      'metric-grid',
      metric('编排', data.projects, 'compose', 'layers-3'),
      metric('编排模板', templates.length, 'stacks', 'files'),
      metric('镜像', data.images, 'images', 'box'),
      metric('镜像仓库', data.registries, 'registries', 'server'),
      metric('网络', data.networks, 'networks', 'network'),
      metric('存储卷', data.volumes, 'volumes', 'hard-drive'),
    ),
    pane(
      '磁盘占用',
      table(
        [
          [
            '对象',
            (r) =>
              ({
                Images: '镜像',
                Containers: '容器',
                'Local Volumes': '本地存储卷',
                'Build Cache': '构建缓存',
              })[r.Type] || r.Type,
          ],
          ['总数', 'TotalCount'],
          ['活跃', 'Active'],
          ['已使用', 'Size'],
          ['可释放', 'Reclaimable'],
        ],
        data.disk,
        { simple: true, empty: '暂未取得磁盘统计' },
      ),
    ),
    pane(
      '配置',
      kv([
        ['Socket 路径', code(data.socket)],
        ['Compose 版本', data.compose || '未安装'],
        ['镜像加速', data.mirrors.join('、') || '未设置'],
      ]),
      link('修改配置', () => jump('config')),
    ),
  );
}
async function compose() {
  const [rows, templates] = await Promise.all([api('docker.compose.list'), api('stacks.list')]);
  function edit(x = {}) {
    const sample = 'services:\n  web:\n    image: nginx:alpine\n    ports:\n      - "8080:80"\n';
    const editor = form(
      x.id ? '编辑编排' : '创建编排',
      [
        field('name', '项目名称', x.name || '', 'text', { disabled: !!x.id, keep: true }),
        opt('template', '加载模板', [['', '自定义'], ...templates.map((x) => [x.id, x.name])], '', {
          required: false,
        }),
        area('content', 'Compose YAML', x.content || sample, {
          mono: true,
          rows: 14,
          hint: '端口默认仅发布到本机，支持命名卷和自定义网桥。',
        }),
        check('public', '允许发布到所有 IPv4 地址', x.public),
        check('deploy', '保存后立即部署并同步服务', true),
      ],
      (v) =>
        change('docker.compose.save', { ...v, id: x.id, at: x.at }, v.deploy ? '编排已部署' : '已保存编排'),
      { size: 'large', submit: '保存', pending: '正在处理…' },
    );
    if (x.id) editor.foot.prepend(b('导出', () => download(x.name + '.yaml', editor.inputs.content.value)));
    editor.inputs.template.onchange = () => {
      const item = templates.find((a) => a.id === editor.inputs.template.value);
      if (item) editor.inputs.content.value = item.content;
    };
    editor.foot.prepend(
      b('校验配置', async () => {
        const feedback = editor.body.querySelector('.form-error');
        try {
          await api('docker.compose.validate', {
            content: editor.inputs.content.value,
            public: editor.inputs.public.checked,
          });
          feedback.replaceChildren(tip('Compose 配置校验通过。', 'success'));
        } catch (e) {
          feedback.replaceChildren(tip(e.message, 'error'));
        }
        feedback.scrollIntoView({ block: 'nearest' });
      }),
    );
  }
  if (C.params.content) {
    const content = C.params.content;
    delete C.params.content;
    queueMicrotask(() => edit({ content }));
  }
  async function previous(x) {
    const data = await api('docker.compose.read', { id: x.id });
    if (!data.previous) return toast('没有保存过上一版编排。', 'error');
    const prior = data.previous;
    const m = show(
      '上一版编排 · ' + x.name,
      stack(
        kv([
          ['上次保存', stamp(prior.at, true)],
          ['对外发布', prior.public ? '允许对外发布' : '仅本机'],
        ]),
        E('pre', 'output', prior.content),
        tip('恢复只切换已保存的配置。核对内容后，点击“部署”再同步实际容器。', 'warn'),
      ),
      'large',
    );
    m.foot.prepend(
      b(
        '恢复上一版',
        () =>
          confirmAction(
            '恢复已保存的编排',
            '保留当前版本供再次切换。运行中的容器保持不变。',
            () => change('docker.compose.restore', { id: x.id, at: data.at }, '已恢复配置，请核对后部署'),
            { submit: '恢复配置' },
          ),
        'primary',
      ),
    );
  }
  const op = (x, a, t) =>
    confirmAction(
      t + '编排 ' + x.name,
      '操作将影响本项目内的容器。移除编排时保留命名卷。',
      () => change('docker.compose.' + a, { id: x.id }, '操作完成'),
      { submit: t, danger: a === 'delete', phrase: a === 'delete' ? x.name : null },
    );
  return table(
    [
      ['项目', 'name'],
      ['状态', 'status'],
      ['来源', (x) => (x.managed ? 'mypanel' : '外部')],
      [
        '操作',
        (x) =>
          x.managed
            ? actions(
                link('编辑', async () => edit(await api('docker.compose.read', { id: x.id }))),
                x.previous && link('上一版', () => previous(x)),
                ...[
                  ['up', '部署'],
                  ['start', '启动'],
                  ['stop', '停止'],
                  ['restart', '重启'],
                  ['down', '下线'],
                  ['delete', '移除'],
                ].map(([a, t]) => link(t, () => op(x, a, t), a === 'delete' ? 'danger' : '')),
              )
            : small('外部项目仅显示状态'),
      ],
    ],
    rows,
    {
      tools: toolbar(
        b('创建编排', () => edit(), 'primary', 'plus'),
        b('编排模板', () => jump('stacks')),
      ),
      empty: '暂无 Compose 项目',
    },
  );
}
async function resource(type, name) {
  const x = await api('docker.resource', { type, name });
  const network = type === 'network';
  const labels = { image: '镜像', volume: '存储卷', network: '网络' };
  let fields;
  if (type === 'image')
    fields = [
      ['镜像 ID', code(x.id)],
      ['平台', x.os + ' / ' + x.arch],
      ['大小', bytes(x.size)],
      ['文件层数', x.layers],
      ['声明端口', x.ports.join('、') || '—'],
      ['标签', x.tags?.join('、') || '—'],
      ['仓库摘要', x.digests?.join('、') || '—'],
    ];
  else if (network)
    fields = [
      ['网络名', x.name],
      ['驱动', x.driver],
      ['仅内部通信', x.internal ? '是' : '否'],
      [
        '地址范围',
        x.addresses.map((v) => v.subnet + (v.gateway ? ' · 网关 ' + v.gateway : '')).join('、') || '—',
      ],
    ];
  else
    fields = [
      ['卷名称', x.name],
      ['驱动', x.driver],
      ['范围', x.scope],
    ];
  const goto = (c) => go('docker', { tab: 'containers', name: c.name });
  const columns = [
    ['容器', (c) => link(c.name, () => goto(c)), 'name'],
    ['ID', 'id'],
    ...(network
      ? [
          ['IPv4', 'v4'],
          ['IPv6', 'v6'],
        ]
      : [['状态', (c) => stateOf(c.state)]]),
  ];
  show(
    labels[type] + '详情 · ' + name,
    stack(
      kv([...fields, ['创建时间', x.created ? stamp(Date.parse(x.created), true) : '—']]),
      strong('关联容器'),
      table(columns, x.containers, { simple: true, empty: '没有关联容器' }),
    ),
    'large',
  );
}
async function images() {
  const [rows, registry] = await Promise.all([api('docker.images'), api('docker.registries')]);
  const pull = (repo) =>
    form(
      '拉取镜像',
      [
        field('image', '镜像名称和标签', repo ? repo.host + '/' : '', 'text', {
          placeholder: 'nginx:alpine',
        }),
        opt(
          'registry',
          '仓库验证',
          [['', '匿名下载'], ...registry.map((x) => [x.id, x.host])],
          repo?.id || '',
          { required: false },
        ),
        field('username', '用户名', '', 'text', { when: (s) => !!s.registry }),
        pass('secret', '访问令牌', { when: (s) => !!s.registry, hint: '仅用于本次下载。' }),
      ],
      (p) => change('docker.imagePull', p, '镜像已拉取'),
      { submit: '拉取', pending: '下载中…' },
    );
  if (C.params.registry) {
    const repo = registry.find((x) => x.id === C.params.registry);
    delete C.params.registry;
    if (repo) queueMicrotask(() => pull(repo));
  }
  const ref = (r) => (r.Repository === '<none>' || r.Tag === '<none>' ? r.ID : r.Repository + ':' + r.Tag);
  return table(
    [
      ['镜像', (r) => link(r.Repository, () => resource('image', ref(r))), 'Repository'],
      ['标签', 'Tag'],
      ['ID', 'ID'],
      ['大小', 'Size'],
      ['创建时间', 'CreatedAt'],
      [
        '操作',
        (r) =>
          actions(
            link('创建容器', () => createContainer(ref(r))),
            link('添加标签', () =>
              form('标记镜像', [field('to', '新名称与标签')], (v) =>
                change('docker.imageTag', { image: ref(r), ...v }),
              ),
            ),
            link(
              '移除',
              () =>
                remove(
                  '移除镜像',
                  '不会强制删除正在使用的镜像。',
                  'docker.imageRemove',
                  { image: ref(r) },
                  ref(r),
                ),
              'danger',
            ),
          ),
      ],
    ],
    rows,
    { tools: b('拉取镜像', () => pull(), 'primary', 'download'), empty: '暂无本地镜像' },
  );
}
async function networks() {
  const [rows, cs] = await Promise.all([api('docker.networks'), api('docker.containers')]);
  const create = () =>
    form(
      '新建网桥网络',
      [
        field('name', '网络名称'),
        optional('subnet', '私有 IPv4 网段', '', 'text', {
          placeholder: '172.28.0.0/24',
          hint: '留空由 Docker 分配，请避开已有网段。',
        }),
        optional('gateway', 'IPv4 网关', '', 'text', { placeholder: '172.28.0.1' }),
        check('internal', '仅内部通信'),
      ],
      (p) => change('docker.networkCreate', p, '网络已创建'),
    );
  const connect = (r, action) => {
    const list = cs.filter(
      (x) =>
        (x.networks || '')
          .split(',')
          .map((n) => n.trim())
          .includes(r.Name) ===
        (action === 'disconnect'),
    );
    if (!list.length) return toast('没有符合条件的容器。', 'error');
    form(
      action === 'connect' ? '连接容器' : '断开容器',
      [
        opt(
          'id',
          '容器',
          list.map((x) => [x.id, x.name]),
        ),
      ],
      (p) => change('docker.networkLink', { ...p, name: r.Name, action }, '连接状态已更新'),
    );
  };
  return table(
    [
      ['网络名称', (r) => link(r.Name, () => resource('network', r.Name)), 'Name'],
      ['ID', 'ID'],
      ['驱动', 'Driver'],
      ['范围', 'Scope'],
      [
        '操作',
        (x) =>
          actions(
            !['none', 'host'].includes(x.Name) && [
              link('连接', () => connect(x, 'connect')),
              link('断开', () => connect(x, 'disconnect')),
            ],
            !['none', 'host', 'bridge'].includes(x.Name)
              ? link(
                  '删除',
                  () =>
                    remove('删除网络', '请先断开容器。', 'docker.networkRemove', { name: x.Name }, x.Name),
                  'danger',
                )
              : small('系统网络'),
          ),
      ],
    ],
    rows,
    { tools: b('创建网络', create, 'primary', 'plus') },
  );
}
async function volumes() {
  const rows = await api('docker.volumes');
  const create = () =>
    form('创建存储卷', [field('name', '卷名称', '', 'text', { hint: '系统会自动添加 mp- 前缀。' })], (p) =>
      change('docker.volumeCreate', p, '存储卷已创建'),
    );
  return table(
    [
      ['卷名称', (r) => link(r.Name, () => resource('volume', r.Name)), 'Name'],
      ['驱动', 'Driver'],
      ['作用域', 'Scope'],
      [
        '操作',
        (r) =>
          actions(
            ib('copy', '复制卷名', () => copy(r.Name)),
            link(
              '删除',
              () =>
                remove(
                  '删除存储卷',
                  '此操作将永久删除卷中的数据。请先确认已完成备份。',
                  'docker.volumeRemove',
                  { name: r.Name },
                  r.Name,
                ),
              'danger',
            ),
          ),
      ],
    ],
    rows,
    { tools: b('创建存储卷', create, 'primary', 'plus'), empty: '暂无命名卷' },
  );
}
async function registries() {
  const rows = await api('docker.registries');
  const create = () =>
    form(
      '添加镜像仓库',
      [field('name', '名称'), field('host', '仓库主机', '', 'text', { placeholder: 'registry.example.com' })],
      (p) => change('docker.registrySave', p, '仓库已加入列表'),
    );
  return stack(
    tip('仅保存仓库主机名。拉取私有镜像时可选择仓库并输入本次使用的令牌。'),
    table(
      [
        ['名称', 'name'],
        ['仓库地址', 'host'],
        [
          '操作',
          (r) =>
            actions(
              link('拉取镜像', () => jump('images', { registry: r.id })),
              link(
                '移除',
                () => remove('移除仓库', '仅删除本地记录。', 'docker.registryDelete', { id: r.id }),
                'danger',
              ),
            ),
        ],
      ],
      rows,
      { tools: b('添加仓库', create, 'primary', 'plus'), empty: '尚未配置私有仓库' },
    ),
  );
}
async function config() {
  const x = await api('docker.config');
  return stack(
    pane(
      'Docker Engine',
      kv([
        ['版本', x.version],
        ['Socket', code(x.socket)],
        ['数据目录', x.root],
        ['存储驱动', x.driver],
        ['Cgroup', x.cgroup],
        ['日志驱动', x.logging],
        ['可用资源', x.cpu + ' 核 · ' + bytes(x.memory)],
        ['默认重启策略', restartOptions.find((r) => r[0] === x.defaultRestart)?.[1]],
        ['生效中的镜像加速', (x.mirrors || []).join('、') || '未配置'],
      ]),
    ),
    toolbar(
      b(
        '新容器默认策略',
        () =>
          form('默认重启策略', [opt('restart', '策略', restartOptions, x.defaultRestart)], (p) =>
            change('docker.preferences', p),
          ),
        'primary',
      ),
      b('修改镜像加速', () =>
        form(
          '配置 Docker 镜像加速',
          [area('urls', 'HTTPS 地址，每行一个', (x.mirrors || []).join('\n'), { required: false })],
          (p) => change('host.system.mirrors', p, '已校验并写入，请在维护窗口重启 Docker。'),
          {
            intro: tip(
              '需要主机管理授权。写入前校验配置，保留上一份 daemon.json。不会自动重启 Docker。',
              'warn',
            ),
            submit: '校验并写入',
          },
        ),
      ),
    ),
  );
}
async function runtimeProject(x) {
  const result = await api('docker.runtime', { id: x.id, action: 'read' });
  const label = result.filename;
  const apply = (action, p) =>
    change('docker.runtime', { id: x.id, hash: result.hash, action, ...p }, null, (res) => {
      toast(res.checked ? '项目已启动，本机 HTTP 检查通过。' : '代码已更新。实例启动后请检查站点。');
      reload();
    });
  const edit = () =>
    form(
      '编辑 ' + x.name + ' · ' + label,
      [area('content', '应用入口文件', result.content, { mono: true, rows: 18 })],
      (p) => apply('save', p),
      {
        size: 'large',
        submit: '保存代码',
        intro: tip('代码会在当前容器中运行。请确认代码的来源及内容。', 'warn'),
      },
    );
  const upload = () => {
    const progress = D('');
    form(
      '发布项目 ZIP',
      [
        field('file', 'ZIP 文件', '', 'file', {
          accept: '.zip',
          hint: '将 ' + label + ' 放在根目录。包与解压文件合计分别不超过 32 MiB，单文件最大 4 MiB。',
        }),
        progress,
      ],
      (p, m) => uploadBundle(p.file, 'runtime', m.dialog, progress, (ref) => apply('publish', { ref })),
      {
        submit: '确认发布',
        pending: '正在发布…',
        intro: tip('将替换整个项目并保留最近一版。请在本地打包依赖，移除隐藏文件、私钥和密码。', 'warn'),
      },
    );
  };
  show(
    '项目部署 · ' + x.name,
    stack(
      kv([
        ['运行镜像', x.image],
        ['入口文件', label],
        ['上个版本', result.previous ? '可回退' : '暂无'],
        ['端口', x.ports || '未发布'],
      ]),
      tip(
        '运行中的项目会短暂停止。启动后将检查首页 HTTP 响应，失败时自动恢复上一版代码。当前处于停止状态的实例会保持停止。',
      ),
      toolbar(
        b('发布 ZIP', upload, 'primary', 'upload'),
        b('编辑入口文件', edit),
        result.previous &&
          b('回退上一版', () =>
            confirmAction(
              '回退项目',
              '将切换到上个版本。运行中的容器会重启，当前文件保留为可回退版本。',
              () => apply('rollback', {}),
              { submit: '确认回退' },
            ),
          ),
        !!websites(x).length && b('绑定网站', () => proxy(x)),
      ),
    ),
  );
}
async function market(runtime = false) {
  const x = await api('apps.list', { force: true });
  const apps = runtime ? x.catalog.filter((a) => a.category === '运行环境') : x.catalog;
  const root = D('stack'),
    body = D('stack');
  const search = E('input', { type: 'search', placeholder: '搜索应用', 'aria-label': '搜索应用' });
  const selected = C.params.category === '已安装';
  const catalogTabs = navTabs(
    [
      ['全部', '应用目录'],
      ['已安装', x.docker ? '已安装 ' + x.rows.length : '已安装'],
    ],
    selected ? '已安装' : '全部',
    (category) => go('apps', { category }),
  );
  const cat = select(
    ['全部', ...new Set(apps.map((a) => a.category))],
    selected ? '全部' : C.params.category || '全部',
    (value) => {
      C.params.category = value;
      C.remember?.();
      paint();
    },
    '应用类别',
  );
  cat.hidden = selected && !runtime;
  const open = (a) => (x.docker ? install(a) : show('启用 Docker 管理', blocked('docker', x.error)));
  const paint = () => {
    const match = (a) =>
      [a.title, a.key, a.name, a.image].some((v) => v?.toLowerCase().includes(search.value.toLowerCase()));
    const filtered = apps.filter((a) => match(a) && ['全部', '已安装', a.category].includes(cat.value));
    const installed = x.rows.filter((r) => (!runtime || r.role === 'runtime') && match(r));
    body.replaceChildren();
    if (runtime || selected) {
      body.append(
        table(
          [
            ['名称', 'name'],
            ['镜像', 'image'],
            ['状态', (a) => stateOf(a.state)],
            ['端口', 'ports'],
            ['操作', (a) => containerTools(a, true)],
          ],
          installed,
          { simple: true, empty: runtime ? '暂无运行环境' : '暂无已安装应用' },
        ),
      );
    }
    if (runtime || !selected) {
      const grid = D(
        'app-grid',
        filtered.map((a) =>
          E(
            'section',
            'pane',
            D('app-line', appIcon(a.key), D('app-title', strong(a.title), small(a.about))),
            split(
              code(a.image),
              b(x.docker ? '安装' : '了解配置', () => open(a), 'secondary compact'),
            ),
          ),
        ),
      );
      body.append(filtered.length ? grid : empty('未找到应用', '换个关键词或类别。'));
    }
  };
  search.oninput = paint;
  paint();
  root.append(
    ...(!runtime ? [catalogTabs] : []),
    toolbar(cat, D('search', icon('search', 16), search)),
    ...(!x.docker ? [tip(x.error || 'Docker 未启用，可以查看应用目录。')] : []),
    body,
  );
  if (C.params.app) {
    const a = apps.find((t) => t.key === C.params.app);
    delete C.params.app;
    if (a) queueMicrotask(() => Promise.resolve(open(a)).catch((e) => toast(e.message, 'error')));
  }
  return root;
}
export async function render(route) {
  if (route === 'apps') return market();
  if (route === 'runtime') return stack(webTabs('runtime'), await market(true));
  const tab = C.params.tab || 'overview',
    root = stack(navTabs(tabs, tab, (k) => jump(k)));
  try {
    root.append(
      await {
        overview,
        containers,
        compose,
        images,
        networks,
        volumes,
        registries,
        stacks: () => templatesPage(true),
        config,
      }[tab](),
    );
  } catch (e) {
    root.append(failed(e));
  }
  return root;
}
