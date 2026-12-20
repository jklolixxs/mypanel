import {
  C,
  D,
  E,
  S,
  api,
  b,
  check,
  code,
  copy,
  field,
  form,
  go,
  ib,
  icon,
  kv,
  link,
  onLeave,
  opt,
  pane,
  pass,
  reload,
  repeat,
  row,
  select,
  show,
  small,
  split,
  stack,
  stamp,
  status,
  strong,
  table,
  tip,
  toast,
  waiting,
} from './common.js';
import { webTabs } from './sites.js';

const names = { start: '启动', stop: '停止', restart: '重启', apply: '应用配置', rollback: '回滚' };
const stateLabel = {
  empty: ['待配置', ''],
  running: ['运行中', 'ok'],
  stopped: ['已停止', ''],
  degraded: ['运行异常', 'error'],
  busy: ['操作中', 'blue'],
};
const fingerprint = (value) => (value ? value.slice(0, 14) + '…' + value.slice(-8) : '—');
const range = (c) => (c.bind === 'public' ? '全部 IPv4 接口' : '仅本机');
const address = (port) => '127.0.0.1:' + port;
const short = (item) => item.version.slice(0, 8);
const certName = (certs, c) => certs.find((x) => x.id === c.certId)?.name || '版本内的证书';
const originName = (sites, c) =>
  c.originSite ? sites.find((x) => x.id === c.originSite)?.name || '原网站不可用' : '内置欢迎页';
const command = 'sudo bash /opt/mypanel/app/install enable-edge';

function disabled() {
  return pane(
    'OpenResty 与 Xray',
    D(
      'edge-disabled',
      D('edge-glyph', icon('waypoints', 32)),
      stack(
        E('h3', null, '尚未启用联动'),
        E(
          'p',
          null,
          '在服务器安装 OpenResty 和 Xray 后，用以下命令授权面板管理专用实例。启用时管理入口会重启，请重新登录。',
        ),
        row(
          code(command),
          ib('copy', '复制启用命令', () => copy(command)),
        ),
        small('启用后可在此配置 REALITY 与 XHTTP。首次配置只监听本机，原有服务不会被接管。'),
        row(
          b('重新检查', reload, 'primary', 'refresh-cw'),
          b('查看依赖', () =>
            show(
              '服务器依赖',
              kv([
                ['OpenResty', '1.31.9.1 或兼容的新版本'],
                ['程序路径', code('/usr/local/openresty/nginx/sbin/nginx')],
                ['Xray', '26.11.9 或兼容的新版本'],
                ['程序路径', code('/usr/local/bin/xray')],
                ['运行环境', 'Linux、systemd 247+，支持动态用户'],
                ['安装说明', '发行包内的 docs/openresty-xray.md'],
              ]),
            ),
          ),
        ),
      ),
    ),
  );
}

function diagram(c, sites, result) {
  function point(symbol, label, desc, level) {
    return D(
      'edge-endpoint ' + (level || ''),
      S('edge-symbol', icon(symbol, 20)),
      D('', strong(label), small(desc)),
    );
  }
  return D(
    'edge-path',
    point(
      'shield-check',
      'REALITY / Vision',
      c ? range(c) + ' · TCP 443' : 'TCP 443',
      result.processes.xray.running ? 'ok' : '',
    ),
    D('edge-join', small('PROXY v1'), icon('arrow-right', 18)),
    point(
      'app-nginx',
      'OpenResty',
      c ? address(c.webPort) : '本机 TLS',
      result.processes.web.running ? 'ok' : '',
    ),
    D(
      'edge-branches',
      point('globe', c ? originName(sites, c) : '网站', c?.domain || '默认 HTTPS'),
      point('network', 'XHTTP', c ? address(c.xhttpPort) : '本机 HTTP/2'),
    ),
  );
}

function daemon(name, proc) {
  return D(
    'edge-process',
    row(
      strong(name),
      proc.running ? status('运行中', 'ok') : proc.installed ? status('已停止') : status('不可执行', 'error'),
    ),
    small(
      proc.running
        ? 'PID ' + proc.pid + '　启动于 ' + stamp(proc.since, true)
        : proc.installed
          ? '未运行'
          : '检查程序路径与权限',
    ),
  );
}

function secret(k, label, required, hint, make, maxLength = 160) {
  return pass(k, label, {
    required,
    hint,
    maxLength,
    placeholder: required
      ? '输入或生成'
      : k === 'privateKey'
        ? '留空由服务生成或沿用'
        : k === 'decryption'
          ? '留空使用默认值或沿用'
          : '留空沿用当前值',
    extra: (el) => {
      const actions = D('edge-secret-actions');
      const toggle = ib('eye', '显示或隐藏' + label, () => {
        el.type = el.type === 'password' ? 'text' : 'password';
        toggle.replaceChildren(icon(el.type === 'password' ? 'eye' : 'eye-off'));
        toggle.setAttribute('aria-pressed', String(el.type === 'text'));
      });
      actions.append(
        toggle,
        ib('copy', '复制' + label, () => {
          if (!el.value) throw Error('没有新值可以复制。已保存的凭据不会返回浏览器。');
          return copy(el.value);
        }),
      );
      if (make)
        actions.append(
          link('生成', () => {
            if (el.value) throw Error('请先清空本栏，再生成新值。');
            el.value = make();
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.focus();
          }),
        );
      return actions;
    },
  });
}
function randomHex(n) {
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => x.toString(16).padStart(2, '0')).join('');
}

async function confirmChange(action, state, info, editor, config) {
  const serial = C.version;
  const title = names[action],
    editing = action === 'apply',
    active = action === 'rollback' ? info.previous : info.active;
  const next = config || active?.config;
  if (!next && action !== 'stop') throw Error('无法读取目标版本。请先检查文件和备份。');
  const args = { revision: state.revision, ...(editing ? { config } : {}) };
  const online = action === 'start' || action === 'restart' || (action !== 'stop' && state.desired);
  const publicBind = online && next.bind === 'public';
  const detail = {
    apply: online ? '将备份当前版本并切换配置。更改入站会中断现有连接。' : '保存后保持停止，需另行启动。',
    start: '将启动专用 OpenResty 和 Xray 实例。',
    stop: '关联网站和两个入站将停止服务。管理入口仍可使用。',
    restart: '将重启 Xray 并重载 OpenResty，现有连接会中断。',
    rollback: '将恢复上一版配置、凭据和证书。' + (online ? '切换时可能中断连接。' : '恢复后保持停止。'),
  }[action];
  const ticket = await api('xray.prepare', { action, ...args });
  if (serial !== C.version || (editor && !editor.dialog.open)) return;
  const intro = stack(
    editing && tip('配置、证书、Xray、OpenResty 和监听端口校验通过。', 'success'),
    next
      ? kv([
          ['网站域名', next.domain],
          ['入口范围', range(next) + ' · TCP 443'],
          ['网站来源', originName(info.sites, next)],
          ['回环端口', 'TLS ' + next.webPort + '　XHTTP ' + next.xhttpPort],
          ['证书', certName(info.certificates, next)],
          ...(action === 'rollback' ? [['恢复版本', short(active) + ' · ' + stamp(active.created, true)]] : []),
        ])
      : tip('当前配置不可读。将停止本面板托管的 Xray 和网站入口。', 'warn'),
    tip(detail + (publicBind ? ' 此操作会对全部 IPv4 接口开放 443，请先核对防火墙。' : ''), 'warn'),
    small('确认在 60 秒内有效，超时后请取消并重试。'),
  );
  const changingIdentity =
    editing &&
    ['visionId', 'xhttpId', 'path', 'shortId', 'privateKey', 'decryption'].some(
      (k) => config[k] && config[k] !== 'none',
    );
  const dialog = form(
    '确认' + title,
    [
      ...(changingIdentity ? [check('saved', '已妥善保存新凭据，提交后无法再次查看')] : []),
      ...(publicBind ? [field('domain', '输入 ' + next.domain + ' 确认开放入口')] : []),
    ],
    async (values, m) => {
      if (changingIdentity && !values.saved) throw Error('请先保存凭据并勾选确认。');
      if (publicBind && values.domain !== next.domain) throw Error('域名与目标不一致。');
      const submit = m.foot.lastElementChild;
      try {
        await api('xray.' + action, { ...args, ticket: ticket.ticket });
      } catch (e) {
        // A failed request can have consumed its ticket. Require a fresh preview before resubmission.
        submit.hidden = true;
        throw e;
      }
      if (serial !== C.version) return;
      editor?.close();
      toast(title + '成功');
      reload();
    },
    {
      intro,
      submit: '确认' + title,
      pending: '正在' + title + '…',
      danger: ['stop', 'rollback'].includes(action) || publicBind,
    },
  );
  dialog.dialog.classList.add('edge-confirm');
}
function edit(state, info) {
  const existing = info.active?.config;
  const c = existing || {};
  const certs = info.certificates.map((cert) => [
    cert.id,
    cert.name + ' · ' + stamp(cert.until).slice(0, 10) + ' · ' + cert.fingerprint.slice(0, 8),
  ]);
  const defaults = { min: 1024, max: 65535 };
  const head = (title, desc) => D('edge-section', strong(title), small(desc));
  const fields = [
    head('网站与入口', '同一域名用于 REALITY 和 XHTTP。面板管理端口保持独立。'),
    field('domain', '网站域名', c.domain || '', 'text', { placeholder: 'www.example.com', maxLength: 253 }),
    opt('certId', 'HTTPS 证书', [['', '选择覆盖该域名的证书'], ...certs], c.certId || ''),
    opt(
      'bind',
      'TCP 443 监听范围',
      [
        ['local', '仅本机 · 127.0.0.1'],
        ['public', '全部 IPv4 接口 · 0.0.0.0'],
      ],
      c.bind || 'local',
    ),
    opt(
      'originSite',
      '网站来源',
      [['', '内置欢迎页'], ...info.sites.map((s) => [s.id, s.name + ' · ' + address(s.port)])],
      c.originSite || '',
      { required: false },
    ),
    field('webPort', 'OpenResty 回环端口', c.webPort || 34443, 'number', defaults),
    field('xhttpPort', 'XHTTP 回环端口', c.xhttpPort || 34081, 'number', defaults),
    head(
      '入站凭据',
      existing
        ? '留空保留已保存的值。填写新值会替换对应凭据。'
        : '可以逐项生成并复制凭据。面板只在本次填写时显示新值。',
    ),
    secret('visionId', 'Vision UUID', !existing, '', () => crypto.randomUUID(), 36),
    secret('xhttpId', 'XHTTP UUID', !existing, '', () => crypto.randomUUID(), 36),
    secret('shortId', 'Short ID', !existing, '偶数位十六进制，最长 16 位。', () => randomHex(8), 16),
    secret('path', 'XHTTP 路径', !existing, '以 / 开头，不含参数或末尾斜线。', () => '/' + randomHex(16)),
    secret('privateKey', 'REALITY 私钥', false, '首次留空自动生成，公钥可在配置中查看。', null, 43),
    secret(
      'decryption',
      'XHTTP 解密参数',
      false,
      '首次留空使用 none。已有自定义参数时，填 none 可关闭。',
      null,
      8192,
    ),
    opt(
      'loglevel',
      'Xray 日志级别',
      [
        ['warning', '警告与错误'],
        ['error', '仅错误'],
      ],
      c.loglevel || 'warning',
    ),
  ];
  const m = form(
    existing ? '编辑联动配置' : '创建联动配置',
    fields,
    async (values, d) => {
      if (!values.originSite) values.originSite = '';
      const { valid } = await api('xray.validate', { revision: state.revision, config: values });
      if (!valid) throw Error('未收到校验结果。请刷新状态。');
      if (d.dialog.open) await confirmChange('apply', state, info, d, values);
      return false;
    },
    { size: 'large', submit: '校验配置', pending: '正在校验…' },
  );
  m.dialog.classList.add('edge-editor');
  for (const el of m.form.querySelectorAll('.edge-secret-actions')) {
    const input = el.parentElement.querySelector('input');
    const line = D('edge-secret');
    input.before(line);
    line.append(input, el);
  }
  if (!certs.length)
    m.form.prepend(
      tip(
        row(
          '尚无可选证书。',
          link('前往证书页', () => go('certs')),
        ),
        'warn',
      ),
    );
  m.foot.prepend(small('校验通过后再次确认才会应用。'));
}

function details(info, state, rollback) {
  const item = info.active,
    c = item.config;
  const version = (v, title) =>
    D(
      'edge-version',
      D('', row(strong(title), code(short(v))), small(stamp(v.created, true))),
      D('', v.config.domain, small(range(v.config))),
    );
  const previous = info.previous;
  const days = Math.ceil((item.until - Date.now()) / 86400000);
  const tlsName = certName(info.certificates, c);
  const tls = row(
    link(tlsName, () =>
      show(
        '联动证书',
        stack(
          kv([
            ['名称', tlsName],
            ['到期时间', stamp(item.until, true)],
            ['SHA-256', code(item.fingerprint)],
          ]),
          tip('联动版本保存独立证书副本。更新证书库后，请编辑配置选择新证书并重新应用。'),
          row(b('管理证书', () => go('certs'))),
        ),
      ),
    ),
    S(
      days < 1 ? 'error' : days <= 21 ? 'warn' : 'sub',
      days < 1 ? '证书已过期' : stamp(item.until).slice(0, 10) + ' 到期',
    ),
  );
  return D(
    'grid edge-details',
    pane(
      '当前配置',
      kv([
        ['网站域名', c.domain],
        ['网站来源', row(originName(info.sites, c), item.originPort ? code(address(item.originPort)) : null)],
        ['HTTPS 证书', tls],
        [
          'REALITY 公钥',
          row(
            S('mono', c.publicKey.slice(0, 10) + '…' + c.publicKey.slice(-7)),
            ib('copy', '复制 REALITY 公钥', () => copy(c.publicKey)),
            link('查看', () =>
              show(
                'REALITY 公钥',
                row(
                  code(c.publicKey),
                  ib('copy', '复制公钥', () => copy(c.publicKey)),
                ),
              ),
            ),
          ),
        ],
        ['XHTTP 解密', c.customDecryption ? '自定义参数已保存' : 'none'],
        ['日志级别', c.loglevel === 'error' ? '仅错误' : '警告与错误'],
      ]),
      link('编辑配置', () => edit(state, info), 'edge-mutate'),
    ),
    pane(
      '配置版本',
      stack(
        version(item, '当前版本'),
        previous ? version(previous, '上一版本') : small('再次应用配置后，这里将保留上一版。'),
        previous &&
          row(
            !info.previousIssue && b('回滚到上一版', rollback, 'edge-mutate', 'rotate-ccw'),
            link('查看差异', () => show('版本对比', changesView(info), 'large')),
          ),
        tip('凭据和私钥不回显。回滚同时恢复该版本的入站凭据和证书。'),
      ),
    ),
  );
}

function changesView(info) {
  const items = [info.active, info.previous];
  const data = [
    ['版本', (v) => short(v)],
    ['提交时间', (v) => stamp(v.created, true)],
    ['网站域名', (v) => v.config.domain],
    ['监听范围', (v) => range(v.config)],
    ['网站来源', (v) => originName(info.sites, v.config)],
    ['回环端口', (v) => v.config.webPort + ' / ' + v.config.xhttpPort],
    ['证书指纹', (v) => fingerprint(v.fingerprint)],
    ['公钥', (v) => fingerprint(v.config.publicKey)],
    ['XHTTP 解密', (v) => (v.config.customDecryption ? '已配置' : 'none')],
    ['日志级别', (v) => v.config.loglevel],
  ].map(([name, get]) => ({ name, current: get(items[0]), previous: get(items[1]) }));
  return stack(
    table(
      [
        ['项目', 'name'],
        ['当前版本', 'current'],
        ['回滚目标', 'previous'],
      ],
      data,
      { simple: true },
    ),
    small('只比较可见配置。即使显示相同，凭据、密钥和路径也可能不同。'),
  );
}

function logs(initial) {
  let filter = '',
    rows = initial.rows,
    serial = 0;
  const target = D('edge-events');
  function paint() {
    const list = rows.filter((x) => !filter || x.source === filter);
    target.replaceChildren(
      table(
        [
          ['时间', (v) => stamp(v.at, true), 'at'],
          ['来源', (v) => ({ edge: '联动服务', xray: 'Xray', web: 'OpenResty' })[v.source] || '服务', 'source'],
          ['结果', (v) => (v.ok ? status('成功', 'ok') : status('需检查', 'warn'))],
          ['事件', 'label'],
        ],
        list,
        { simple: true, size: 10, empty: '暂无相关日志', hint: '配置变更和服务异常会记录在这里。' },
      ),
    );
  }
  async function update() {
    const current = ++serial;
    try {
      const result = await api('xray.logs');
      if (current === serial) {
        rows = result.rows;
        paint();
      }
    } catch (e) {
      if (current === serial) target.replaceChildren(tip(e.message, 'error'));
    }
  }
  if (initial.error) target.replaceChildren(tip(initial.error, 'error'));
  else paint();
  const source = select(
    [
      ['', '全部来源'],
      ['edge', '联动服务'],
      ['web', 'OpenResty'],
      ['xray', 'Xray'],
    ],
    '',
    (v) => {
      filter = v;
      paint();
    },
    '日志来源',
  );
  return pane(
    '运行日志',
    stack(target, small('显示最近 120 条分类事件，隐藏原始请求、凭据和地址。')),
    row(source, ib('refresh-cw', '刷新日志', update)),
  );
}

export async function render() {
  const serial = C.version;
  const tabs = webTabs('xray');
  let state;
  try {
    state = await api('xray.status');
  } catch (e) {
    if (e.code !== 503) throw e;
    return stack(
      tabs,
      pane(
        '联动状态',
        stack(
          tip('无法连接联动服务。当前无法确认运行状态，未发送任何控制命令。', 'warn'),
          row(code('sudo systemctl status mypanel-edge.service'), b('重新检查', reload, '', 'refresh-cw')),
        ),
      ),
    );
  }
  if (!state.enabled) return stack(tabs, disabled());
  const [info, events] = await Promise.all([
    api('xray.config'),
    api('xray.logs').catch((e) => ({ rows: [], error: e.message })),
  ]);
  if (serial !== C.version) return;
  if (info.revision !== state.revision) state = await api('xray.status');
  if (info.revision !== state.revision) throw Error('联动配置正在变化，请刷新后查看最新版本。');
  const main = D('stack'),
    message = D('edge-message'),
    latest = small(''),
    live = D('edge-live');
  const current = () => serial === C.version && C.session;
  let alive = true;
  onLeave(() => {
    alive = false;
  });
  function controls() {
    for (const button of main.querySelectorAll('.edge-mutate')) button.disabled = state.state === 'busy';
    const present = !!state.version;
    const p = state.processes;
    const running = state.desired || p.xray.running || p.web.running;
    const buttons = row();
    const action = (k) => () => confirmChange(k, state, info);
    if (state.state === 'busy') buttons.append(waiting('正在' + (names[state.operation] || '校验') + '…'));
    else if (present) {
      const canStart = info.active && !info.bindingIssue;
      if (running) {
        if (canStart) buttons.append(b('重启', action('restart'), 'edge-mutate', 'refresh-cw'));
        buttons.append(b('停止', action('stop'), 'danger edge-mutate', 'square'));
      } else if (canStart) buttons.append(b('启动', action('start'), 'primary edge-mutate', 'play'));
    }
    latest.textContent = '更新于 ' + stamp(Date.now(), true).slice(-8);
    const head = split(
      row(E('h2', null, '联动状态'), status(...stateLabel[state.state])),
      row(latest, ib('refresh-cw', '刷新联动状态', reload), buttons),
    );
    const panel = pane(
      null,
      stack(
        head,
        diagram(info.active?.config, info.sites, state),
        D(
          'edge-processes',
          daemon('Xray', p.xray),
          daemon('OpenResty', p.web),
          D(
            'edge-process',
            row(
              strong('管理入口'),
              state.panelProxy ? status('OpenResty', 'ok') : status('内置 HTTPS', 'warn'),
            ),
            small(state.panelProxy ? '独立监听面板端口' : '代理未就绪，已恢复原 HTTPS 入口'),
          ),
        ),
      ),
    );
    live.replaceChildren(panel);
    const issues = [];
    if (state.recovered)
      issues.push(tip('提交记录异常，已恢复备份索引并保持停止。请先核对配置、版本和监听范围。', 'warn'));
    if (info.bindingIssue) issues.push(tip(info.bindingIssue + ' 修正绑定后才能启动。', 'warn'));
    if (info.previousIssue) issues.push(tip('上一版暂时无法回滚。' + info.previousIssue, 'warn'));
    if (info.previousUnavailable)
      issues.push(tip('上一版配置不可读，已禁用回滚。请检查备份和文件权限。', 'warn'));
    if (state.state === 'degraded')
      issues.push(tip('进程状态与预期不一致。请查看运行日志，核对端口、证书和程序权限后重启。', 'error'));
    if (state.logFailure) issues.push(tip('联动日志写入失败，请检查磁盘空间和权限。', 'warn'));
    if (state.state === 'stopped') issues.push(tip('配置已保存。启动后，网站和两个入站才会接收请求。'));
    message.replaceChildren(...issues);
  }
  const setup = () => edit(state, info);
  if (info.active) main.append(details(info, state, () => confirmChange('rollback', state, info)));
  else if (info.activeUnavailable) {
    const stopped = !state.desired && !state.processes.xray.running && !state.processes.web.running;
    main.append(
      pane(
        '当前版本不可读',
        stack(
          tip(
            stopped
              ? '请检查文件和权限。可以回滚到可用版本，或重新填写完整配置。'
              : '请先停止联动，再回滚或重新填写配置。',
            'error',
          ),
          stopped &&
            row(
              info.previous &&
                !info.previousIssue &&
                b('回滚到上一版', () => confirmChange('rollback', state, info), 'edge-mutate', 'rotate-ccw'),
              b('重新配置', setup, 'edge-mutate', 'settings'),
            ),
        ),
      ),
    );
  } else
    main.append(
      pane(
        '首次配置',
        stack(
          E(
            'p',
            null,
            '选择覆盖网站域名的证书并填写入站凭据。可以先使用内置欢迎页，也可以关联仅监听本机的 HTTP 网站。',
          ),
          row(
            info.certificates.length
              ? b('创建联动配置', setup, 'primary edge-mutate', 'plus')
              : b('添加证书', () => go('certs'), 'primary', 'shield-check'),
            info.certificates.length ? b('管理证书', () => go('certs')) : null,
            b('管理网站', () => go('sites')),
          ),
        ),
      ),
    );
  main.append(logs(events));
  controls();
  repeat(async () => {
    if (!alive || !current() || document.querySelector('dialog[open]')) return;
    try {
      const fresh = await api('xray.status', {}, true);
      if (!alive || !current() || document.querySelector('dialog[open]')) return;
      if (
        fresh.revision !== state.revision ||
        !fresh.enabled ||
        (state.state === 'busy' && fresh.state !== 'busy')
      )
        return reload();
      if (
        fresh.state !== state.state ||
        fresh.operation !== state.operation ||
        JSON.stringify(fresh.processes) !== JSON.stringify(state.processes) ||
        fresh.logFailure !== state.logFailure ||
        message.dataset.failed
      ) {
        delete message.dataset.failed;
        state = fresh;
        controls();
      } else latest.textContent = '更新于 ' + stamp(Date.now(), true).slice(-8);
    } catch (e) {
      if (alive && current()) {
        message.dataset.failed = '1';
        message.replaceChildren(tip('未能刷新，当前为上次状态。' + e.message, 'warn'));
        for (const button of main.querySelectorAll('.edge-mutate')) button.disabled = true;
        for (const button of live.querySelectorAll('.edge-mutate')) button.disabled = true;
      }
    }
  }, 12000);
  return stack(tabs, live, message, main);
}
