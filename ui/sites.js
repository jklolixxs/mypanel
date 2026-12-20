import {
  C,
  D,
  E,
  strong,
  small,
  code,
  row,
  stack,
  split,
  kv,
  stamp,
  time,
  bytes,
  b,
  ib,
  link,
  go,
  pane,
  status,
  tip,
  toast,
  empty,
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
  download,
  copy,
  actions,
  toolbar,
  navTabs,
  table,
} from './common.js';
import { domainMatches } from './reference.js';
export const websiteTabs = [
  ['sites', '网站'],
  ['certs', '证书'],
  ['xray', 'Xray 联动'],
  ['dns', 'DNS 管理'],
  ['templates', '模板'],
  ['runtime', '运行环境'],
];
const typeNames = { static: '静态网站', proxy: '反向代理', redirect: '重定向' };
const certtype = { manual: '指定证书', auto: '自动申请', off: 'HTTP' };
const address = (s) =>
  (s.tls === 'off' ? 'http' : 'https') +
  '://' +
  s.domains[0] +
  (s.port === (s.tls === 'off' ? 80 : 443) ? '' : ':' + s.port);
export const webTabs = (route) => navTabs(websiteTabs, route, (k) => go(k));
function routeEditor(existing = []) {
  const rules = new Set();
  const list = stack();
  const add = b('添加路径代理', () => insert().focus(), 'compact', 'plus');
  const editor = stack(
    split(strong('路径代理'), add),
    small('例如 /api 会匹配 /api 和 /api/users，其他路径仍访问静态网站。最多 8 条，路径不能重复或嵌套。'),
    list,
  );
  const warning = tip('改为其他网站类型并保存后，会移除本网站的路径代理。', 'warn');
  const node = D('', editor, warning);
  let seq = 0;
  function insert(rule = {}) {
    const i = seq++;
    const input = (name, value, placeholder, maxLength) =>
      E('input', {
        type: 'text',
        name: name + i,
        value: value || '',
        placeholder,
        maxLength,
        required: true,
        spellcheck: false,
        autocomplete: 'off',
      });
    const path = input('routePath', rule.path, '/api', 160);
    const target = input('routeTarget', rule.target, '127.0.0.1:3000', 320);
    const mode = select(
      [
        ['keep', '保留前缀'],
        ['strip', '剥离前缀'],
      ],
      rule.strip ? 'strip' : 'keep',
    );
    mode.name = 'routeMode' + i;
    const example = small();
    const preview = () => {
      const from = path.value.trim() || '/api';
      const to = (target.value.trim() || '127.0.0.1:3000').replace(/\/$/, '');
      example.textContent = from + '/users → ' + to + (mode.value === 'strip' ? '' : from) + '/users';
    };
    path.addEventListener('input', preview);
    target.addEventListener('input', preview);
    mode.addEventListener('change', preview);
    preview();
    const entry = { path, target, mode };
    const card = D(
      'pane',
      stack(
        D('grid cols2', E('label', 'field', '路径前缀', path), E('label', 'field', '转发方式', mode)),
        E('label', 'field', '代理目标', target),
        small('只填写本机 127.0.0.1 的 1024 及以上端口或管理员核准的上游地址。查询参数会保留。'),
        split(
          example,
          link(
            '移除此规则',
            () => {
              card.remove();
              rules.delete(entry);
              add.disabled = false;
              add.focus();
            },
            'danger',
          ),
        ),
      ),
    );
    list.append(card);
    rules.add(entry);
    add.disabled = rules.size >= 8;
    return path;
  }
  for (const rule of existing) insert(rule);
  return {
    node,
    show(active) {
      node.hidden = !active && !existing.length;
      editor.hidden = !active;
      warning.hidden = active || !existing.length;
      for (const { path, target, mode } of rules) {
        path.disabled = target.disabled = mode.disabled = !active;
      }
    },
    values: () =>
      [...rules].map(({ path, target, mode }) => ({
        path: path.value.trim(),
        target: target.value.trim(),
        strip: mode.value === 'strip',
      })),
  };
}
export function siteForm(info, site = {}, defaults = {}) {
  const edit = !!site.id;
  const routes = routeEditor(site.routes);
  const list = info.certs.map((c) => [
    c.id,
    c.name + ' · ' + stamp(c.until).slice(0, 10) + ' · ' + c.fingerprint.slice(0, 8),
  ]);
  const params = [
    opt('type', '网站类型', Object.entries(typeNames), site.type || defaults.type || 'static'),
    field('name', '站点名称', site.name || defaults.name || '', 'text', {
      disabled: edit,
      keep: true,
      placeholder: '例如 blog，创建后不能更改',
      maxLength: 40,
    }),
    area('domains', '绑定域名', site.domains?.join('\n') || defaults.domains || '', {
      rows: 2,
      placeholder: 'www.example.com\nexample.com',
      hint: '每行一个域名，不与面板共用主机名。',
    }),
    opt(
      'tls',
      '访问协议',
      [
        ['off', 'HTTP'],
        ['manual', 'HTTPS · 已有证书'],
        ['auto', 'HTTPS · Caddy 自动申请和续期'],
      ],
      site.tls || defaults.tls || 'off',
    ),
    field('port', '监听端口', site.port || defaults.port || 8080, 'number', {
      min: 1,
      max: 65535,
      hint: '确认端口空闲。对外提供服务还需设置 DNS 和防火墙。',
    }),
    check('loopback', '只监听本机 127.0.0.1，供 OpenResty 转发', !!site.loopback, {
      when: (s) => s.tls === 'off' && s.type !== 'redirect',
      hint: '使用 1024 以上的独立端口。可在 Xray 页将此网站关联到 HTTPS 入口。',
    }),
    check('force', '将 HTTP 请求永久跳转到 HTTPS', !!site.force, { when: (s) => s.tls !== 'off' }),
    field('plainPort', '跳转来源端口', site.plainPort || 80, 'number', {
      min: 1,
      max: 65535,
      when: (s) => s.tls !== 'off' && s.force,
      hint: '保留绑定域名、原路径与查询参数，使用 308 跳转。',
    }),
    opt('cert', '选择证书', [['', '请先在证书页导入或创建'], ...list], site.cert || '', {
      when: (s) => s.tls === 'manual',
    }),
    area('targets', '代理目标', site.targets?.join('\n') || defaults.target || 'http://127.0.0.1:3000', {
      rows: 3,
      when: (s) => s.type === 'proxy',
      hint: '每行一个上游。多个目标按轮询分流，默认只允许本机高端口。',
    }),
    opt(
      'balance',
      '多上游分流策略',
      [
        ['round_robin', '轮询'],
        ['least_conn', '最少连接'],
        ['first', '顺序主备'],
        ['random', '随机'],
      ],
      site.balance || 'round_robin',
      { when: (s) => s.type === 'proxy' },
    ),
    optional('health', '主动健康检查路径', site.health || '', 'text', {
      when: (s) => s.type === 'proxy',
      placeholder: '例如 /health',
      hint: '留空仅使用被动检查。填写后每 30 秒检查一次，超时为 3 秒。',
    }),
    field('redirect', '跳转目标', site.redirect || '', 'url', {
      when: (s) => s.type === 'redirect',
      placeholder: 'https://example.org',
      hint: '使用 308，保留原路径和查询串。',
    }),
    opt(
      'template',
      '页面模板',
      [['', '默认欢迎页'], ...info.templates.map((t) => [t.id, t.name])],
      defaults.template || '',
      { required: false, when: (s) => s.type === 'static' && !edit, hint: '仅新建目录时写入 index.html。' },
    ),
    check('spa', '为单页应用回退到 index.html', site.spa || false, { when: (s) => s.type === 'static' }),
    routes.node,
    check('guard', '限制敏感文件路径和过大的请求体', site.guard !== false),
    check('gzip', '启用 Gzip 压缩', site.gzip !== false),
  ];
  const m = form(
    edit ? '编辑网站' : '创建网站',
    params,
    async (p) => {
      if (p.tls !== 'off' || p.type === 'redirect') p.loopback = false;
      if (p.type === 'static') p.routes = routes.values();
      if (p.tls === 'manual') {
        const selected = info.certs.find((x) => x.id === p.cert);
        const patterns = (selected?.domains || '')
          .replaceAll('DNS:', '')
          .replaceAll('IP Address:', '')
          .split(',')
          .map((x) => x.trim());
        if (
          selected &&
          selected.domains.includes('DNS:') &&
          p.domains
            .split(/[\s,，]+/)
            .filter(Boolean)
            .some((t) => !patterns.some((v) => domainMatches(v, t)))
        )
          throw Error('该证书的域名与站点不符。');
      }
      await change(
        'sites.save',
        { ...p, id: site.id },
        p.tls === 'auto' ? '已提交给 Caddy，签发状态请查看证书页。' : '网站配置已生效',
      );
    },
    {
      submit: edit ? '保存并应用' : '发布网站',
      changed: (values) => routes.show(values.type === 'static'),
      intro: '自动证书需要公网 DNS 指向本机，并允许访问验证端口。请先确认你有权管理所填域名。',
    },
  );
  m.inputs.tls.addEventListener('change', () => {
    m.inputs.port.value = m.inputs.tls.value === 'off' ? defaults.port || 8080 : 443;
  });
  return m;
}
const linesView = (logs) =>
  table(
    [
      ['时间', (x) => stamp(x.at, true), 'at'],
      ['站点', 'name'],
      ['方法', 'method'],
      ['状态码', 'status'],
      ['响应大小', (x) => bytes(x.bytes), 'bytes'],
      ['耗时', (x) => x.time + ' ms', 'time'],
    ],
    logs,
    { empty: '暂无请求', simple: true },
  );
export async function siteList() {
  const version = C.version;
  const info = await api('sites.list');
  if (C.version !== version) return;
  const { rows, ready } = info;
  const create = () => siteForm(info, {}, C.params);
  const more = (s) => {
    const url = address(s);
    const m = modal(
      '网站详情',
      stack(
        kv([
          ['站点名称', s.name],
          [
            '访问地址',
            row(
              code(url),
              ib('copy', '复制访问地址', () => copy(url)),
            ),
          ],
          ['绑定域名', s.domains.join('、')],
          ['监听范围', s.loopback ? '仅本机' : '全部接口'],
          ...(info.edge?.originSite === s.id
            ? [['关联入口', link('Xray 联动 · ' + info.edge.domain, () => go('xray'))]]
            : []),
          ['类型', typeNames[s.type]],
          ['协议', certtype[s.tls]],
          ['HTTP 跳转', s.force ? '端口 ' + s.plainPort + ' → ' + s.port : '关闭'],
          ['代理目标', s.targets?.join('、') || '—'],
          ['创建于', stamp(s.created)],
          ['写保护', s.locked ? '已开启' : '未开启'],
        ]),
        !!s.routes?.length &&
          pane(
            '路径代理',
            table(
              [
                ['路径前缀', 'path'],
                ['代理目标', 'target'],
                ['转发方式', (rule) => (rule.strip ? '剥离前缀' : '保留前缀')],
              ],
              s.routes,
              { simple: true },
            ),
          ),
        toolbar(
          b('本机检查', async () => {
            const result = await api('sites.check', { id: s.id });
            show('访问结果', result);
          }),
          b('生效配置', async () => show('Caddy 站点配置', await api('sites.config', { id: s.id }), 'large')),
          b('网站防护', () => go('waf', { id: s.id })),
          b('访问日志', async () =>
            show('访问日志', linesView(await api('sites.logs', { id: s.id })), 'large'),
          ),
          s.type === 'static' &&
            b('文件快照', async () => {
              await change('snapshots.create', { id: s.id }, '快照已保存', false);
              m.close();
              go('settings', { tab: 'snapshots' });
            }),
        ),
      ),
    );
    m.foot.append(
      b('关闭', m.close),
      b('网站监控', () => go('analytics', { id: s.id })),
      b(
        '配置网站',
        () => {
          m.close();
          siteForm(info, s);
        },
        'primary',
      ),
    );
  };
  if (C.params.inspect) {
    const found = rows.find((s) => s.id === C.params.inspect);
    delete C.params.inspect;
    if (found)
      queueMicrotask(() => {
        if (C.version === version) more(found);
      });
    else toast('网站已不在列表中，请核对当前资源。', 'error');
  }
  if (C.params.create) {
    C.params.create = false;
    queueMicrotask(create);
  }
  return stack(
    !ready && blocked('web', '网站配置和文件仍保留。请检查 Caddy service 与本地控制接口。'),
    info.edge?.unavailable && tip('无法读取 Xray 联动关系。请先核对联动状态再修改站点。', 'warn'),
    table(
      [
        ['站点名称', (s) => link(s.name, () => more(s)), 'name'],
        [
          '域名 / 端口',
          (s) =>
            D('', s.domains[0] + ':' + s.port, s.domains.length > 1 && small('　+' + (s.domains.length - 1))),
        ],
        [
          '类型',
          (s) =>
            D('', typeNames[s.type], !!s.routes?.length && small('　' + s.routes.length + ' 条路径代理')),
        ],
        ['状态', (s) => status(s.active ? '已启用' : '已停用', s.active ? 'ok' : '')],
        ['证书', (s) => info.edge?.originSite === s.id
          ? link('Xray 联动', () => go('xray'))
          : s.loopback ? '本机 HTTP' : certtype[s.tls]],
        [
          '操作',
          (s) =>
            actions(
              link('配置', () => siteForm(info, s)),
              s.type === 'static' && link('文件', () => go('files', { path: 'sites/' + s.name })),
              link(s.active ? '停用' : '启用', () =>
                confirmAction((s.active ? '停用' : '启用') + '网站', address(s), () =>
                  change('sites.toggle', { id: s.id }, '状态已更新'),
                ),
              ),
              link('详情', () => more(s)),
              link(
                '删除',
                () =>
                  remove(
                    '删除网站',
                    '移除站点配置，保留网站目录与证书。',
                    'sites.delete',
                    { id: s.id },
                    s.name,
                  ),
                'danger',
              ),
            ),
        ],
      ],
      rows,
      {
        tools: toolbar(
          b('创建网站', create, 'primary', 'plus'),
          b('网站监控', () => go('analytics'), '', 'activity'),
          b('证书管理', () => go('certs'), '', 'shield-check'),
        ),
        empty: '还没有网站',
        hint: '可以创建静态站、反向代理或重定向。',
        cta: b('创建第一个网站', create, 'secondary'),
      },
    ),
  );
}
async function certificatePage() {
  const { rows, automatic, edge } = await api('certs.list');
  const linked = (cert) => edge?.certId === cert.id;
  const linkNote = (cert) => linked(cert) && tip(
    'Xray 联动使用此证书的独立副本。换证后请在联动页编辑配置，选择新证书并确认应用。', 'warn');
  const pemFields = () => [
    area('certificate', '证书与中间证书链', '', { rows: 6, mono: true }),
    area('privateKey', '匹配的无口令私钥', '', { rows: 6, mono: true, sensitive: true }),
  ];
  const bindings = (cert) =>
    cert.bindings.length
      ? table(
          [
            ['站点', 'name'],
            ['域名', (s) => s.domains.join('、')],
            ['端口', 'port'],
            ['状态', (s) => status(s.active ? '已启用' : '已停用', s.active ? 'ok' : '')],
            ['写保护', (s) => (s.locked ? status('已开启', 'warn') : '关闭')],
          ],
          cert.bindings,
          { simple: true },
        )
      : small('当前没有绑定站点。');
  function replace(cert, mode) {
    const self = mode === 'generate';
    const count = cert.bindings.length;
    const locked = cert.bindings.some((site) => site.locked);
    if (locked) {
      show(
        '请先解除站点写保护',
        stack(
          tip('更新会同时切换下列所有站点。请到网站防篡改页面解除写保护后再试。', 'warn'),
          bindings(cert),
        ),
      );
      return;
    }
    form(
      self ? '重新签发自签证书' : '更新 PEM 证书',
      [
        field('name', '新证书名称', cert.name.slice(0, 43) + ' · ' + stamp(Date.now()), 'text', {
          maxLength: 64,
        }),
        ...(self ? [] : pemFields()),
        check(
          'confirm',
          count ? '我已核对以上 ' + count + ' 个站点，确认全部切换到新证书' : '确认新增证书并保留原证书',
          false,
          { required: true },
        ),
      ],
      (values) =>
        change(
          'certs.replace',
          { ...values, id: cert.id, scope: cert.scope, mode },
          count ? '已更新 ' + count + ' 个站点的证书，旧证书已保留' : '已新增证书，旧证书已保留',
        ),
      {
        intro: stack(
          kv([
            ['原证书', cert.name],
            ['有效期至', stamp(cert.until)],
            ['原指纹', code(cert.fingerprint)],
          ]),
          strong('涉及站点（' + count + '）'),
          bindings(cert),
          linkNote(cert),
          tip(
            self
              ? '将为 ' +
                  cert.domain +
                  ' 重新生成密钥和自签证书，有效期一年。使用旧证书的客户端需要重新信任新证书。'
              : '请按站点证书、中间证书的顺序粘贴 PEM 内容。私钥仅保存在服务器上，无法从面板下载。',
            self ? 'warn' : 'info',
          ),
          small(
            count
              ? '新证书必须覆盖全部域名。停用站点会更新绑定并保持停用。旧证书保留，可在网站配置中手动切回仍有效的旧证书。'
              : '仅新增证书，保留原证书。可在网站配置中选择要使用的证书。',
          ),
        ),
        submit: count ? '确认更新并切换' : '确认新增证书',
      },
    );
  }
  const generate = () =>
    form(
      '生成自签证书',
      [field('name', '证书名称'), field('domain', '域名或 IPv4')],
      (p) => change('certs.generate', p, '已生成证书'),
      { intro: '适合内部验证，有效期一年。浏览器默认不信任自签证书。', submit: '生成' },
    );
  const add = () =>
    form(
      '导入 PEM 证书',
      [field('name', '证书名称'), ...pemFields()],
      (p) => change('certs.import', p, '证书已导入'),
      { submit: '导入', intro: '证书链放在上方，私钥单独保存在本机。面板不提供私钥下载。' },
    );
  return stack(
    table(
      [
        ['名称', 'name'],
        ['域名', 'domains'],
        ['来源', (c) => (c.type === 'generate' ? '自签' : '导入')],
        ['绑定站点', (c) => linked(c)
          ? row(String(c.bindings.length), link('Xray 联动', () => go('xray')))
          : c.bindings.length],
        [
          '有效期至',
          (c) => status(stamp(c.until).slice(0, 10), c.until - Date.now() < 21 * 86400000 ? 'warn' : 'ok'),
          'until',
        ],
        [
          '操作',
          (c) =>
            actions(
              link('详情', () =>
                show(
                  '证书详情',
                  stack(
                    kv([
                      ['使用者', c.subject],
                      ['颁发者', c.issuer],
                      ['域名', c.domains],
                      ['生效', stamp(c.from)],
                      ['到期', stamp(c.until)],
                      ['SHA-256', code(c.fingerprint)],
                    ]),
                    strong('绑定站点'),
                    bindings(c),
                    linkNote(c),
                  ),
                ),
              ),
              link('更新 PEM', () => replace(c, 'import')),
              c.type === 'generate' && link('重新签发', () => replace(c, 'generate')),
              link('下载公钥证书', async () =>
                download(c.name + '.crt', await api('certs.download', { id: c.id })),
              ),
              link(
                '删除',
                () =>
                  remove(
                    '删除证书',
                    '将删除证书及对应私钥。已绑定证书不能删除。',
                    'certs.delete',
                    { id: c.id },
                    c.name,
                  ),
                'danger',
              ),
            ),
        ],
      ],
      rows,
      {
        tools: toolbar(b('导入证书', add, 'primary', 'upload'), b('自签证书', generate, '', 'shield-check')),
        empty: '暂无已导入或自签的站点证书',
      },
    ),
    edge?.unavailable && tip('无法确认联动证书。请在更换证书前核对 Xray 联动状态。', 'warn'),
    pane(
      '自动申请与续期',
      table(
        [
          ['网站', 'site'],
          ['域名', 'domain'],
          ['颁发者', 'issuer'],
          ['有效期至', (x) => (x.until ? stamp(x.until) : x.active ? '等待签发或未找到' : '站点已停用')],
        ],
        automatic,
        {
          simple: true,
          empty: '未开启自动证书',
          hint: '在网站配置里选择 HTTPS 自动申请，Caddy 将负责签发和续期。',
        },
      ),
      link('网站管理', () => go('sites')),
    ),
  );
}
export function templatesPage(compose = false) {
  const op = compose ? 'stacks' : 'templates';
  const sample = compose
    ? 'services:\n  web:\n    image: nginx:alpine\n    ports:\n      - "8080:80"\n'
    : '<!doctype html>\n<html lang="zh-CN">\n<meta charset="utf-8">\n<title>{{domain}}</title>\n<h1>{{domain}}</h1>\n</html>\n';
  const edit = (t = {}) =>
    form(
      t.id ? '编辑模板' : '创建模板',
      [
        field('name', '模板名称', t.name),
        area('content', compose ? 'Compose YAML' : '首页 HTML', t.content || sample, {
          rows: 14,
          mono: true,
          hint: compose
            ? '支持镜像、端口、网络、命名卷、资源配额和启动命令。'
            : '发布时将 {{domain}} 替换为首个域名。',
        }),
      ],
      (p) => change(op + '.save', { id: t.id, ...p }, '模板已保存'),
      { size: 'large' },
    );
  return api(op + '.list').then((rows) =>
    table(
      [
        ['模板名称', 'name'],
        ['更新时间', (v) => stamp(v.updated), 'updated'],
        [
          '操作',
          (t) =>
            actions(
              link('编辑', () => edit(t)),
              link('使用', () =>
                compose
                  ? go('docker', { tab: 'compose', content: t.content })
                  : go('sites', { create: true, template: t.id }),
              ),
              link(
                '删除',
                () => remove('移除模板', '不会改变已经发布的项目。', op + '.delete', { id: t.id }, t.name),
                'danger',
              ),
            ),
        ],
      ],
      rows,
      {
        tools: b('创建模板', () => edit(), 'primary', 'plus'),
        empty: '暂无自定义模板',
        hint: compose ? '将经常使用的编排内容保存为模板。' : '创建网站时可以直接使用模板中的首页。',
      },
    ),
  );
}
async function dnsPage() {
  const rows = await api('dns.list');
  const options = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS'];
  const fields = (x = {}, cloud = false) =>
    [
      opt('type', '类型', options, x.type || 'A'),
      field('name', '完整记录名', x.name || '', 'text', { placeholder: 'www.example.com' }),
      field('content', '记录值', x.content || ''),
      field('ttl', 'TTL（秒）', x.ttl || 300, 'number', { min: 1, max: 86400 }),
      field('priority', 'MX 优先级', x.priority ?? 10, 'number', { when: (v) => v.type === 'MX' }),
      cloud &&
        check('proxied', '启用 Cloudflare 代理', x.proxied || false, {
          when: (v) => ['A', 'AAAA', 'CNAME'].includes(v.type),
        }),
    ].filter(Boolean);
  const edit = (x = {}) =>
    form(x.id ? '修改本地记录' : '新建本地记录', fields(x), (p) =>
      change('dns.save', { ...p, id: x.id }, '已保存本地记录'),
    );
  const lookup = (item = {}) =>
    form(
      '查询 DNS',
      [
        field('name', '域名', item.name || ''),
        opt('type', '查询类型', [...options, 'CAA', 'SOA'], item.type || 'A'),
      ],
      async (p) => {
        const result = await api('dns.lookup', p);
        dump('DNS 查询结果', result);
      },
      { submit: '查询' },
    );
  if (C.params.lookup) {
    delete C.params.lookup;
    queueMicrotask(() => lookup());
  }
  function connect() {
    form(
      '管理 Cloudflare DNS',
      [field('zone', 'Zone ID'), pass('token', 'API 令牌')],
      async (p) => {
        const records = await api('dns.cloudList', p);
        const shell = D('stack');
        const dialog = show('Cloudflare · 云端记录', shell, 'large');
        let auth = p,
          page = 1;
        dialog.dialog.addEventListener('close', () => {
          auth = null;
        });
        const refresh = async () => paint(await api('dns.cloudList', { ...auth, page }));
        const save = (x = {}) =>
          form(
            '发布到 Cloudflare',
            fields(x, true),
            async (values) => {
              await api('dns.cloudSave', { ...auth, id: x.id, ...values });
              await refresh();
            },
            { intro: tip('操作将直接修改这个区域的公网 DNS。', 'warn'), submit: '确认发布' },
          );
        const paint = ({ rows, pages }) =>
          shell.replaceChildren(
            table(
              [
                ['类型', 'type'],
                ['记录名', 'name'],
                ['记录值', 'content'],
                ['TTL', 'ttl'],
                [
                  '操作',
                  (x) =>
                    options.includes(x.type)
                      ? actions(
                          link('编辑', () => save(x)),
                          link(
                            '删除',
                            () =>
                              remove(
                                '删除云端记录',
                                '将从 Cloudflare 删除公网 DNS 记录。',
                                'dns.cloudDelete',
                                { ...auth, id: x.id },
                                x.name,
                                refresh,
                              ),
                            'danger',
                          ),
                        )
                      : '只读',
                ],
              ],
              rows,
              {
                tools: toolbar(
                  b('新增云端记录', () => save(), 'primary'),
                  page > 1 &&
                    b('上一批', () => {
                      page--;
                      return refresh();
                    }),
                  small('第 ' + page + ' / ' + (pages || 1) + ' 批'),
                  page < pages &&
                    b('下一批', () => {
                      page++;
                      return refresh();
                    }),
                ),
              },
            ),
          );
        paint(records);
      },
      {
        intro: '令牌只在本次窗口操作中使用，后端不保存。需要对应域名的 DNS 读取或修改权限。',
        submit: '读取记录',
      },
    );
  }
  return stack(
    tip('本地记录用于规划与导出。需要实际修改公网解析时，请使用 Cloudflare 管理。'),
    table(
      [
        ['记录名', 'name'],
        ['类型', 'type'],
        ['记录值', 'content'],
        ['TTL', 'ttl'],
        [
          '操作',
          (x) =>
            actions(
              link('编辑', () => edit(x)),
              link('查询', () => lookup(x)),
              link(
                '删除',
                () => remove('删除本地记录', '这不会影响公网 DNS。', 'dns.delete', { id: x.id }),
                'danger',
              ),
            ),
        ],
      ],
      rows,
      {
        tools: toolbar(
          b('新建记录', () => edit(), 'primary', 'plus'),
          b('查询 DNS', () => lookup()),
          b('导出区域文件', async () => download('mypanel.zone', await api('dns.export'))),
          b('Cloudflare 管理', connect, 'secondary', 'cloud'),
        ),
        empty: '尚无本地记录',
      },
    ),
  );
}
export async function render(route) {
  const body = await { sites: siteList, certs: certificatePage, dns: dnsPage, templates: templatesPage }[
    route
  ]();
  return stack(webTabs(route), body);
}
