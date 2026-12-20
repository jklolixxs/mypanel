import {
  C,
  $,
  E,
  D,
  S,
  small,
  strong,
  code,
  row,
  stack,
  split,
  kv,
  stamp,
  time,
  duration,
  bytes,
  b,
  ib,
  link,
  go,
  reload,
  pane,
  status,
  tip,
  empty,
  toast,
  api,
  select,
  show,
  field,
  opt,
  check,
  area,
  optional,
  form,
  confirmAction,
  change,
  remove,
  failed,
  download,
  csv,
  copy,
  actions,
  toolbar,
  navTabs,
  table,
  chartNumber,
  uploadBundle,
  verifiedDownload,
  pass,
  otpField,
} from './common.js';
import { sshFields, authFields } from './terminal.js';
import { siteForm } from './sites.js';
import { sitePlot } from './dashboard.js';
import { updateSettings } from './workspace.js';
const routeTab = (route, tab) => go(route, { tab });
export async function nodes() {
  const { rows, local } = await api('hosts.list');
  const edit = (x = {}) =>
    form(
      x.id ? '编辑主机' : '添加主机',
      [field('name', '名称', x.name), ...sshFields(x, local)],
      (p) => change('hosts.save', { ...p, id: x.id }, '主机已保存'),
      { intro: '保存服务器的连接信息和主机指纹。SSH 私钥和密码仅在连接时输入。' },
    );
  return stack(
    table(
      [
        ['名称', 'name'],
        ['地址', 'host'],
        ['端口', 'port'],
        ['用户', 'username'],
        [
          '操作',
          (x) =>
            actions(
              link('连接终端', () => go('terminal', { item: x })),
              link('同步文件', () => go('sync', { id: x.id })),
              link('编辑', () => edit(x)),
              link(
                '移除',
                () => remove('移除主机', '不会更改远端主机。', 'hosts.delete', { id: x.id }),
                'danger',
              ),
            ),
        ],
      ],
      rows,
      {
        tools: b('添加主机', () => edit(), 'primary', 'plus'),
        empty: '还没有 SSH 主机',
        hint: '添加主机后可从终端选择并连接。',
      },
    ),
    pane(
      '本机公钥指纹',
      local.length ? kv(local.map((x) => [x.type, code(x.value)])) : small('本机 SSH 公钥不可用。'),
    ),
  );
}
function taskRef({ id, kind, target, database, enabled }) {
  return id ? { id, expected: { kind, target, database, enabled } } : {};
}
function taskTarget(x, full = false) {
  if (x.kind === 'report') return '本机';
  if (!x.target) return '—';
  const id = full ? x.target : x.target.slice(0, 12);
  let name = x.targetName || '';
  if (x.targetStatus === 'missing') name = '目标已失效';
  if (x.targetStatus === 'unavailable') name = '暂时无法核对';
  const ref = !name ? id : full || !x.targetName || x.kind === 'restart' ? name + '（' + id + '）' : name;
  return x.kind === 'database' ? ref + ' / ' + x.database : ref;
}
async function tasks() {
  const active = C.params.tab || 'list',
    nav = navTabs(
      [
        ['list', '计划任务'],
        ['history', '执行记录'],
        ['catalog', '任务类型'],
      ],
      active,
      (k) => routeTab('tasks', k),
    );
  const { rows, types, zone } = await api('tasks.list');
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const serverTime = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    dateStyle: 'short',
    timeStyle: 'short',
    hourCycle: 'h23',
  });
  const sameZone = localZone === serverTime.resolvedOptions().timeZone;
  const executionTime = (at, ok) => {
    if (!at) return '—';
    const value = serverTime.format(at);
    const local = stamp(at);
    return D(
      '',
      D('', ok === undefined ? value : status(value, ok ? 'ok' : 'error')),
      !sameZone && small('浏览器 ' + (local.slice(0, 10) === value.slice(0, 10) ? local.slice(11) : local)),
    );
  };
  async function edit(x = {}) {
    const version = C.version;
    const [info, databases, containers] = await Promise.all([
      api('sites.list').catch(() => null),
      api('docker.db.list').catch(() => null),
      api('docker.containers').catch(() => null),
    ]);
    if (C.version !== version || !C.session) return;
    const sites = info?.rows.map((x) => [x.id, x.name]);
    const staticSites = info?.rows.filter((v) => v.type === 'static').map((x) => [x.id, x.name]);
    const choices = {
      integrity: staticSites,
      snapshot: staticSites,
      check: sites,
      database: databases?.rows.filter((v) => v.state !== 'missing').map((x) => [x.id, x.name]),
      restart: containers?.map((x) => [x.id, x.name + '（' + x.id.slice(0, 12) + '）']),
      report: [],
    };
    const period = x.cycle || 'daily';
    let kind, target;
    form(
      x.id ? '修改计划任务' : '创建计划任务',
      [
        field('name', '任务名称', x.name),
        opt('kind', '任务类型', Object.entries(types), x.kind || 'report'),
        opt('target', '执行目标', [['', '请先创建可用的目标资源']], x.target || '', {
          when: (s) => s.kind !== 'report',
        }),
        field('database', '数据库名称或 Redis 逻辑库编号', x.database || '', 'text', {
          when: (s) => s.kind === 'database',
        }),
        opt(
          'cycle',
          '执行周期',
          [
            ['interval', '间隔执行'],
            ['daily', '每天'],
            ['weekly', '每周'],
          ],
          period,
        ),
        field('every', '间隔（分钟）', x.every || 30, 'number', {
          min: 5,
          max: 43200,
          when: (s) => s.cycle === 'interval',
        }),
        opt(
          'day',
          '星期',
          Array.from('日一二三四五六', (v, i) => [i, '周' + v]),
          x.day ?? 1,
          { when: (s) => s.cycle === 'weekly' },
        ),
        field('time', '服务器执行时间（' + zone + '）', x.time || '03:00', 'time', {
          when: (s) => s.cycle !== 'interval',
        }),
        field('keep', '保留最近几份备份', x.keep || 7, 'number', {
          min: 1,
          max: 90,
          when: (s) => ['database', 'snapshot'].includes(s.kind),
        }),
        field('group', '分组', x.group || '默认分组'),
      ],
      (p) => change('tasks.save', { ...p, ...taskRef(x) }, '任务已保存', () => go('tasks')),
      {
        intro: '由面板进程按服务器时区执行。停止面板会暂停调度。',
        changed: (values, inputs) => {
          if (kind === values.kind) {
            if (kind === 'database' && target !== values.target) {
              target = values.target;
              inputs.database.value = target === x.target ? x.database || '' : '';
            }
            return;
          }
          kind = values.kind;
          const list = choices[kind];
          const current = x.kind === kind && x.target;
          const selected = current && list?.some(([v]) => v === current) ? current : '';
          let hint = list?.length ? '请选择执行目标' : '请先创建相应的资源';
          if (current && !selected) hint = '原目标已失效，请重新选择';
          if (!list) hint = '无法读取目标，请检查服务并重试';
          inputs.target.replaceChildren(
            E('option', { value: '', disabled: true }, hint),
            ...(list || []).map(([v, t]) => E('option', { value: v }, t)),
          );
          inputs.target.value = selected;
          target = selected;
          if (kind === 'database') inputs.database.value = selected ? x.database || '' : '';
        },
      },
    );
  }
  const focused = rows.find((t) => t.id === C.params.focus);
  if (focused) {
    delete C.params.focus;
    queueMicrotask(() => edit(focused).catch((e) => toast(e.message, 'error')));
  }
  if (active === 'catalog')
    return stack(
      nav,
      pane(
        '可执行的任务',
        table(
          [
            ['类型', 'name'],
            ['操作', (r) => link('创建此任务', () => edit({ kind: r.kind }))],
          ],
          Object.entries(types).map(([kind, name]) => ({ kind, name })),
          { simple: true },
        ),
      ),
      tip('只调度下列管理操作，不在 Web 服务中执行任意主机脚本。'),
    );
  if (active === 'history') return stack(nav, await taskLogs());
  const importTasks = () =>
    form(
      '导入任务',
      [field('file', 'JSON 文件', '', 'file', { accept: '.json' })],
      async (p) => {
        if (p.file.size > 300000) throw Error('任务文件过大。');
        const items = JSON.parse(await p.file.text());
        return change('tasks.import', { items }, '已导入，任务默认停用');
      },
      { intro: '仅导入同一服务器导出的任务定义。检查执行目标后再启用。' },
    );
  return stack(
    nav,
    table(
      [
        ['任务名称', 'name'],
        ['类型', (x) => types[x.kind]],
        [
          '执行目标',
          (x) =>
            E(
              'span',
              { class: x.targetStatus === 'ready' ? '' : 'warn', title: taskTarget(x, true) },
              taskTarget(x),
            ),
        ],
        ['分组', 'group'],
        ['状态', (x) => status(x.running ? '执行中' : x.enabled ? '已启用' : '停用', x.enabled ? 'ok' : '')],
        [
          '周期（服务器）',
          (x) =>
            x.cycle === 'interval'
              ? '每 ' + x.every + ' 分钟'
              : (x.cycle === 'daily' ? '每天' : '周' + '日一二三四五六'[x.day]) + ' ' + x.time,
        ],
        ['下次执行', (x) => (x.enabled ? executionTime(x.next) : '—'), 'next'],
        ['上次执行', (x) => (x.last ? executionTime(x.last.at, x.last.ok) : '—')],
        [
          '操作',
          (x) =>
            actions(
              x.targetStatus === 'ready' &&
                link('执行', () =>
                  confirmAction(
                    '立即执行',
                    kv([
                      ['任务', x.name],
                      ['操作', types[x.kind]],
                      ['执行目标', taskTarget(x, true)],
                    ]),
                    () => change('tasks.run', taskRef(x), '任务执行完成'),
                  ),
                ),
              link('报告', async () => show('执行记录', await taskLogs(x.id), 'large')),
              link('编辑', () => edit(x)),
              (x.enabled || x.targetStatus === 'ready') &&
                link(x.enabled ? '停用' : '启用', () => change('tasks.toggle', taskRef(x), '状态已更新')),
              link(
                '删除',
                () => remove('删除计划任务', '保留此前生成的备份。', 'tasks.delete', taskRef(x), x.name),
                'danger',
              ),
            ),
        ],
      ],
      rows,
      {
        tools: toolbar(
          b('创建任务', () => edit(), 'primary', 'plus'),
          b('导入', importTasks, '', 'upload'),
          b('导出', () => download('mypanel-tasks.json', JSON.stringify(rows, null, 2)), '', 'download'),
          small('服务器时间 ' + zone + (sameZone ? '（与浏览器一致）' : ' · 浏览器时间 ' + localZone)),
        ),
        empty: '尚无计划任务',
        hint: '定时备份网站与数据库，或按周期检查服务状态。',
      },
    ),
  );
}
async function taskLogs(id) {
  const rows = await api('tasks.logs', { id });
  return table(
    [
      [
        '浏览器时间（' + Intl.DateTimeFormat().resolvedOptions().timeZone + '）',
        (x) => stamp(x.at, true),
        'at',
      ],
      ['名称', 'name'],
      ['执行目标', (x) => E('span', { title: taskTarget(x, true) }, taskTarget(x))],
      ['方式', (x) => (x.manual ? '手动' : '定时')],
      ['结果', (x) => status(x.ok ? '成功' : '失败', x.ok ? 'ok' : 'error')],
      ['耗时', (x) => x.ms + ' ms'],
      ['说明', 'detail'],
    ],
    rows,
    { empty: '暂无执行记录' },
  );
}
async function tools() {
  const active = C.params.tab || 'basic';
  const nav = navTabs(
    [
      ['basic', '快速设置'],
      ['services', '系统服务'],
      ['clean', '清理'],
      ['convert', '格式转换'],
      ['hash', '摘要计算'],
    ],
    active,
    (k) => routeTab('tools', k),
  );
  const root = stack(nav);
  try {
    if (active === 'basic') {
      const info = await api('host.system.info');
      root.append(
        pane(
          '主机配置',
          kv([
            [
              '主机名',
              split(
                info.hostname,
                link('设置', () =>
                  form('设置主机名', [field('name', '主机名称', info.hostname)], (p) =>
                    change('host.system.hostname', p, '主机名称已更新'),
                  ),
                ),
              ),
            ],
            [
              '时区',
              split(
                info.zone,
                link('设置', () =>
                  form('系统时区', [field('zone', 'IANA 时区', info.zone || 'Asia/Shanghai')], (p) =>
                    change('host.system.zone', p, '系统时区已修改'),
                  ),
                ),
              ),
            ],
            ['服务器时间', stamp(info.time, true)],
            [
              'NTP 同步',
              split(
                info.ntp === 'yes' ? '已同步' : '未同步',
                link('启用同步', () =>
                  confirmAction('启用时间同步', '变更主机的 NTP 配置。', () =>
                    change('host.system.ntp', {}, '已请求同步'),
                  ),
                ),
              ),
            ],
            ['DNS', link('查看网络配置', () => go('network'))],
          ]),
        ),
        pane('Hosts', E('pre', 'output', info.hosts)),
        pane('交换空间', E('pre', 'output', info.swap)),
      );
    } else if (active === 'services') {
      const rows = await api('host.service.list');
      const item = (s, action, title) =>
        link(title, () =>
          confirmAction(title + ' ' + s, '此操作会改变系统服务，可能导致短暂中断。', () =>
            change('host.service.' + action, { name: s }, '服务状态已更新'),
          ),
        );
      root.append(
        table(
          [
            ['服务', 'Id'],
            ['说明', 'Description'],
            ['状态', (r) => status(r.ActiveState, r.ActiveState === 'active' ? 'ok' : '')],
            ['开机状态', 'UnitFileState'],
            [
              '操作',
              (r) => {
                const name = r.Id.split('.')[0],
                  active = r.ActiveState === 'active';
                return actions(
                  link('日志', async () =>
                    show('服务日志', await api('host.service.logs', { name }), 'large'),
                  ),
                  !['sshd', 'ssh', 'ufw', 'docker', 'mypanel-web'].includes(name) && [
                    item(name, active ? 'stop' : 'start', active ? '停止' : '启动'),
                    item(name, 'restart', '重启'),
                    item(
                      name,
                      r.UnitFileState === 'enabled' ? 'disable' : 'enable',
                      r.UnitFileState === 'enabled' ? '禁用自启' : '开机自启',
                    ),
                  ],
                );
              },
            ],
          ],
          rows,
          {
            empty: '没有发现受支持的系统服务',
            hint: '支持已安装的 Nginx、数据库服务、进程守护、ClamAV、FTP 及 Fail2ban 等。',
          },
        ),
      );
    } else if (active === 'clean') {
      const trash = await api('files.trash'),
        count = trash.filter((x) => Date.now() - x.at > 7 * 86400000).length;
      root.append(
        pane(
          '回收站清理',
          stack(
            small('回收站共 ' + trash.length + ' 项，超过 7 天的有 ' + count + ' 项。'),
            toolbar(
              b(
                '清理过期项目',
                () =>
                  remove(
                    '清空过期项目',
                    '将永久删除回收站中超过 7 天的 ' + count + ' 项。',
                    'tools.clean',
                    {},
                    String(count),
                  ),
                'danger',
                'trash-2',
              ),
              b('文件管理', () => go('files')),
            ),
          ),
        ),
      );
    } else {
      const checksum = active === 'hash';
      const converter = select(
        [
          ['json', 'JSON 格式化'],
          ['encode', 'Base64 编码'],
          ['decode', 'Base64 解码'],
          ['url', 'URL 编码'],
          ['unurl', 'URL 解码'],
          ['time', 'Unix 时间戳转时间'],
        ],
        'json',
        null,
        '转换类型',
      );
      const source = E('textarea', {
          placeholder: '输入内容，勿填写密码或令牌',
          rows: 8,
          'aria-label': '待转换文本',
        }),
        out = E('pre', 'output');
      root.append(
        pane(
          checksum ? 'SHA-256 与 SHA-512' : '格式转换',
          stack(
            !checksum && converter,
            source,
            toolbar(
              b(
                checksum ? '计算摘要' : '转换',
                async () => {
                  const result = await api(checksum ? 'tools.checksum' : 'tools.convert', {
                    mode: converter.value,
                    content: source.value,
                  });
                  out.textContent = checksum ? JSON.stringify(result, null, 2) : result;
                },
                'primary',
              ),
              b('复制结果', () => copy(out.textContent)),
            ),
            out,
          ),
        ),
      );
    }
  } catch (e) {
    root.append(failed(e));
  }
  return root;
}
async function reports() {
  const [{ lines, alerts, at }, tasks, series] = await Promise.all([
    api('tools.report'),
    api('tasks.logs'),
    api('monitor.series', { range: 'day' }),
  ]);
  const values = [
    ['CPU', 'cpu'],
    ['内存', 'mem'],
    ['根分区', 'disk'],
    ['负载', 'load'],
  ].map(([name, key]) => {
    const samples = series.map((x) => x[key]).filter(Number.isFinite);
    return {
      name,
      count: samples.length,
      avg: samples.length ? chartNumber(samples.reduce((a, b) => a + b, 0) / samples.length) : '—',
      max: samples.length ? chartNumber(Math.max(...samples)) : '—',
    };
  });
  const recent = tasks.filter((x) => Date.now() - x.at < 86400000);
  const data = [
    ['项目', '采样点', '均值', '峰值'],
    ...values.map((x) => [x.name, x.count, x.avg, x.max]),
    ['近 24 小时任务', recent.length, '失败', recent.filter((t) => !t.ok).length],
  ];
  return stack(
    pane(
      '主机巡检',
      stack(
        row(lines.map((v) => strong(v))),
        small('采样于 ' + stamp(at, true)),
        alerts.length ? alerts.map((x) => tip(x.detail, 'warn')) : tip('当前未触发阈值。', 'success'),
      ),
    ),
    pane(
      '近 24 小时资源统计',
      table(
        [
          ['项目', 'name'],
          ['采样点', 'count'],
          ['均值', 'avg'],
          ['峰值', 'max'],
        ],
        values,
        { simple: true },
      ),
      b('导出 CSV', () => csv('mypanel-report', data), '', 'download'),
    ),
    pane(
      '近 24 小时任务',
      kv([
        ['记录数', recent.length],
        ['执行失败', recent.filter((t) => !t.ok).length],
      ]),
      link('查看记录', () => go('tasks', { tab: 'history' })),
    ),
  );
}
async function syncResources() {
  const [nodes, sites, history] = await Promise.all([api('hosts.list'), api('sites.list'), api('sync.list')]);
  const send = (push) => {
    if (!nodes.rows.length) return go('nodes');
    const options = nodes.rows.map((x) => [x.id, x.name + ' · ' + x.username + '@' + x.host]);
    const sources = sites.rows.filter((x) => x.type === 'static').map((x) => [x.id, x.name]);
    if (push && !sources.length) return go('sites');
    form(
      push ? '推送静态网站' : '从主机拉取目录',
      [
        opt('hostId', '已登记的主机', options, C.params.id || options[0][0]),
        push ? opt('site', '本机网站', sources, sources[0][0]) : field('name', '本机 uploads 下的新目录'),
        field('remote', push ? '远端主目录下的新目录' : '远端主目录下的来源目录', '', 'text', {
          hint: '仅填写一级目录名，例如 site-backup。使用小写字母、数字、横线或下划线。',
        }),
        ...authFields(),
      ],
      async (p) => {
        const result = await api(push ? 'sync.push' : 'sync.pull', p);
        toast('传输完成，共 ' + result.count + ' 个文件，' + bytes(result.size));
        reload();
      },
      {
        intro: tip(
          push
            ? '推送当前网站的全部公开文件。每个文件都会在远端读回核对，已有目录不会被覆盖。'
            : '按保存的指纹校验 SSH 主机。接收完成后请先核对文件内容，再决定是否发布。',
          'warn',
        ),
        submit: push ? '推送到新目录' : '拉取到新目录',
        pending: '正在传输…',
      },
    );
  };
  const intro = stack(
    small(
      '使用 SFTP 传送公开网站文件。主机指纹随连接信息保存，登录凭据每次输入。仅支持普通文件，跳过空目录，不接受隐藏文件和密钥文件。单文件不超过 4 MiB，共 32 MiB。',
    ),
    toolbar(
      nodes.rows.length
        ? [
            b('推送网站', () => send(true), 'primary', 'upload'),
            b('拉取目录', () => send(false), '', 'download'),
          ]
        : b('登记 SSH 主机', () => go('nodes'), 'primary', 'server'),
      b('查看接收目录', () => go('files', { path: 'uploads' }), '', 'folder-open'),
      b('本机快照', () => go('settings', { tab: 'snapshots' }), '', 'archive-restore'),
    ),
  );
  return stack(
    pane(
      '跨主机同步',
      intro,
      b('主机管理', () => go('nodes'), 'link'),
    ),
    table(
      [
        ['时间', (x) => stamp(x.at, true), 'at'],
        ['主机', 'node'],
        ['方向', (x) => (x.op === 'push' ? '推送' : '拉取')],
        ['本机目录', 'local'],
        ['远端目录', 'remote'],
        ['文件数', 'count'],
        ['大小', (x) => bytes(x.size), 'size'],
        ['结果', (x) => status(x.ok ? '完成' : '失败', x.ok ? 'ok' : 'error')],
        ['操作', (x) => (x.ok ? link('打开目录', () => go('files', { path: x.local })) : '—')],
      ],
      history,
      { tools: b('刷新', reload, '', 'refresh-cw'), empty: '还没有同步记录' },
    ),
  );
}

function analyticsTabs(selected) {
  return navTabs(
    [
      ['traffic', '访问统计'],
      ['availability', '可用性监测'],
    ],
    selected,
    (tab) => go('analytics', { tab, minutes: C.params.minutes, id: C.params.id }),
  );
}
async function availability(sites) {
  const { rows, at } = await api('tasks.availability');
  const seen = new Set(rows.map((t) => t.target));
  const available = sites.filter((s) => s.active && !seen.has(s.id));
  const filter = sites.find((s) => s.id === C.params.id);
  const visible = filter ? rows.filter((t) => t.target === filter.id) : rows;
  const url = (s) => (s.domain ? (s.tls ? 'https://' : 'http://') + s.domain + ':' + s.port : '—');
  const ratio = (ok, n) => (n ? chartNumber((ok / n) * 100) + '%' : '—');
  const good = (s) => status(s.ok ? '正常' : '失败', s.ok ? 'ok' : 'error');
  const add = () => {
    const current = available.find((s) => s.id === filter?.id) || available[0];
    if (!current) return go(sites.some((s) => s.active) ? 'tasks' : 'sites');
    form(
      '添加可用性监测',
      [
        opt(
          'target',
          '已启用的网站',
          available.map((s) => [s.id, s.name + ' · ' + s.domains[0]]),
          current.id,
        ),
        opt(
          'every',
          '检查间隔',
          [
            [5, '每 5 分钟'],
            [10, '每 10 分钟'],
            [15, '每 15 分钟'],
            [30, '每 30 分钟'],
            [60, '每小时'],
          ],
          5,
        ),
      ],
      (values) => {
        const s = available.find((s) => s.id === values.target);
        return change(
          'tasks.save',
          {
            ...values,
            kind: 'check',
            singleCheck: true,
            cycle: 'interval',
            name: '本机检查 · ' + s.name,
            group: '网站监测',
          },
          '监测已启用，可点击「立即检查」获取首条结果。',
          () => go('analytics', { tab: 'availability', id: s.id }),
        );
      },
      {
        intro:
          '将创建一条计划任务，从本机向网站的首个域名发出 HEAD / 请求。首次检查在所选间隔后进行。网站本身和访问日志可能记录这些请求。',
        submit: '开启监测',
      },
    );
  };
  const strip = (t) => {
    if (t.unreadable) return status('记录读取失败', 'warn');
    const labels = t.hours.map(([count, errors], i) => {
      const end = at - (23 - i) * 3600000;
      return (
        time(end - 3600000).slice(0, 5) +
        ' – ' +
        time(end).slice(0, 5) +
        '　' +
        (count ? count + ' 次，失败 ' + errors + ' 次' : '无记录')
      );
    });
    return E(
      'div',
      {
        class: 'check-strip',
        role: 'img',
        'aria-label': '从左到右近 24 小时，' + t.n + ' 次检查，' + t.failures + ' 次失败',
      },
      t.hours.map(([count, errors], i) =>
        E('span', { class: errors ? 'down' : count ? 'up' : '', title: labels[i] }),
      ),
    );
  };
  const detail = async (t) => {
    const { samples } = await api('tasks.availability', taskRef(t));
    const label = t.site || t.name;
    const downloadData = () =>
      csv('site-checks', [
        ['检查时间', '发起方式', '地址', '结果', '状态码', '响应毫秒', '详情'],
        ...samples.map((s) => [
          stamp(s.at, true),
          s.manual ? '手动' : '定时',
          url(s),
          s.ok ? '正常' : '失败',
          s.status ?? '',
          s.httpMs ?? '',
          s.detail,
        ]),
      ]);
    show(
      '近 24 小时检查记录 · ' + label,
      table(
        [
          ['检查时间', (s) => stamp(s.at, true), 'at'],
          ['发起方式', (s) => (s.manual ? '手动' : '定时')],
          ['目标地址', url],
          ['结果', good],
          ['响应', (s) => (s.status ? 'HTTP ' + s.status : s.detail)],
          ['耗时', (s) => (s.httpMs != null ? s.httpMs + ' ms' : '—'), 'httpMs'],
        ],
        samples,
        { tools: samples.length > 0 && b('导出 CSV', downloadData, '', 'download'), empty: '还没有检查记录' },
      ),
      'large',
    );
  };
  const run = async (t) => {
    const version = C.version;
    try {
      const result = await api('tasks.run', taskRef(t));
      toast(result.detail);
    } finally {
      if (C.version === version && C.session) reload();
    }
  };
  const sum = (k) => visible.reduce((n, t) => n + (t[k] || 0), 0);
  const n = sum('n'),
    failures = sum('failures');
  const metric = (title, value) => D('metric-box', D('app-title', small(title), strong(value)));
  return stack(
    analyticsTabs('availability'),
    toolbar(
      select(
        [['', '全部站点'], ...sites.map((s) => [s.id, s.name])],
        filter?.id || '',
        (id) => go('analytics', { tab: 'availability', id }),
        '网站范围',
      ),
      b('刷新', reload, '', 'refresh-cw'),
      small('近 24 小时 · 截至 ' + stamp(at, true)),
    ),
    D(
      'metric-grid',
      metric('启用的监测任务', visible.filter((t) => t.enabled).length),
      metric('检查次数', n),
      metric('检查失败', failures),
      metric('检查成功率', ratio(n - failures, n)),
    ),
    table(
      [
        ['网站', (t) => D('', strong(t.site || '目标已失效'), D('', small(t.domain || t.name))), 'site'],
        [
          '任务',
          (t) =>
            D(
              '',
              status(t.running ? '执行中' : t.enabled ? '已启用' : '已停用', t.enabled ? 'ok' : ''),
              D('', small(t.enabled ? '下次 ' + stamp(t.next) : t.name)),
            ),
        ],
        ['最近一次', (t) => (t.last ? D('', good(t.last), D('', small(stamp(t.last.at, true)))) : '—')],
        ['逐小时结果', strip],
        [
          '成功率',
          (t) =>
            t.n
              ? D('', strong(ratio(t.n - t.failures, t.n)), D('', small(t.n - t.failures + ' / ' + t.n)))
              : '—',
        ],
        ['P95 耗时', (t) => (t.p95 != null ? t.p95 + ' ms' : '—'), 'p95'],
        [
          '操作',
          (t) =>
            actions(
              t.site && !t.running && link('立即检查', () => run(t)),
              link('检查记录', () => detail(t)),
              link('管理任务', () => go('tasks', { focus: t.id })),
            ),
        ],
      ],
      visible,
      {
        tools: toolbar(
          available.length > 0 &&
            (!filter || available.some((s) => s.id === filter.id)) &&
            b('添加监测', add, 'primary', 'plus'),
          b('计划任务', () => go('tasks'), '', 'calendar-clock'),
        ),
        empty: sites.some((s) => s.active) ? '尚未配置可用性监测' : '请先启用网站',
        cta: (!sites.some((s) => s.active) || (filter && !filter.active)) && b('管理网站', () => go('sites')),
      },
    ),
    pane(
      '如何读检查结果',
      stack(
        D('probe-legend', S('up', '全部通过'), S('down', '发生失败'), S('', '无记录')),
        small(
          '每格为 1 小时，最右侧是最近 1 小时。成功率按实际完成的定时与手动检查次数计算，未运行的时间不计入分母。每项最多显示 720 次。P95 仅统计收到 HTTP 响应的耗时。',
        ),
        small(
          '检查从本机访问首个绑定域名的首页，使用 HEAD 请求并验证 HTTPS 证书。2xx 和 3xx 记为成功，不跟随跳转。此结果不能反映公网 DNS、外部网络或其他业务接口的状态。',
        ),
        small('检查失败会产生站内计划任务告警。失效的目标需重新关联，停用网站前可先暂停计划任务。'),
      ),
    ),
    visible.some((t) => t.capped || t.unreadable) &&
      tip('部分任务达到记录上限或样本读取失败，汇总仅包含可用记录。', 'warn'),
  );
}

async function advanced(route) {
  if (route === 'nodes') return nodes();
  if (route === 'reports') return reports();
  if (route === 'sync') return syncResources();
  const data = await api('sites.list');
  if (route === 'waf') {
    const rules = (x) => x.policy || { mode: 'deny', limit: 16, addresses: [], paths: [] };
    const edit = (x) => {
      const p = rules(x);
      form(
        '网站防护 · ' + x.name,
        [
          field('limit', '单次请求体上限（MB）', p.limit, 'number', { min: 1, max: 1024 }),
          opt(
            'mode',
            '来源 IP 策略',
            [
              ['deny', '拦截列表中的地址'],
              ['allow', '只放行列表中的地址'],
            ],
            p.mode,
          ),
          area('addresses', 'IP 与 CIDR 列表', p.addresses.join('\n'), {
            required: false,
            rows: 4,
            placeholder: '192.0.2.0/24',
            hint: '每行一个，最多 64 项。使用连接到 Caddy 的实际来源地址，部署 CDN 时请先确认来源。',
          }),
          area('paths', '禁止访问的路径', p.paths.join('\n'), {
            required: false,
            rows: 4,
            placeholder: '/internal',
            hint: '包含其全部子路径。每行一个，最多 30 项。',
          }),
          check('readonly', '仅允许 GET、HEAD 与 OPTIONS 请求', p.readonly),
        ],
        (v) => change('sites.policy', { ...v, id: x.id }, '防护规则已生效'),
        {
          intro: tip('保存后开启防护。请检查可用性探测和正常业务需要的访问权限。', 'warn'),
          submit: '保存并启用',
        },
      );
    };
    if (C.params.id) {
      const target = data.rows.find((x) => x.id === C.params.id);
      delete C.params.id;
      if (target) queueMicrotask(() => edit(target));
    }
    return stack(
      tip('基础防护会拦截常见敏感路径，并按站点限制来源、方法、请求体大小和路径。'),
      table(
        [
          ['网站', 'name'],
          ['域名', (v) => v.domains.join('、')],
          ['防护', (v) => status(v.guard ? '已开启' : '未开启', v.guard ? 'ok' : 'warn')],
          ['请求上限', (v) => rules(v).limit + ' MB'],
          [
            '地址规则',
            (v) => (rules(v).mode === 'allow' ? '允许 ' : '拒绝 ') + rules(v).addresses.length + ' 项',
          ],
          ['禁用路径', (v) => rules(v).paths.length + ' 项'],
          [
            '操作',
            (v) =>
              actions(
                link('配置规则', () => edit(v)),
                link(v.guard ? '关闭防护' : '开启防护', () =>
                  confirmAction('更改网站防护', v.name, () =>
                    change('sites.guard', { id: v.id }, '防护配置已保存'),
                  ),
                ),
                link('日志', () => go('logs', { tab: 'sites', id: v.id })),
              ),
          ],
        ],
        data.rows,
        { empty: '暂无托管网站', cta: b('前往网站', () => go('sites')) },
      ),
    );
  }
  if (route === 'integrity') {
    return stack(
      tip('先创建文件基线，再比对变化。开启写保护后，面板文件管理会拒绝改动该站点。'),
      table(
        [
          ['站点', 'name'],
          ['基线时间', (x) => stamp(x.baseline)],
          ['写保护', (x) => status(x.locked ? '开启' : '关闭', x.locked ? 'ok' : '')],
          [
            '操作',
            (x) =>
              actions(
                link(x.baseline ? '更新基线' : '创建基线', () =>
                  confirmAction('记录当前文件摘要', '确认站点内容正常后创建基线。', () =>
                    change('sites.baseline', { id: x.id }, '已记录文件摘要'),
                  ),
                ),
                x.baseline &&
                  link('比对', async () =>
                    show(
                      '比对结果',
                      table(
                        [
                          ['文件', 'path'],
                          ['变化', 'change'],
                        ],
                        await api('sites.integrity', { id: x.id }),
                        { simple: true, empty: '未发现文件变化' },
                      ),
                    ),
                  ),
                link(x.locked ? '解除保护' : '开启保护', () =>
                  change('sites.lock', { id: x.id }, '写保护已更新'),
                ),
              ),
          ],
        ],
        data.rows.filter((v) => v.type === 'static'),
        { empty: '未找到静态站点' },
      ),
    );
  }
  if (route === 'ha') {
    return stack(
      tip(
        '可为同一代理站点配置多个同协议上游。支持轮询、顺序主备、随机与最少连接。可配置主动检查，连接失败后会暂时避开异常上游。',
      ),
      table(
        [
          ['网站', 'name'],
          ['上游', (v) => v.targets.join('、')],
          ['节点数', (v) => v.targets.length],
          [
            '分流',
            (v) => ({ first: '顺序主备', random: '随机', least_conn: '最少连接' })[v.balance] || '轮询',
          ],
          ['主动检查', (v) => v.health || '未启用'],
          ['操作', (v) => link('配置目标', () => siteForm(data, v))],
        ],
        data.rows.filter((v) => v.type === 'proxy'),
        {
          tools: b('新建代理', () => go('sites', { create: true, type: 'proxy' }), 'primary', 'plus'),
          empty: '暂无反向代理站点',
        },
      ),
    );
  }
  if (C.params.tab === 'availability') return availability(data.rows);
  const minutes = C.params.minutes || 60,
    id = C.params.id || '';
  const stats = await api('sites.analytics', { minutes, id }),
    { rows, points, codes, step, total, statuses, latency } = stats;
  const { n, errors, timed } = total;
  const number = (title, value) => D('metric-box', D('app-title', small(title), strong(value)));
  const ms = (value) => (value == null ? '—' : chartNumber(value) + ' ms');
  const decimal = (value) => (value > 0 && value < 0.01 ? '< 0.01' : chartNumber(value));
  const share = (count, sum) => (sum ? decimal((count * 100) / sum) + '%' : '—');
  const devices = select(
    [['', '全部站点'], ...stats.list.map((x) => [x.id, x.name])],
    id,
    (id) => go('analytics', { id, minutes }),
    '网站范围',
  );
  const periods = select(
    [
      [10, '近 10 分钟'],
      [60, '近 1 小时'],
      [1440, '近 24 小时'],
    ],
    minutes,
    (v) => go('analytics', { id, minutes: +v }),
    '时间范围',
  );
  const exportSeries = () =>
    csv('site-series', [
      ['时段结束', '请求', '错误', '字节', '平均毫秒', 'P95 毫秒'],
      ...points.map((x) => [stamp(x.at, true), ...x.web['*'], x.bytes, x.ms, x.p95]),
    ]);
  const bar = (label, count, sum) =>
    D(
      'file-progress',
      split(S('', label), row(strong(chartNumber(count)), small(share(count, sum)))),
      E('progress', { 'aria-label': label + ' 占比', max: sum || 1, value: count }),
    );
  const categories = ['未记录', '1xx 信息', '2xx 成功', '3xx 重定向', '4xx 客户端错误', '5xx 服务端错误'];
  const breakdown = codes.map((v, i) => (i || v ? bar(categories[i], v, n) : null));
  const topCodes = statuses
    .slice(0, 4)
    .map((x) =>
      split(
        status(
          x.status ? 'HTTP ' + x.status : '未记录',
          x.status >= 500
            ? 'error'
            : x.status >= 400
              ? 'warn'
              : x.status >= 200 && x.status < 300
                ? 'ok'
                : '',
        ),
        strong(chartNumber(x.n)),
      ),
    );
  const details = () =>
    show(
      'HTTP 状态码明细',
      table(
        [
          ['状态码', (x) => x.status || '未记录', 'status'],
          ['类别', (x) => categories[Math.floor(x.status / 100)]],
          ['请求', 'n'],
          ['占比', (x) => share(x.n, n), 'n'],
        ],
        statuses,
        {
          empty: '这段时间没有请求',
          tools: b(
            '导出 CSV',
            () =>
              csv('site-status', [
                ['状态码', '请求数', '占比'],
                ...statuses.map((x) => [x.status || '未记录', x.n, share(x.n, n)]),
              ]),
            '',
            'download',
          ),
        },
      ),
    );
  const delays = latency.map(({ max, n }, i) =>
    bar(
      !i ? '≤ ' + max + ' ms' : max === null ? '超过 1 秒' : latency[i - 1].max + '–' + max + ' ms',
      n,
      timed,
    ),
  );
  const problems = [
    ['unavailable', '日志读取失败'],
    ['pending', '仍有日志待汇总'],
    ['invalid', '已跳过无效日志'],
    ['gap', '部分历史记录可能缺失'],
    ['unsaved', '统计暂未写入磁盘'],
  ];
  const warnings = problems.flatMap(([key, label]) => {
    const count = rows.filter((x) => x[key]).length;
    return count ? [count + ' 个站点' + label] : [];
  });
  const tableArea = D(''),
    filter = select(
      [
        ['all', '全部记录'],
        ['errors', '有错误响应'],
        ['server', '有 5xx 响应'],
        ['slow', '有超过 1 秒的请求'],
        ['issues', '采集异常'],
      ],
      'all',
      renderSites,
      '站点列表筛选',
    );
  function renderSites() {
    const list = rows.filter(
      (x) =>
        ({
          all: true,
          errors: x.errors,
          server: x.codes[5],
          slow: x.slow,
          issues: problems.some(([k]) => x[k]),
        })[filter.value],
    );
    const exportSites = () =>
      csv('site-traffic', [
        [
          '站点',
          '域名',
          '请求数',
          '错误',
          '4xx',
          '5xx',
          '字节',
          '平均毫秒',
          'P50 毫秒',
          'P95 毫秒',
          'P99 毫秒',
          '最慢毫秒',
          '超过 1 秒',
        ],
        ...list.map((r) => [
          r.name,
          r.domain,
          r.n,
          r.errors,
          r.codes[4],
          r.codes[5],
          r.bytes,
          r.ms,
          r.p50,
          r.p95,
          r.p99,
          r.max,
          r.slow,
        ]),
      ]);
    tableArea.replaceChildren(
      table(
        [
          [
            '站点',
            (x) =>
              row(
                link(x.name, () => go('analytics', { id: x.id, minutes })),
                problems.filter(([k]) => x[k]).map(([, label]) => status(label, 'warn')),
              ),
            'name',
          ],
          ['域名', 'domain'],
          ['请求', 'n'],
          ['错误', 'errors'],
          ['5xx', (x) => x.codes[5]],
          ['已发送', (x) => bytes(x.bytes), 'bytes'],
          ['平均延迟', (x) => ms(x.ms), 'ms'],
          ['P95', (x) => ms(x.p95), 'p95'],
          ['超过 1 秒', 'slow'],
          [
            '操作',
            (x) =>
              actions(
                link('本机检查', async () => show('访问结果', await api('sites.check', { id: x.id }))),
                link('日志', () => go('logs', { tab: 'sites', id: x.id })),
              ),
          ],
        ],
        list,
        {
          tools: toolbar(filter, b('导出 CSV', exportSites, '', 'download')),
          empty: rows.length ? '没有符合条件的站点' : '暂无托管网站',
          cta: !rows.length && b('前往网站', () => go('sites')),
        },
      ),
    );
  }
  renderSites();
  return stack(
    analyticsTabs('traffic'),
    toolbar(devices, periods, b('刷新', reload, '', 'refresh-cw'), small('截至 ' + stamp(stats.at, true))),
    !!warnings.length && tip(warnings.join('，') + '。可在站点列表筛选采集异常。', 'warn'),
    D(
      'metric-grid',
      number('请求次数', chartNumber(n)),
      number('错误响应', chartNumber(errors)),
      number('错误率', share(errors, n)),
      number('已发送', bytes(total.bytes)),
    ),
    pane(
      '网站流量',
      stack(
        D(
          'stat-line',
          S('stat-item', S('dot blue'), '请求'),
          S('stat-item', S('dot teal'), '错误'),
          small('每 ' + (step < 60000 ? step / 1000 + ' 秒' : step / 60000 + ' 分钟') + ' 汇总一次'),
          small('平均 ' + decimal(n / (minutes * 60)) + ' 次/秒'),
          small('平均延迟 ' + ms(total.ms)),
          small('P95 ' + ms(total.p95)),
        ),
        sitePlot(stats),
      ),
      b('导出趋势', exportSeries, '', 'download'),
    ),
    D(
      'grid cols2',
      pane(
        'HTTP 状态码',
        stack(
          D('', breakdown),
          !!topCodes.length && D('grid cols2', topCodes),
          small('错误响应包含 4xx 和 5xx。'),
        ),
        link('查看明细', details),
      ),
      pane(
        '响应耗时',
        stack(
          D('', delays),
          toolbar(
            small('P50 ' + ms(total.p50)),
            small('P95 ' + ms(total.p95)),
            small('P99 ' + ms(total.p99)),
            small('最慢 ' + ms(total.max)),
          ),
        ),
        small(chartNumber(timed) + ' 条耗时记录'),
      ),
    ),
    small(
      '每 5 秒读取新增日志，保留近 24 小时的汇总。首次使用或长时间停机后仅能补录仍在磁盘上的日志。百分位按耗时分布估算，P95 表示约 95% 的请求在该时间内完成。' +
        (rows.some((x) => x.edge)
          ? ' 起点跨越一个汇总区间，最多包含此前 ' + Math.max(...rows.map((x) => x.overlap)) + ' 秒的请求。'
          : ''),
    ),
    tableArea,
  );
}
async function logs() {
  const tab = C.params.tab || 'panel';
  const root = stack(
    navTabs(
      [
        ['panel', '面板日志'],
        ['login', '登录日志'],
        ['system', '主机日志'],
        ['sites', '网站日志'],
        ['tasks', '任务日志'],
      ],
      tab,
      (t) => routeTab('logs', t),
    ),
  );
  try {
    if (tab === 'tasks') {
      root.append(await taskLogs());
      return root;
    }
    if (tab === 'system') {
      const scope = C.params.scope || 'system';
      const selector = select(
        [
          ['system', '系统警告'],
          ['ssh', 'SSH 服务'],
          ['docker', 'Docker'],
          ['nginx', 'Nginx'],
          ['mysql', 'MySQL'],
          ['postgresql', 'PostgreSQL'],
          ['mypanel-web', '网站服务'],
        ],
        scope,
        (scope) => go('logs', { tab, scope }),
        '服务',
      );
      root.append(
        pane(
          '系统日志',
          E('pre', 'output', (await api('host.logs', { scope })) || '暂无对应日志。'),
          toolbar(selector, b('刷新', reload)),
        ),
      );
      return root;
    }
    const site = tab === 'sites';
    const list = site
      ? await api('sites.logs', { id: C.params.id })
      : await api('logs.panel', { scope: tab === 'login' ? 'login' : '' });
    const result = (x) => x.scope === 'intent' ? status('已请求', 'blue') : status(x.ok ? '成功' : '失败', x.ok ? 'ok' : 'error');
    const logName = (op) =>
      ({
        'auth.login': '管理登录',
        'auth.logout': '退出登录',
        'auth.confirm': '确认身份',
        'files.write': '写入文件',
        'sites.save': '保存网站',
        'sites.toggle': '更改网站状态',
        'certs.generate': '生成证书',
        'certs.import': '导入证书',
        'certs.replace': '更新站点证书',
        'xray.status': '读取联动状态',
        'xray.config': '查看联动配置',
        'xray.logs': '读取联动日志',
        'xray.validate': '校验联动配置',
        'xray.prepare': '请求联动确认',
        'xray.apply': '应用联动配置',
        'xray.start': '启动联动',
        'xray.stop': '停止联动',
        'xray.restart': '重启联动',
        'xray.rollback': '回滚联动配置',
        'tasks.samples': '保存网站检查记录',
        'tasks.execute': '执行任务',
        'settings.save': '更改面板设置',
        'terminal.connect': '连接终端',
        'docker.install': '安装应用',
        'docker.db.install': '安装数据库',
        'docker.activity': '容器操作',
      })[op] || op;
    const columns = [
      ['时间', (x) => stamp(x.at, true), 'at'],
      ...(site
        ? [
            ['网站', 'name'],
            ['域名', 'host'],
            ['方法', 'method'],
            ['状态码', 'status'],
            ['耗时', (x) => x.time + ' ms', 'time'],
            ['大小', (x) => bytes(x.bytes), 'bytes'],
          ]
        : [
            [
              '类型',
              (x) =>
                ({ manage: '资源操作', system: '系统事件', task: '计划任务', login: '账号', intent: '操作请求' })[x.scope] ||
                x.scope,
            ],
            ['操作', (v) => logName(v.op), 'op'],
            ['来源', 'peer'],
            ['状态', result],
          ]),
    ];
    const exportRows = () =>
      csv('mypanel-log', [
        columns.map((x) => x[0]),
        ...list.map((x) =>
          site
            ? [stamp(x.at, true), x.name, x.host, x.method, x.status, x.time, x.bytes]
            : [stamp(x.at, true), x.scope, x.op, x.peer, x.ok ? '成功' : '失败'],
        ),
      ]);
    root.append(
      table(columns, list, {
        tools: toolbar(
          b('刷新', reload, '', 'refresh-cw'),
          b('导出 CSV', exportRows, '', 'download'),
          C.params.id && b('全部站点', () => go('logs', { tab })),
        ),
        empty: '暂无日志',
      }),
    );
  } catch (e) {
    root.append(failed(e));
  }
  return root;
}
async function snapshots() {
  const [rows, data] = await Promise.all([api('snapshots.list'), api('sites.list')]);
  const load = () => {
    const progress = D('');
    form(
      '导入网站快照',
      [
        field('name', '来源站点名', '', 'text', {
          hint: '使用小写字母开头，可包含小写字母、数字、横线和下划线。',
        }),
        field('file', 'mypanel 快照（.json.gz）', '', 'file', {
          accept: '.gz',
          hint: '快照文件上限为 48 MiB，解包文件合计不超过 32 MiB。',
        }),
        optional('sha', '预期 SHA-256', '', 'text', {
          hint: '可从原服务器的快照详情获取，填写后将进行核对。',
        }),
        progress,
      ],
      (p, m) =>
        uploadBundle(p.file, 'snapshot', m.dialog, progress, (ref) =>
          change('snapshots.import', { ref, name: p.name, sha: p.sha.trim() }, '快照已导入'),
        ),
      {
        intro: '导入后单独保存。选择恢复时创建独立目录，不影响已有网站。',
        submit: '导入快照',
        pending: '导入中…',
      },
    );
  };
  const add = () =>
    form(
      '创建文件快照',
      [
        opt('id', '静态网站', [
          ['', '请选择站点'],
          ...data.rows.filter((x) => x.type === 'static').map((r) => [r.id, r.name]),
        ]),
      ],
      (p) => change('snapshots.create', p, '快照已保存'),
      { intro: '限 3000 个文件，总大小 32 MiB，单文件不超过 4 MiB。' },
    );
  return stack(
    tip(
      '快照保存静态网站文件。恢复到 uploads 的独立新目录，先核对再切换。面板配置备份请用服务器终端的 install backup。',
    ),
    table(
      [
        ['站点', 'source'],
        ['来源', (x) => (x.imported ? '导入' : '本机')],
        ['时间', (x) => stamp(x.at, true), 'at'],
        ['文件数', 'count'],
        ['大小', (x) => bytes(x.size), 'size'],
        [
          '操作',
          (x) =>
            actions(
              link('恢复到新目录', () =>
                form('恢复快照', [field('name', '目录名', x.source.slice(0, 25) + '-restore')], (p) =>
                  change('snapshots.restore', { ...p, id: x.id }, '已恢复到独立目录', (r) =>
                    go('files', { path: r.dest }),
                  ),
                ),
              ),
              link('摘要', () => show('SHA-256', x.sha)),
              link('下载', () =>
                verifiedDownload('下载快照', x.source + '-' + x.at + '.json.gz', x, (offset) =>
                  api('snapshots.download', { id: x.id, offset }),
                ),
              ),
              link(
                '删除',
                () => remove('删除快照', '将永久删除该快照。', 'snapshots.delete', { id: x.id }),
                'danger',
              ),
            ),
        ],
      ],
      rows,
      {
        tools: toolbar(b('创建快照', add, 'primary', 'plus'), b('导入快照', load, '', 'upload')),
        empty: '尚无站点快照',
      },
    ),
  );
}
function twoStep() {
  const session = C.session;
  const password = () => pass('password', '管理密码', { autocomplete: 'current-password' });
  const changed = (result) => {
    if (session !== C.session) return;
    session.totp = result.totp;
    toast((result.totp ? '两步验证已启用' : '两步验证已关闭') + '，其他设备已退出。');
    reload();
  };
  const disable = () =>
    form(
      '关闭两步验证',
      [password(), otpField()],
      async (values) => {
        changed(await C.request('factor', { action: 'disable', ...values }));
      },
      {
        intro: tip('关闭后，登录只需管理账号和密码。所有其他登录会立即结束。', 'warn'),
        submit: '确认关闭',
        danger: true,
      },
    );
  const begin = () =>
    form(
      '启用两步验证',
      [password()],
      async (values, previous) => {
        const setup = await C.request('factor', { action: 'begin', ...values });
        if (!previous.dialog.open || session !== C.session) return;
        const size = setup.matrix.length;
        const canvas = E('canvas', {
          class: 'enroll-qr',
          width: (size + 8) * 5,
          height: (size + 8) * 5,
          role: 'img',
          'aria-label': '用于绑定验证器的二维码',
        });
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#000';
        setup.matrix.forEach((line, y) =>
          [...line].forEach((bit, x) => {
            if (bit === '1') ctx.fillRect((x + 4) * 5, (y + 4) * 5, 5, 5);
          }),
        );
        const manual = E(
          'details',
          'manual-otp',
          E('summary', null, '无法扫码时手动输入'),
          code(setup.secret),
          small('基于时间，6 位数字，每 30 秒更新。'),
        );
        let completed = false;
        const m = form(
          '绑定验证器',
          [otpField()],
          async (v) => {
            const result = await C.request('factor', { action: 'activate', ref: setup.ref, code: v.code });
            completed = true;
            changed(result);
          },
          {
            intro: stack(
              small('请用验证器扫描二维码，在 5 分钟内输入动态码完成绑定。请勿截图或分享密钥。'),
              canvas,
              manual,
            ),
            submit: '确认绑定',
            onClose() {
              canvas.width = 1;
              manual.replaceChildren();
              if (!completed && session === C.session)
                C.request('factor', { action: 'cancel', ref: setup.ref }, true).catch(() => {});
            },
          },
        );
        const timeout = setTimeout(() => {
          m.close();
          toast('绑定已超时，请重新启用两步验证。', 'error');
        }, 300000);
        m.dialog.addEventListener('close', () => clearTimeout(timeout), { once: true });
      },
      {
        intro: '核对管理密码后，将显示本机生成的绑定二维码。请先确认有独立的服务器登录通道。',
        submit: '下一步',
      },
    );
  return pane(
    '两步验证',
    stack(
      status(session.totp ? '已启用' : '未启用', session.totp ? 'ok' : ''),
      small('启用后，登录和再次确认身份时需输入验证器的动态码。更换绑定前先关闭再启用。'),
      session.totp &&
        small(
          '丢失验证器时，可在可信服务器终端执行 ',
          code('sudo bash /opt/mypanel/app/install reset --clear-totp'),
          '。此操作同时更换管理账号和密码。',
        ),
    ),
    b(
      session.totp ? '关闭两步验证' : '启用两步验证',
      session.totp ? disable : begin,
      session.totp ? '' : 'primary',
      'shield-check',
    ),
  );
}
async function sessionList() {
  const list = await api('sessions.list');
  const revoke = (r) =>
    confirmAction(
      r ? '结束登录' : '退出其他设备',
      r
        ? '即将结束 ' + r.client + ' 上的登录及关联终端，当前登录保持不变。'
        : '将结束其他全部登录及其关联的终端，保留当前登录。',
      () => change('sessions.revoke', r ? { ref: r.ref } : { all: true }, '登录已结束'),
      { submit: '确认退出', danger: true },
    );
  return pane(
    '在线会话',
    table(
      [
        ['客户端', (r) => row(r.client, r.current && status('当前', 'ok'))],
        ['来源', 'peer'],
        ['登录时间', (r) => stamp(r.start, true), 'start'],
        ['最后操作', (r) => stamp(r.last, true), 'last'],
        ['操作', (r) => (r.current ? '正在使用' : link('结束登录', () => revoke(r), 'danger'))],
      ],
      list,
      { simple: true },
    ),
    toolbar(
      b('刷新列表', reload, '', 'refresh-cw'),
      list.length > 1 && b('退出其他设备', () => revoke(), 'danger'),
    ),
  );
}
async function incidentList() {
  const list = await api('alerts.list', { refresh: true });
  C.session.unread = list.unread;
  $('.top-actions .alerts')?.classList.toggle('has-alert', list.unread > 0);
  const open = list.rows.filter((r) => !r.resolved),
    history = list.rows.filter((r) => r.resolved);
  const topic = (x) =>
    link(x.topic, () => (x.link === 'security' ? go('settings', { tab: 'security' }) : go(x.link)));
  const rows = [
    ['告警', topic, 'topic'],
    ['内容', 'detail'],
    ['开始', (r) => stamp(r.started), 'started'],
    [
      '状态',
      (r) =>
        status(r.resolved ? '已恢复' : r.ack ? '已确认' : '待处理', r.resolved ? 'ok' : r.ack ? '' : 'warn'),
    ],
  ];
  const downloadLog = () =>
    csv('mypanel-alerts', [
      ['告警', '内容', '开始', '确认', '恢复'],
      ...list.rows.map((r) => [
        r.topic,
        r.detail,
        stamp(r.started, true),
        stamp(r.ack, true),
        stamp(r.resolved, true),
      ]),
    ]);
  return stack(
    pane(
      '当前告警',
      table(
        [
          ...rows,
          [
            '操作',
            (r) =>
              r.ack
                ? small(stamp(r.ack) + ' 已确认')
                : link('确认收到', () => change('alerts.ack', { id: r.id }, '已确认，恢复前不再显示红点')),
          ],
        ],
        open,
        { simple: true, empty: '目前没有告警' },
      ),
      toolbar(b('立即检查', reload, '', 'refresh-cw'), b('导出记录', downloadLog, '', 'download')),
    ),
    pane(
      '恢复记录',
      table(
        [
          ...rows,
          ['恢复时间', (r) => stamp(r.resolved), 'resolved'],
          ['持续时间', (r) => duration(Math.max(0, Math.floor((r.resolved - r.started) / 1000)))],
        ],
        history,
        { simple: true, empty: '还没有已恢复的告警' },
      ),
    ),
    small('服务每分钟检查一次。确认仅消除未读提示，持续异常仍在列表中。最近 300 条恢复记录保存在本机。'),
  );
}
async function settings(appearance) {
  const tab = appearance ? 'panel' : C.params.tab || 'panel';
  const data = await api('settings.read'),
    s = data.settings;
  const root = stack(
    !appearance &&
      navTabs(
        [
          ['panel', '面板'],
          ['security', '安全与会话'],
          ['alerts', '告警'],
          ['snapshots', '快照'],
          ['about', '关于'],
        ],
        tab,
        (k) => routeTab('settings', k),
      ),
  );
  const save = (p) =>
    change('settings.save', p, '设置已更新', (v) => {
      updateSettings(v);
      reload();
    });
  if (tab === 'security') {
    const session = C.session;
    const info = [
      ['管理地址', data.host],
      ['访问端口', data.port],
      ['传输协议', session.tls],
      ['证书有效期', stamp(session.validTo, true)],
      ['当前会话开始', stamp(session.start, true)],
      ['最长有效期至', stamp(session.expires, true)],
      ['空闲超时', s.idle + ' 分钟'],
    ];
    root.append(
      pane(
        '当前会话',
        stack(kv(info), small('空闲超时和登录满 8 小时均会结束会话。后台采样不延长登录有效期。')),
        b('设置空闲超时', () =>
          form('空闲超时', [field('idle', '未操作分钟数', s.idle, 'number', { min: 3, max: 15 })], save),
        ),
      ),
      twoStep(),
      await sessionList(),
      pane(
        'HTTPS 证书指纹',
        stack(
          code(session.fingerprint),
          small('请与服务器终端输出的 SHA-256 逐字核对，尤其是首次安装和重签之后。'),
        ),
        ib('copy', '复制证书指纹', () => copy(session.fingerprint)),
      ),
      pane(
        '管理权限',
        stack(
          kv([
            ['网站服务', data.caps.web ? '已连接' : '未连接'],
            ['Docker 管理', data.caps.docker ? '已启用' : '未启用'],
            ['主机管理', data.caps.host ? '已启用' : '未启用'],
          ]),
          tip(
            '启用主机或 Docker 操作需要管理员在受信任的服务器终端中明确授权。只向可信管理来源开放面板。',
            'warn',
          ),
          ...['docker', 'host'].map((k) => {
            const c = 'sudo bash /opt/mypanel/app/install ' + (data.caps[k] ? 'disable' : 'enable') + '-' + k;
            return row(
              code(c),
              ib('copy', '复制命令', () => copy(c)),
            );
          }),
        ),
      ),
      pane(
        '账号与证书维护',
        stack(
          small('以下命令会重启面板。重置后生成新账号和密码，密码仅在可信终端显示一次。'),
          code('sudo bash /opt/mypanel/app/install reset'),
          code('sudo bash /opt/mypanel/app/install renew'),
        ),
      ),
    );
  } else if (tab === 'alerts') {
    root.append(
      pane(
        '站内告警阈值',
        kv([
          ['处理器', s.cpu + '%'],
          ['内存', s.memory + '%'],
          ['根分区', s.disk + '%'],
          ['证书到期提醒', s.cert + ' 天'],
        ]),
        b(
          '调整阈值',
          () =>
            form(
              '站内告警阈值',
              [
                ...['cpu', 'memory', 'disk'].map((k, i) =>
                  field(k, ['CPU 使用率（%）', '内存使用率（%）', '根分区使用率（%）'][i], s[k], 'number', {
                    min: 1,
                    max: 100,
                  }),
                ),
                field('cert', '提前提醒天数', s.cert, 'number', { min: 1, max: 90 }),
              ],
              save,
            ),
          'primary',
        ),
      ),
      await incidentList(),
    );
  } else if (tab === 'snapshots') root.append(await snapshots());
  else if (tab === 'about') {
    root.append(
      pane(
        'mypanel ' + data.version,
        stack(
          kv([
            ['安装位置', code(data.root)],
            ['运行平台', data.platform],
            ['应用许可', 'GNU GPL v3'],
            ['网站服务', 'Caddy'],
            ['交互终端', 'xterm.js · SSH2'],
          ]),
          small('部分工具函数改编自开源项目 1Panel。完整来源与适配记录见安装包 NOTICE.md。'),
          code('sudo bash /opt/mypanel/app/install status'),
        ),
      ),
    );
  } else {
    const themes = [
        ['light', '亮色'],
        ['dark', '暗色'],
        ['auto', '跟随系统'],
      ],
      accents = [
        ['blue', '蓝色'],
        ['teal', '青色'],
        ['violet', '紫色'],
      ];
    root.append(
      pane(
        '界面设置',
        kv([
          ['面板名称', s.alias],
          ['主题', themes.find((x) => x[0] === s.theme)?.[1]],
          ['强调色', accents.find((x) => x[0] === s.accent)?.[1]],
          ['自动刷新', s.refresh ? '每 ' + s.refresh + ' 秒' : '手动刷新'],
          ['主机地址', s.hideAddress ? '默认隐藏' : '默认显示'],
        ]),
        b(
          '编辑设置',
          () =>
            form(
              '界面与监测',
              [
                field('alias', '面板名称', s.alias, 'text', { maxLength: 22 }),
                opt('theme', '主题', themes, s.theme),
                opt('accent', '强调色', accents, s.accent),
                opt(
                  'refresh',
                  '首页刷新周期',
                  [
                    [0, '手动'],
                    [3, '3 秒'],
                    [5, '5 秒'],
                    [10, '10 秒'],
                    [30, '30 秒'],
                  ],
                  s.refresh,
                ),
                check('hideAddress', '默认隐藏主机地址', s.hideAddress),
              ],
              save,
            ),
          'primary',
          'settings',
        ),
      ),
      pane(
        '运维入口',
        toolbar(
          b('安全与会话', () => go('settings', { tab: 'security' })),
          b('告警设置', () => go('settings', { tab: 'alerts' })),
          b('网站快照', () => go('settings', { tab: 'snapshots' })),
          b('日志审计', () => go('logs')),
        ),
      ),
    );
  }
  return root;
}
export async function render(route) {
  return (
    { tasks, logs, tools, settings: () => settings(false), appearance: () => settings(true) }[route]?.() ||
    advanced(route)
  );
}
