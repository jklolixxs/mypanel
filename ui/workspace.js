import {
  C,
  $,
  E,
  D,
  S,
  small,
  strong,
  row,
  stack,
  split,
  stamp,
  time,
  icon,
  b,
  ib,
  link,
  go,
  reload,
  tip,
  empty,
  waiting,
  api,
  show,
  modal,
  check,
  change,
  failed,
  actions,
} from './common.js';
const nav = [
  ['home', '概览', 'layout-dashboard'],
  ['apps', '应用商店', 'blocks'],
  [
    'web',
    '网站',
    'globe',
    [
      ['sites', '网站'],
      ['certs', '证书'],
      ['xray', 'Xray 联动'],
      ['dns', 'DNS 管理'],
      ['templates', '模板'],
      ['runtime', '运行环境'],
    ],
  ],
  ['database', '数据库', 'database'],
  ['docker', '容器', 'container'],
  ['vm', '虚拟机', 'monitor'],
  [
    'system',
    '系统',
    'server',
    [
      ['files', '文件'],
      ['monitor', '监控'],
      ['firewall', '防火墙'],
      ['process', '进程管理'],
      ['ssh', 'SSH 管理'],
      ['disks', '磁盘管理'],
      ['network', '网络管理'],
    ],
  ],
  ['terminal', '终端', 'square-terminal'],
  ['tasks', '计划任务', 'calendar-clock'],
  ['tools', '工具箱', 'wrench'],
  [
    'advanced',
    '高级功能',
    'layers-3',
    [
      ['waf', '网站防护'],
      ['nodes', '多机管理'],
      ['reports', '运维报表'],
      ['analytics', '网站监控'],
      ['sync', '资源同步'],
      ['integrity', '网站防篡改'],
      ['ha', '应用高可用'],
      ['appearance', '界面设置'],
    ],
  ],
  ['logs', '日志审计', 'scroll-text'],
  ['settings', '面板设置', 'settings'],
];
const routes = nav.flatMap(([key, label, sym, items]) =>
  items
    ? items.map(([id, title]) => ({ id, title, parent: key, group: label, sym }))
    : [{ id: key, title: label, sym }],
);
let root, side, main, body, header, notice, warning, opened, controller, observer, logoutPending, visible;
const find = (k) => routes.find((r) => r.id === k) || routes[0];
const choose = () => {
  const route = location.hash.slice(1);
  return find(route).id;
};
function theme() {
  const s = C.session.settings;
  const dark =
    s.theme === 'dark' || (s.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.accent = s.accent || 'blue';
  window.dispatchEvent(new Event('mypanel-theme'));
}
function navigation() {
  const sc = D('side-scroll');
  for (const [key, label, sym, items] of nav) {
    const expand = opened === key,
      active = key === C.route || key === find(C.route).parent;
    const btn = E(
      'button',
      {
        class: 'nav-item' + (active ? ' active' : '') + (items ? ' group-toggle' : ''),
        'data-route': key,
        'aria-expanded': items ? String(expand) : null,
        'aria-current': !items && active ? 'page' : null,
        type: 'button',
      },
      icon(sym, 18),
      S('', label),
      items && icon(expand ? 'chevron-down' : 'chevron-right', 15),
    );
    btn.onclick = () => {
      if (items) {
        opened = expand ? null : key;
        navigation();
        side.querySelector('[data-route="' + key + '"]')?.focus({ preventScroll: true });
      } else if (key === C.route && key === 'terminal') toggle(false);
      else go(key);
    };
    sc.append(btn);
    if (items && expand) {
      const subgroup = D('subnav');
      for (const [k, t] of items)
        subgroup.append(
          E(
            'button',
            {
              class: 'nav-item subitem' + (k === C.route ? ' active' : ''),
              'data-route': k,
              'aria-current': k === C.route ? 'page' : null,
              type: 'button',
              onclick: () => go(k),
            },
            t,
          ),
        );
      sc.append(subgroup);
    }
  }
  const old = side.querySelector('.side-scroll')?.scrollTop || 0;
  side.replaceChildren(
    D(
      'side-brand',
      E('img', { src: './mark.svg', alt: '', width: 34, height: 34 }),
      S('', C.session.settings.alias),
      ib('x', '收起菜单', () => toggle(false), 'close-menu'),
    ),
    sc,
    D(
      'side-foot',
      b('安全与会话', () => go('settings', { tab: 'security' }), '', 'shield-check'),
      b('退出登录', logout, '', 'log-out'),
    ),
  );
  sc.scrollTop = old;
  const current = sc.querySelector('[aria-current=page]');
  if (current && current.offsetTop + current.offsetHeight > sc.offsetTop + sc.scrollTop + sc.clientHeight)
    sc.scrollTop = current.offsetTop - sc.offsetTop - sc.clientHeight + 60;
}
function toggle(show) {
  root.classList.toggle('open', show);
  main.inert = show;
  side.inert = !show && matchMedia('(max-width: 850px)').matches;
  $('.shade').hidden = !show;
  if (show) side.querySelector('.nav-item')?.focus();
}
async function logout() {
  if (logoutPending) return;
  logoutPending = true;
  try {
    await C.logout();
  } catch {
    if (C.session)
      warning.replaceChildren(
        tip(row('退出未成功，当前会话可能仍然有效。', b('重试退出', logout, 'secondary')), 'error'),
      );
  } finally {
    logoutPending = false;
  }
}
function flagAlerts(n) {
  C.session.unread = n;
  const button = $('.top-actions .alerts');
  if (!button) return;
  button.classList.toggle('has-alert', n > 0);
  button.title = n ? '当前告警，未确认 ' + n + ' 条' : '当前告警';
}
function showAlerts() {
  return api('alerts.list', { refresh: true }).then(({ rows, unread }) => {
    flagAlerts(unread);
    const alerts = rows.filter((x) => !x.resolved);
    const m = show(
      '当前告警',
      alerts.length
        ? stack(
            alerts.map((r) =>
              tip(
                split(
                  stack(
                    strong(r.topic + (r.ack ? ' · 已确认' : '')),
                    S('', r.detail),
                    small(stamp(r.started) + ' 开始'),
                  ),
                  link('查看', () => {
                    m.close();
                    r.link === 'security' ? go('settings', { tab: 'security' }) : go(r.link);
                  }),
                ),
                r.ack ? 'info' : 'warn',
              ),
            ),
          )
        : empty('当前没有告警', '可在面板设置中调整告警阈值。', null, 'circle-check'),
    );
    m.foot.prepend(
      b(
        '告警记录与设置',
        () => {
          m.close();
          go('settings', { tab: 'alerts' });
        },
        'secondary',
      ),
    );
  });
}
function guide() {
  let hidden = false;
  try {
    hidden = localStorage.getItem('mp-welcome-v2') === '1';
  } catch {}
  notice.replaceChildren();
  if (hidden || C.route !== 'home') return;
  const close = () => {
    notice.replaceChildren();
    try {
      localStorage.setItem('mp-welcome-v2', '1');
    } catch {}
  };
  notice.append(
    tip(
      split(
        row(
          strong('首次使用'),
          S('', '请核对证书指纹，并限制管理端口的访问来源。'),
          link('安全与会话', () => go('settings', { tab: 'security' })),
        ),
        ib('x', '知道了', close),
      ),
    ),
  );
}
export const updateSettings = (next) => {
  C.session.settings = next;
  theme();
  navigation();
};

// The menu and the latest authorized inventories are searched in memory.
// Keystrokes and result labels are never sent as query parameters or saved.
function quickFind() {
  if (!C.session || document.querySelector('dialog[open]')) return;
  const cancel = new AbortController(),
    version = C.version;
  const keyHint = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  const input = E('input', {
    type: 'search',
    class: 'find-input',
    autocomplete: 'off',
    spellcheck: false,
    maxLength: 120,
    placeholder: '输入功能、网站、容器或数据库名称',
    role: 'combobox',
    'aria-label': '查找功能或资源',
    'aria-autocomplete': 'list',
    'aria-expanded': 'true',
    'aria-controls': 'mp-find',
  });
  const list = E('div', { class: 'find-results', role: 'listbox', id: 'mp-find', 'aria-label': '查找结果' });
  const summary = E('small', { role: 'status', 'aria-live': 'polite' });
  const m = modal(
    '快速查找',
    stack(input, list, summary, C.terminalBusy && tip('前往其他页面会断开当前 SSH 终端。', 'warn')),
    { onClose: () => cancel.abort() },
  );
  m.dialog.classList.add('finder');
  m.foot.append(small(keyHint + ' 打开　↑ ↓ 选择　Enter 前往　Esc 关闭'));
  const active = () => m.dialog.open && C.version === version && !!C.session;
  const options = [];
  function add(route, title, label, params = {}, extra = '', key = '') {
    const to = find(route);
    options.push({
      route,
      title,
      label,
      params,
      icon: to.sym,
      key: route + '-' + (key || options.length),
      search: (title + ' ' + label + ' ' + route + ' ' + extra).toLowerCase(),
    });
  }
  const hints = {
    home: '首页 系统信息 负载 备忘录 监测',
    apps: '应用商店 WordPress 安装',
    sites: '建站 反代 反向代理 重定向 静态 Caddy',
    xray: 'OpenResty REALITY Vision XHTTP 联动 配置 回滚 启停 日志',
    certs: 'SSL TLS HTTPS PEM 自签 续期',
    dns: '解析 记录 Cloudflare',
    runtime: 'Node.js Python PHP',
    vm: '虚拟化 libvirt KVM',
    files: '网站目录 文件管理 上传 ZIP 回收站',
    monitor: '网卡 CPU 磁盘 IO 内存 流量',
    process: '进程管理 PID',
    firewall: '端口 规则 UFW',
    terminal: '主机 SSH Shell',
    tools: '时区 NTP 系统服务 格式转换 清理',
    nodes: 'SSH 连接簿',
    sync: 'SFTP',
    analytics: '访问统计 流量 延迟',
    tasks: '计划任务 定时备份 定时执行',
    ha: '负载均衡 上游',
    logs: '审计 日志 登录记录',
  };
  for (const r of routes) add(r.id, r.title, r.group || '导航', {}, hints[r.id] || '');
  for (const [engine, title] of [
    ['mysql', 'MySQL'],
    ['postgres', 'PostgreSQL'],
    ['redis', 'Redis'],
    ['mongo', 'MongoDB'],
  ])
    add('database', title, '数据库', { engine }, engine);
  for (const [tab, title] of [
    ['containers', '容器列表'],
    ['compose', '编排'],
    ['images', '镜像'],
    ['networks', '容器网络'],
    ['volumes', '存储卷'],
    ['registries', '镜像仓库'],
    ['stacks', '编排模板'],
    ['config', '容器配置'],
  ])
    add('docker', title, 'Docker', { tab }, tab);
  for (const [tab, title, keywords] of [
    ['security', '安全与会话', '两步验证 动态码 TOTP 退出其他设备'],
    ['alerts', '告警', '阈值 提醒'],
    ['snapshots', '网站快照', '恢复 备份'],
  ])
    add('settings', title, '面板设置', { tab }, keywords);
  add('analytics', '可用性监测', '网站监控', { tab: 'availability' }, '网站检查 本机检查');
  add('apps', '已安装应用', '应用商店', { category: '已安装' });
  add('tasks', '执行记录', '计划任务', { tab: 'history' });
  let index = 0,
    visible = [],
    touched = false,
    loading = true;
  const missed = [];
  function chooseAt(next) {
    if (!visible.length) return;
    list.children[index]?.setAttribute('aria-selected', 'false');
    index = (next + visible.length) % visible.length;
    const item = list.children[index];
    item.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', item.id);
    item.scrollIntoView({ block: 'nearest' });
  }
  function open(item) {
    if (!item || !active()) return;
    m.close();
    go(item.route, item.params);
  }
  function paint() {
    if (!active()) return;
    const old = touched && visible[index]?.key;
    const query = input.value.trim().toLowerCase(),
      terms = query.split(/\s+/);
    const rank = (x) =>
      x.title.toLowerCase() === query
        ? 0
        : x.title.toLowerCase().startsWith(query)
          ? 1
          : x.search.startsWith(query)
            ? 2
            : 3;
    const matches = query
      ? options
          .filter((x) => terms.every((term) => x.search.includes(term)))
          .sort((a, b) => rank(a) - rank(b))
      : options;
    visible = matches.slice(0, 80);
    index = Math.max(
      0,
      visible.findIndex((x) => x.key === old),
    );
    input.removeAttribute('aria-activedescendant');
    list.replaceChildren(
      ...visible.map((x, i) =>
        E(
          'div',
          {
            class: 'find-entry',
            role: 'option',
            id: 'mp-find-' + i,
            'aria-selected': 'false',
            onclick: () => open(x),
            onmousedown: (e) => e.preventDefault(),
          },
          icon(x.icon, 17),
          D('find-name', strong(x.title), small(x.label)),
          icon('arrow-right', 15),
        ),
      ),
    );
    if (visible.length) chooseAt(index);
    else
      list.append(
        empty(loading ? '正在查找资源…' : '没有匹配结果', loading ? '' : '可尝试域名、实例名或功能关键词。'),
      );
    summary.textContent =
      (matches.length > 80
        ? '匹配 ' + matches.length + ' 项，显示前 80 项'
        : '共 ' + matches.length + ' 项') +
      (loading ? ' · 正在读取资源…' : '') +
      (missed.length ? ' · 暂时无法读取' + missed.join('、') : '');
  }
  input.addEventListener('input', () => {
    touched = false;
    index = 0;
    paint();
  });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      m.close();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      touched = true;
      chooseAt(index + (e.key === 'ArrowUp' ? -1 : 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      open(visible[index]);
    }
  });
  input.focus();
  paint();
  const read = (op) => api(op, {}, true, cancel.signal);
  const sites = async () => {
    try {
      const data = await read('sites.list');
      if (!active()) return;
      for (const s of data.rows)
        add('sites', s.name, '网站 · ' + s.domains.join('、'), { inspect: s.id }, String(s.port), s.id);
    } catch {
      missed.push('网站');
    }
    paint();
  };
  const containers = async () => {
    try {
      const state = await read('settings.read');
      if (!state.caps?.docker || !active()) return;
      const data = await read('docker.containers');
      if (!active()) return;
      for (const x of data) {
        if (x.role === 'db' && ['mysql', 'postgres', 'mongo', 'redis'].includes(x.app))
          add('database', x.name, '数据库 · ' + x.app, { engine: x.app, container: x.id }, x.image, x.id);
        add(
          'docker',
          x.name,
          '容器 · ' + x.image,
          { tab: 'containers', id: x.id },
          x.id + ' ' + x.ports,
          x.id,
        );
      }
    } catch {
      missed.push('容器');
    }
  };
  Promise.allSettled([sites(), containers()]).then(() => {
    loading = false;
    paint();
  });
}

function top(route) {
  const h = E('h1', { tabIndex: -1 }, route.title);
  header.replaceChildren(
    ib('menu', '展开导航', () => toggle(true), 'hamburger'),
    D('crumb', route.group && small(route.group + ' /'), h),
    D(
      'top-actions',
      S('time-note', ''),
      b(
        [
          S('finder-label', '快速查找'),
          E('kbd', '', /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'),
        ],
        quickFind,
        'icon open-finder',
        'search',
        '快速查找',
      ),
      ib('refresh-cw', '刷新数据', () => (C.refresh ? C.refresh(true) : reload())),
      ib('bell', '当前告警', showAlerts, 'alerts'),
      ib('moon', '切换亮暗主题', async () => {
        const next = await api('settings.save', {
          theme: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark',
        });
        if (!C.session) return;
        updateSettings(next);
        if (['settings', 'appearance'].includes(C.route)) reload();
      }),
      b('管理员', () => go('settings', { tab: 'security' }), 'profile', 'user-round'),
      ib('log-out', '退出登录', logout),
    ),
  );
  flagAlerts(C.session.unread || 0);
  document.title = route.title + ' · ' + C.session.settings.alias;
}
function dispose() {
  ++C.version;
  C.refresh = null;
  for (const fn of C.disposers.splice(0)) {
    try {
      fn();
    } catch {}
  }
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
}
async function render() {
  dispose();
  const serial = C.version,
    route = find(C.route),
    page = D('page-body');
  theme();
  opened = route.parent || null;
  navigation();
  top(route);
  guide();
  toggle(false);
  body.replaceChildren(page);
  page.append(waiting('正在加载' + route.title + '…'));
  const modules = {
    home: 'dashboard',
    monitor: 'dashboard',
    sites: 'sites',
    xray: 'xray',
    certs: 'sites',
    dns: 'sites',
    templates: 'sites',
    runtime: 'docker',
    docker: 'docker',
    apps: 'docker',
    database: 'database',
    terminal: 'terminal',
    vm: 'system',
    files: 'system',
    process: 'system',
    disks: 'system',
    network: 'system',
    firewall: 'system',
    ssh: 'system',
  };
  try {
    const view = await import('./' + (modules[route.id] || 'extras') + '.js');
    if (serial !== C.version) return;
    const result = await view.render(route.id, page);
    if (serial !== C.version) return;
    if (result) page.replaceChildren(result);
    const tab = page.querySelector('.tabs [aria-current="page"]');
    if (tab && tab.parentElement.scrollWidth > tab.parentElement.clientWidth) {
      const bar = tab.parentElement;
      bar.scrollLeft +=
        tab.getBoundingClientRect().left -
        bar.getBoundingClientRect().left -
        (bar.clientWidth - tab.offsetWidth) / 2;
    }
    remember();
    page.setAttribute('data-ready', route.id);
  } catch (e) {
    if (serial === C.version && C.session && e.name !== 'AbortError') {
      page.replaceChildren(failed(e));
      page.setAttribute('data-error', route.id);
    }
  }
}
// Keep navigation data only in this signed-in tab. Never persist form values, SSH
// targets, file names, credentials or action parameters in URLs or history.state.
const positions = new Map();
const savedFields = {
  files: ['path'],
  database: ['engine', 'id', 'container'],
  docker: ['tab', 'filter', 'name', 'id'],
  settings: ['tab'],
  tasks: ['tab'],
  vm: ['tab'],
  tools: ['tab'],
  logs: ['tab', 'scope', 'id'],
  analytics: ['tab', 'minutes', 'id'],
  monitor: ['mode', 'device'],
  apps: ['category'],
  runtime: ['category'],
};
let locationSerial = 0;
function position(route, params) {
  const out = {};
  for (const k of savedFields[route] || []) {
    const value = params[k];
    if ((typeof value === 'string' && value.length <= 2048) || typeof value === 'number') out[k] = value;
  }
  return { route, params: out };
}
function remember() {
  const token = history.state?.mp;
  if (!C.session || !token || !positions.has(token)) return;
  positions.set(token, position(C.route, C.params));
}
function visit(route, params = {}, push = true) {
  route = find(route).id;
  if (push && C.route === 'terminal' && route === 'terminal' && C.terminalBusy) {
    toggle(false);
    return;
  }
  const entry = position(route, params),
    previous = positions.get(history.state?.mp);
  if (push || !previous || previous.route !== route) {
    const changed = JSON.stringify(entry) !== JSON.stringify(previous);
    const token = ++locationSerial;
    positions.set(token, entry);
    if (positions.size > 300) positions.delete(positions.keys().next().value);
    const hash = push ? '#' + route : location.href;
    const method = push && changed ? 'pushState' : 'replaceState';
    history[method]({ mp: token }, '', hash);
  }
  C.route = route;
  C.params = { ...params };
  window.scrollTo(0, 0);
  render();
}
export function stop() {
  controller?.abort();
  observer?.disconnect();
  controller = null;
  dispose();
  positions.clear();
  C.session = null;
  C.store = {};
  C.cache = {};
  C.params = {};
  C.state = {};
  $('#notices').replaceChildren();
  document.documentElement.removeAttribute('data-accent');
}
export function start({ request, session, end, logout }) {
  if (C.session) stop();
  Object.assign(C, { request, session, end, logout, go: visit, reload: render, remember });
  controller = new AbortController();
  const signal = controller.signal;
  root = $('#console');
  root.className = 'workspace';
  side = E('aside', { class: 'side', 'aria-label': '主导航' });
  header = E('header', 'topbar');
  notice = D('first-note');
  warning = E('div', { class: 'exit-warning', role: 'alert' });
  body = D('current-page');
  main = E('main', 'main', header, D('page', warning, notice, body));
  root.replaceChildren(
    side,
    E('button', {
      class: 'shade',
      hidden: true,
      type: 'button',
      'aria-label': '关闭菜单',
      onclick: () => toggle(false),
    }),
    main,
  );
  window.addEventListener(
    'popstate',
    (event) => {
      const saved = positions.get(event.state?.mp);
      const route = choose();
      visit(route, saved?.route === route ? saved.params : {}, false);
    },
    { signal },
  );
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && root.classList.contains('open')) toggle(false);
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        !e.isComposing &&
        e.key.toLowerCase() === 'k' &&
        !e.defaultPrevented &&
        !C.terminalBusy &&
        !document.querySelector('dialog[open]') &&
        !e.target.closest?.('input,select,textarea,[contenteditable="true"]')
      ) {
        e.preventDefault();
        if (root.classList.contains('open')) toggle(false);
        quickFind();
      }
    },
    { signal },
  );
  const media = matchMedia('(max-width: 850px)');
  media.addEventListener('change', () => toggle(false), { signal });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', theme, { signal });
  let last = Date.now();
  const keep = async () => {
    if (Date.now() - last < 45000) return;
    last = Date.now();
    try {
      await request('session');
    } catch {}
  };
  for (const event of ['pointerdown', 'keydown'])
    window.addEventListener(event, keep, { signal, passive: true });
  const timer = setInterval(async () => {
    if (!C.session) return;
    try {
      const data = await request('session', undefined, true);
      if (C.session) flagAlerts(data.unread || 0);
    } catch {}
  }, 30000);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  visit(choose(), {}, false);
}
