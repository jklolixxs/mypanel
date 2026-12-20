import {
  C,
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
  duration,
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
  onLeave,
  api,
  select,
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
  failed,
  download,
  csv,
  copy,
  actions,
  toolbar,
  navTabs,
  table,
  uploadBundle,
  verifiedDownload,
} from './common.js';
import { instanceAction, stateOf } from './docker.js';
const engines = [
  ['mysql', 'MySQL', 3306],
  ['postgres', 'PostgreSQL', 5432],
  ['redis', 'Redis', 6379],
  ['mongo', 'MongoDB', 27017],
];
const db = (op, input = {}) => api('docker.db.' + op, input);
const label = (k) => engines.find((x) => x[0] === k)?.[1];
const jump = (engine, extra = {}) => go('database', { engine, ...extra });
const nameField = (label = '数据库名称') =>
  field('name', label, '', 'text', { maxLength: 39, hint: '小写字母开头，可包含数字和下划线。' });
const passwordField = () =>
  pass('password', '密码', {
    minLength: 16,
    maxLength: 90,
    hint: '16–90 位。请用密码管理器生成并保存，允许字母、数字及 _ @ ! % + . - 。',
  });
const action = (op, p, msg, cb) => change('docker.db.' + op, p, msg, cb);
function install(kind) {
  const spec = engines.find((x) => x[0] === kind);
  form(
    '安装 ' + spec[1],
    [
      field('name', '实例名称', kind + '-01'),
      field('port', '本机映射端口', spec[2], 'number', { min: 1024, max: 65535 }),
      passwordField(),
      optional('memory', '限制内存（MiB）', '', 'number', {
        min: 128,
        max: 131072,
        hint: '留空由容器自行使用。请为数据库预留足够内存。',
      }),
    ],
    (p) =>
      action('install', { ...p, engine: kind }, '已创建容器。首次启动需要初始化数据库。', (r) =>
        jump(kind, { id: r.id }),
      ),
    {
      submit: '安装实例',
      pending: '正在准备数据库…',
      intro: tip('只绑定本机地址。连接凭据以受限文件保存在服务器上，不会通过面板再次显示。'),
    },
  );
}
function connection(x) {
  const m = show(
    '连接信息',
    stack(
      kv([
        ['数据库类型', label(x.engine)],
        ['实例名称', x.name],
        ['本机地址', code('127.0.0.1')],
        ['端口', x.port],
        ['管理用户', x.user],
        ['镜像', x.image],
        ['持久卷', code(x.volume)],
      ]),
      tip('密码为安装时设定的值。远程连接请使用受控的 SSH 隧道，或在终端使用对应的数据库客户端。'),
    ),
  );
  m.foot.prepend(b('复制地址', () => copy('127.0.0.1:' + x.port)));
}
function configuration(x) {
  const m = show(
    '实例设置',
    stack(
      kv([
        ['名称', x.name],
        ['状态', stateOf(x.state)],
        ['容器', code(x.container)],
        ['创建于', stamp(x.created)],
        ['数据卷', x.volume],
      ]),
      toolbar(
        b('容器详情', () => {
          m.close();
          go('docker', { tab: 'containers', name: x.name });
        }),
        b(
          '移除实例',
          () =>
            remove(
              '移除数据库实例',
              '请先停止实例。将移除容器并保留数据卷、私有凭据文件和已有备份。',
              'docker.db.remove',
              { id: x.id },
              x.name,
            ),
          'danger',
        ),
      ),
    ),
  );
}
function backupForm(x, name) {
  return confirmAction(
    '备份 ' + name,
    '在服务器保存 ' + label(x.engine) + ' 的独立备份。单个备份上限为 64 MiB。',
    () => action('backup', { id: x.id, name }, '备份已完成', false),
    { submit: '立即备份' },
  );
}
function importForm(x, name, changed) {
  const hint = {
    mysql: 'mysqldump SQL 文件',
    postgres: 'pg_dump custom 格式',
    redis: 'mypanel 导出的 JSON',
    mongo: 'mongodump gzip archive',
  }[x.engine];
  const progress = D('');
  form(
    '导入备份',
    [
      field('name', x.engine === 'redis' ? '源逻辑库编号' : '源数据库名', name || ''),
      field('file', '备份文件', '', 'file', { hint: hint + '，不超过 64 MiB。' }),
      progress,
    ],
    (p, m) =>
      uploadBundle(p.file, 'backup', m.dialog, progress, (ref) =>
        action('import', { id: x.id, name: p.name, ref }, '已加入备份列表', changed),
      ),
    {
      intro: tip(
        '仅导入自己创建并核验过的备份。导入后请在备份列表选择“恢复”，不会立即执行文件内容。',
        'warn',
      ),
      submit: '导入',
    },
  );
}
function fetchBackup(r) {
  const ext = { mysql: '.sql', postgres: '.dump', redis: '.json', mongo: '.archive.gz' }[r.engine];
  return verifiedDownload('下载备份', r.name + '-' + r.created + ext, r, (offset) =>
    db('download', { backup: r.id, offset }),
  );
}
async function backups(x, selected) {
  const holder = D('stack');
  const m = show('备份列表 · ' + label(x.engine), holder, 'large');
  async function redraw() {
    const rows = await db('backups', { engine: x.engine });
    const filtered =
      selected !== undefined ? rows.filter((v) => v.instance === x.id && v.name === selected) : rows;
    const restore = (item) => {
      form(
        '恢复到 ' + x.name,
        [
          field(
            'name',
            x.engine === 'redis' ? '空的目标逻辑库编号（0–15）' : '目标新库名称',
            x.engine === 'redis' ? '' : item.name + '_restore',
          ),
        ],
        (p) => action('restore', { id: x.id, backup: item.id, ...p }, '数据已恢复'),
        {
          intro: tip('仅使用可信备份。系统会拒绝覆盖已有数据库。Redis 逻辑库必须为空。', 'warn'),
          submit: '确认恢复',
        },
      );
    };
    holder.replaceChildren(
      table(
        [
          ['来源', 'source'],
          ['库名', 'name'],
          ['备份时间', (r) => stamp(r.created, true), 'created'],
          ['大小', (r) => bytes(r.size), 'size'],
          [
            '操作',
            (r) =>
              actions(
                link('恢复', () => restore(r)),
                link('摘要', () => show('SHA-256', r.sha)),
                link('下载', () => fetchBackup(r)),
                link(
                  '删除',
                  () =>
                    remove(
                      '删除备份',
                      '此备份文件将被永久删除。',
                      'docker.db.deleteBackup',
                      { backup: r.id },
                      null,
                      redraw,
                    ),
                  'danger',
                ),
              ),
          ],
        ],
        filtered,
        {
          tools: toolbar(
            b('导入备份', () => importForm(x, selected, redraw), 'primary', 'upload'),
            selected !== undefined &&
              b('显示所有备份', () => {
                selected = undefined;
                return redraw();
              }),
          ),
          empty: '没有匹配的备份',
        },
      ),
    );
  }
  try {
    await redraw();
  } catch (e) {
    holder.append(failed(e, redraw));
  }
}
async function users(x, names) {
  const holder = D('stack');
  show('用户管理 · ' + x.name, holder, 'large');
  const redraw = async () => {
    const all = await db('users', { id: x.id });
    const add = () => {
      if (!names.length && x.engine !== 'redis') return toast('请先创建数据库。', 'error');
      form(
        '创建受限用户',
        [
          field('user', '用户名'),
          passwordField(),
          ...(x.engine === 'redis' ? [] : [opt('name', '授权数据库', names)]),
        ],
        (p) => action('userAdd', { id: x.id, ...p }, '已创建用户', redraw),
        {
          intro:
            x.engine === 'redis'
              ? tip('仅可读写“用户名:”开头的键。ACL 变更会持久化到该实例的配置目录。')
              : '授予所选业务库的读写权限。请勿使用保留名称。',
          submit: '创建',
        },
      );
    };
    holder.replaceChildren(
      table(
        [
          ['用户名', 'name'],
          [
            '操作',
            (u) =>
              actions(
                link('修改密码', () =>
                  form(
                    '修改用户密码 · ' + u.name,
                    [passwordField()],
                    (p) => action('userPassword', { id: x.id, user: u.name, ...p }, '密码已更改', redraw),
                    { intro: tip('修改后，请同步更新使用这个用户的应用配置。', 'warn') },
                  ),
                ),
                link(
                  '移除',
                  () =>
                    remove(
                      '移除用户',
                      '将撤销面板分配的权限。拥有其他数据库资源的角色可能需要手动处理。',
                      'docker.db.userRemove',
                      { id: x.id, user: u.name },
                      u.name,
                      redraw,
                    ),
                  'danger',
                ),
              ),
          ],
        ],
        all.map((name) => ({ name })),
        { tools: b('创建用户', add, 'primary', 'plus'), empty: '暂无普通用户' },
      ),
    );
  };
  try {
    await redraw();
  } catch (e) {
    holder.append(failed(e, redraw));
  }
}
const typeChoices = [
  ['varchar', '短文本 · 255 字符'],
  ['text', '长文本'],
  ['integer', '整数'],
  ['decimal', '小数 · 两位小数'],
  ['boolean', '布尔值'],
  ['date', '日期'],
];
const tableField = (name = '') =>
  field('table', '表名', name, 'text', {
    maxLength: 39,
    placeholder: '例如 products',
    hint: '小写字母开头，仅限小写字母、数字和下划线，最长 39 位。',
  });
function createTable(base, refresh) {
  const list = D('stack'),
    items = new Set(),
    addButton = b('添加字段', () => add(), '', 'plus');
  let serial = 0;
  const update = () => {
    addButton.disabled = items.size >= 24;
    for (const entry of items) entry.remove.disabled = items.size === 1;
  };
  function add(initial = '') {
    if (items.size >= 24) return;
    const i = serial++;
    const name = E('input', {
      name: 'column' + i,
      value: initial,
      placeholder: '例如 title',
      required: true,
      pattern: '[a-z][a-z0-9_]{0,38}',
      maxLength: 39,
      spellcheck: false,
    });
    const type = select(typeChoices, 'varchar', null, '字段类型');
    type.name = 'type' + i;
    const nullable = E('input', { type: 'checkbox', name: 'nullable' + i });
    const remove = link(
      '移除字段',
      () => {
        items.delete(entry);
        line.remove();
        update();
      },
      'danger',
    );
    const entry = { name, type, nullable, remove };
    const line = D(
      'grid cols3',
      E('label', 'field', '字段名', name),
      E('label', 'field', '类型', type),
      split(E('label', 'check-line', nullable, '允许 NULL'), remove),
    );
    list.append(line);
    items.add(entry);
    update();
    if (!initial) name.focus();
  }
  add('title');
  return form(
    '创建表 · ' + base.name,
    [tableField(), split(strong('业务字段'), addButton), list],
    (p) => {
      const columns = [...items].map((f) => ({
        name: f.name.value,
        type: f.type.value,
        nullable: f.nullable.checked,
      }));
      return action(
        'browse',
        { ...base, action: 'createTable', table: p.table, columns },
        '表已创建',
        refresh,
      );
    },
    {
      intro: '自动添加自增主键 id。可添加 1–24 个业务字段，命名规则与表名相同。',
      submit: '创建表',
      size: 'large',
    },
  );
}
function showStructure(name, schema) {
  const columnMap = [
    ['列名', (c) => code(c.name)],
    ['数据类型', 'type'],
    ['允许 NULL', (c) => (c.nullable ? '是' : '否')],
    [
      '属性',
      (c) =>
        [c.primary && '主键', c.generated ? '自动生成' : c.hasDefault && '有默认值']
          .filter(Boolean)
          .join(' · ') || '—',
    ],
    ['表单录入', (c) => (c.input ? '可填写' : '只读')],
  ];
  show(
    '表结构 · ' + name,
    stack(
      small('共 ' + schema.columns.length + ' 列'),
      table(columnMap, schema.columns, { size: 50, simple: true }),
      !schema.canInsert &&
        tip('此对象仅支持浏览。表单支持最多 24 个可填写字段，其他类型的必填列请使用数据库客户端。'),
    ),
    'large',
  );
}
async function saveRecord(target, snapshot, operation, data, refresh) {
  try {
    return await action(
      'browse',
      { ...target, ...snapshot, ...data, action: operation },
      operation === 'deleteRow' ? '已删除一条记录' : '已更新一条记录',
      refresh,
    );
  } catch (e) {
    if (e.code === 409) await refresh();
    throw e;
  }
}
function deleteRow(target, primary, snapshot, refresh) {
  const id = snapshot.original[primary];
  return form(
    '删除记录 · ' + target.table,
    [field('confirm', '输入主键值 ' + id + ' 确认', '', 'text', { maxLength: 20, sensitive: true })],
    (p) => {
      if (p.confirm !== id) throw Error('输入内容与目标主键不符。');
      return saveRecord(target, snapshot, 'deleteRow', { confirm: p.confirm }, refresh);
    },
    {
      intro: tip(
        '将永久删除 ' + target.name + '.' + target.table + ' 中 ' + primary + ' = ' + id + ' 的记录。',
        'error',
      ),
      submit: '确认删除',
      size: 'small',
      danger: true,
    },
  );
}
function recordForm(target, schema, refresh, snapshot) {
  if (!snapshot && !schema.canInsert) return showStructure(target.table, schema);
  const original = snapshot?.original;
  const fields = [],
    columns = schema.columns.filter((c) => c.input && !(snapshot && c.primary));
  const defaults = new Map();
  columns.forEach((c, i) => {
    const k = 'value_' + c.name,
      mode = 'mode' + i,
      label = c.name + ' · ' + c.type;
    const choices = [['value', '填写值']];
    if (c.nullable) choices.push(['null', '写入 NULL']);
    if (!snapshot && c.hasDefault) choices.push(['default', '使用默认值']);
    if (['text', 'varchar'].includes(c.input)) choices.push(['empty', '写入空字符串']);
    const old = original?.[c.name];
    const initialMode = snapshot
      ? old === null
        ? 'null'
        : old === ''
          ? 'empty'
          : 'value'
      : c.hasDefault
        ? 'default'
        : 'value';
    if (choices.length > 1) fields.push(opt(mode, label, choices, initialMode));
    // HTML textareas normalize CRLF. Leave unchanged fields out of the
    // request so editing another column preserves the original line endings.
    let initial = old === null ? null : (old ?? '').replace(/\r\n?/g, '\n');
    if (c.input === 'boolean' && old != null) initial = old === '1' || old === 'true' ? 'true' : 'false';
    defaults.set(c.name, initial);
    const props = { when: (v) => !v[mode] || v[mode] === 'value', sensitive: true, maxLength: c.maxLength };
    const title = choices.length > 1 ? c.name + ' 的值' : label;
    if (c.input === 'text' || (c.input === 'varchar' && initial?.includes('\n')))
      fields.push(area(k, title, initial ?? '', { ...props, rows: 3 }));
    else if (c.input === 'boolean')
      fields.push(
        opt(
          k,
          title,
          [
            ['true', '是（true）'],
            ['false', '否（false）'],
          ],
          initial || 'true',
          props,
        ),
      );
    else
      fields.push(
        field(k, title, initial ?? '', c.input === 'date' ? 'date' : 'text', {
          ...props,
          placeholder: c.input === 'integer' ? '例如 42' : c.input === 'decimal' ? '例如 19.90' : undefined,
        }),
      );
  });
  return form(
    (snapshot ? '编辑记录 · ' : '插入记录 · ') + target.table,
    fields,
    (p) => {
      const values = Object.fromEntries(
        columns.flatMap((c, i) => {
          const mode = p['mode' + i];
          const value = mode === 'null' ? null : mode === 'empty' ? '' : p['value_' + c.name];
          if (mode === 'default' || (snapshot && defaults.get(c.name) === value)) return [];
          return [[c.name, value]];
        }),
      );
      if (snapshot) {
        if (!Object.keys(values).length) throw Error('没有要保存的修改。');
        return saveRecord(target, snapshot, 'updateRow', { values }, refresh);
      }
      return action('browse', { ...target, action: 'insert', values }, '已插入一条记录', refresh);
    },
    {
      intro: snapshot
        ? '主键 ' +
          schema.primary[0] +
          ' = ' +
          original[schema.primary[0]] +
          '。仅保存改动的字段。如果记录已变化，本次修改会停止。'
        : '每次写入一条记录，至少填写一列。自动生成列由数据库填写，整条记录限 64 KiB。',
      submit: snapshot ? '保存修改' : '插入记录',
    },
  );
}
function insertDocument(base, refresh) {
  return form(
    '插入文档',
    [
      field('table', '集合', base.table || 'records', 'text', { readonly: !!base.table, maxLength: 39 }),
      area('value', 'JSON 文档', '{\n  "title": "example"\n}', {
        mono: true,
        rows: 7,
        maxLength: 65536,
        sensitive: true,
      }),
    ],
    (p) => action('browse', { ...base, ...p, action: 'insert' }, '已写入文档', refresh),
    { submit: '插入文档' },
  );
}
const cellValue = (record, key) => (Object.hasOwn(record, key) ? record[key] : undefined);
const valueText = (value, pretty = false) =>
  value === undefined
    ? ''
    : value === null
      ? 'NULL'
      : typeof value === 'object'
        ? JSON.stringify(value, null, pretty ? 2 : 0)
        : String(value);
const labelText = (key) => (key.length > 48 ? key.slice(0, 47) + '…' : key || '（空字段名）');
function cellView(value, detail = false) {
  if (value === undefined) return small('未设置');
  if (value === null) return code('NULL');
  if (value === '') return small('空字符串');
  const text = valueText(value, detail);
  if (detail) return E('pre', null, text);
  return E('span', 'mono', text.length > 72 ? text.slice(0, 71) + '…' : text);
}
// The file is generated only after a user click, from the rows already on screen.
export function pageCsv(columns, rows) {
  const escape = (value) => {
    let s = valueText(value);
    if (/^[\s\p{Cf}\p{Cc}]*[=+\-@＝＋－＠\t\r\n]/u.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  const names = columns.map((c) => c.name);
  return (
    '\ufeff' +
    [names, ...rows.map((r) => names.map((key) => cellValue(r, key)))]
      .map((line) => line.map(escape).join(','))
      .join('\r\n')
  );
}
function rowDetails(target, record, index, mongo) {
  const data = Object.entries(record).map(([key, value]) => ({ key, value }));
  const title = target.table + ' · 第 ' + index + (mongo ? ' 个文档' : ' 行');
  show(
    title,
    table(
      [
        ['字段', (r) => code(r.key || '（空字段名）')],
        ['值', (r) => cellView(r.value, true)],
      ],
      data,
      { simple: true, size: 50 },
    ),
    'large',
  );
}
function primaryTools(data, apply) {
  const field = data.columns.find((c) => c.primary);
  const unsigned = field.type.endsWith(' unsigned');
  const input = E('input', {
    type: 'text',
    name: 'primaryKey',
    value: data.primaryKey ?? '',
    spellcheck: false,
    autocomplete: 'off',
    inputMode: unsigned ? 'numeric' : 'text',
    placeholder: '输入主键 ' + field.name,
    'aria-label': '按主键 ' + field.name + ' 查找',
  });
  const error = E('small', { role: 'alert', hidden: true });
  const search = b('查找', () => {
    const value = input.value;
    const bits = field.type.startsWith('bigint') ? 64 : 32;
    const parse = unsigned ? BigInt.asUintN : BigInt.asIntN;
    if (!/^(?:0|-?[1-9]\d{0,19})$/.test(value) || parse(bits, BigInt(value)) !== BigInt(value)) {
      error.textContent = '请输入有效的 ' + field.type + ' 主键值，不能有空格或多余的前导零。';
      error.hidden = false;
      input.focus();
      return;
    }
    return apply({ primaryKey: value, order: data.order });
  });
  input.oninput = () => {
    error.hidden = true;
  };
  input.onkeydown = (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      search.click();
    }
  };
  const order = select(
    [
      ['desc', '主键降序 · 最新优先'],
      ['asc', '主键升序 · 最早优先'],
    ],
    data.order,
    (order) => apply({ primaryKey: data.primaryKey, order }),
    '主键排序',
  );
  order.name = 'order';
  return stack(
    toolbar(
      order,
      D('search', icon('search', 16), input),
      search,
      data.primaryKey !== undefined && b('显示全部', () => apply({ order: data.order })),
    ),
    error,
  );
}
function browseTable(target, mongo) {
  const panel = D('stack'),
    m = show(target.name + ' / ' + target.table, panel, 'large');
  let request = 0;
  async function load(offset = 0, limit = 20, filters = {}) {
    const seq = ++request;
    const pageAt = (start, size = limit) => load(start, size, filters);
    const refresh = () => pageAt(offset);
    panel.replaceChildren(waiting('正在读取数据…'));
    m.body.scrollTop = 0;
    try {
      const data = await db('browse', { ...target, action: 'page', offset, limit, ...filters });
      if (!m.dialog.open || request !== seq) return;
      const { columns, rows, more, primary } = data;
      const locating = data.primaryKey !== undefined;
      const insert = () =>
        mongo ? insertDocument(target, () => load(0, limit)) : recordForm(target, data, () => load(0, limit));
      const downloadPage = () =>
        download(
          target.name + '-' + target.table + '-' + (offset + 1) + '-' + (offset + rows.length) + '.csv',
          pageCsv(columns, rows),
          false,
          'text/csv;charset=utf-8',
        );
      const tools = toolbar(
        (mongo || data.canInsert) && b(mongo ? '插入文档' : '插入记录', insert, 'primary', 'plus'),
        !mongo && b('表结构', () => showStructure(target.table, data)),
        b('刷新', refresh, '', 'refresh-cw'),
        rows.length > 0 && b('导出本页 CSV', downloadPage, '', 'download'),
      );
      const order = locating
        ? primary[0] + ' = ' + data.primaryKey + ' · 匹配 ' + rows.length + ' 条'
        : primary.length
          ? '按 ' + primary.join('、') + (data.order === 'asc' ? ' 升序' : ' 降序')
          : '没有主键，数据变动时分页顺序可能变化。';
      const prev = ib('chevron-left', '上一页', () => pageAt(offset - limit));
      const next = ib('chevron-right', '下一页', () => pageAt(offset + limit));
      prev.disabled = offset === 0;
      next.disabled = !more || offset + limit > 100000;
      const size = select(
        [1, 10, 20, 50].map((n) => [n, n + ' 条 / 页']),
        limit,
        (v) => pageAt(0, Number(v)),
        '每页条数',
      );
      const pager = D(
        'pager',
        small(rows.length ? '第 ' + (offset + 1) + '–' + (offset + rows.length) + ' 条' : '本页没有记录'),
        size,
        prev,
        S('page-count', '第 ' + (1 + offset / limit) + ' 页'),
        next,
      );
      const rowActions = (r) => {
        const detail = link('详情 ' + r.index, () => rowDetails(target, r.data, r.index, mongo));
        if (!data.canEdit) return detail;
        if (!r.version) return actions(detail, small('只读'));
        const snapshot = { original: r.data, version: r.version };
        const afterDelete = () => pageAt(rows.length === 1 && !more ? Math.max(0, offset - limit) : offset);
        return actions(
          detail,
          link('编辑', () => recordForm(target, data, refresh, snapshot)),
          link('删除', () => deleteRow(target, primary[0], snapshot, afterDelete), 'danger'),
        );
      };
      const view = table(
        [
          [data.canEdit ? '操作' : '行号', rowActions],
          ...columns.map((c) => [labelText(c.name), (r) => cellView(cellValue(r.data, c.name))]),
        ],
        rows.map((record, i) => ({ index: offset + i + 1, data: record, version: data.versions?.[i] })),
        {
          size: 50,
          simple: true,
          empty: locating ? '未找到该主键的记录' : mongo ? '暂无文档' : '暂无记录',
          hint: locating ? '请核对主键值，或选择“显示全部”。' : offset ? '可返回上一页。' : undefined,
        },
      );
      panel.replaceChildren(split(tools, small(order)));
      if (data.canLocate) panel.append(primaryTools(data, (query) => load(0, limit, query)));
      panel.append(view);
      if (!locating) panel.append(pager);
      if (!mongo && !data.canEdit)
        panel.append(small('编辑和删除仅适用于单列整数主键、字段类型受支持且没有触发器或级联操作的普通表。'));
      else if (data.versions?.includes(null))
        panel.append(small('标为只读的记录超过 64 KiB，或包含表单不支持的值。'));
      if (more && next.disabled) panel.append(tip('已达到面板浏览上限。更多记录请使用数据库客户端查询。'));
    } catch (e) {
      if (m.dialog.open && seq === request)
        panel.replaceChildren(
          failed(e, refresh),
          toolbar(
            (filters.primaryKey !== undefined || filters.order) && b('显示全部', () => load(0, limit)),
            offset > 0 && b('回到首页', () => pageAt(0)),
            limit > 1 && e.code === 413 && b('每页显示 1 条', () => pageAt(offset, 1)),
          ),
        );
    }
  }
  return load();
}
async function redisDetail(base, key) {
  const result = await db('browse', { ...base, key, action: 'detail' });
  if (result.type === 'none') return show('键详情', '该键已过期或不存在。');
  const string = result.type === 'string';
  const data = kv([
    ['键名', code(key)],
    ['类型', result.type],
    ['剩余有效期', result.ttl === -1 ? '永久' : duration(result.ttl)],
    [string ? '值大小' : '元素数量', result.size < 0 ? '未知' : string ? bytes(result.size) : result.size],
  ]);
  const box = stack(data);
  if (string) {
    if (result.binary) box.append(tip('该值包含二进制数据，无法按 UTF-8 文本预览。'));
    else {
      box.append(strong(result.truncated ? '值预览 · 前 64 KiB' : '值'), cellView(result.value, true));
      if (result.value && !result.truncated) box.append(row(b('复制值', () => copy(result.value))));
    }
  }
  show('键详情', box, 'large');
}
async function objects(x, name) {
  const base = { id: x.id, name },
    redis = x.engine === 'redis',
    mongo = x.engine === 'mongo';
  const holder = D('stack');
  const m = show((redis ? '逻辑库 ' : '数据库 ') + name, holder, 'large');
  async function redraw(cursor = '0', previous = []) {
    holder.replaceChildren(waiting('正在读取对象…'));
    try {
      const data = await db('inspect', { ...base, cursor });
      if (!m.dialog.open) return;
      const refresh = () => redraw();
      const setKey = () =>
        form(
          '设置字符串键',
          [
            field('key', '键名', '', 'text', { maxLength: 250 }),
            area('value', '值', '', { required: false, maxLength: 65536, sensitive: true }),
            optional('ttl', '有效期（秒）', '', 'number', { min: 1, max: 31536000 }),
          ],
          (p) => action('browse', { ...base, action: 'set', ...p }, '键已更新', refresh),
          { intro: tip('同名键的值与过期策略会被替换。', 'warn') },
        );
      const tools = toolbar(
        redis
          ? b('设置键值', setKey, 'primary')
          : mongo
            ? b('插入文档', () => insertDocument(base, refresh), 'primary')
            : b('创建表', () => createTable(base, refresh), 'primary', 'plus'),
        b('刷新', refresh, '', 'refresh-cw'),
        redis && previous.length > 0 && b('上一批', () => redraw(previous.at(-1), previous.slice(0, -1))),
        redis &&
          String(data.cursor) !== '0' &&
          b('扫描下一批', () => redraw(data.cursor, [...previous.slice(-49), cursor])),
      );
      const operations = ({ key }) => {
        if (redis)
          return actions(
            link('键详情', () => redisDetail(base, key)),
            link(
              '删除',
              () =>
                remove(
                  '删除 Redis 键',
                  '将删除该键及其值。',
                  'docker.db.browse',
                  { ...base, key, action: 'delete' },
                  key,
                  refresh,
                ),
              'danger',
            ),
          );
        const target = { ...base, table: key },
          schema = () => db('browse', { ...target, action: 'columns' });
        return actions(
          link('浏览数据', () => browseTable(target, mongo)),
          !mongo && link('表结构', async () => showStructure(key, await schema())),
          mongo
            ? link('插入文档', () => insertDocument(target, refresh))
            : link('插入记录', async () => recordForm(target, await schema(), refresh)),
        );
      };
      const items = (redis ? data.keys : data).map((key) => ({ key }));
      holder.replaceChildren(
        table(
          [
            [redis ? '键名' : mongo ? '集合' : '表名', 'key'],
            ['操作', operations],
          ],
          items,
          {
            tools,
            placeholder: redis ? '搜索本批键名' : mongo ? '搜索集合' : '搜索表名',
            empty: redis ? '本批没有键' : mongo ? '暂无集合' : '暂无表',
          },
        ),
      );
    } catch (e) {
      if (m.dialog.open) holder.replaceChildren(failed(e, () => redraw(cursor, previous)));
    }
  }
  await redraw();
}
function connectRemote(item) {
  const input = [
    pass('password', '数据库密码', { autocomplete: 'off' }),
    area('ca', '私有 CA 证书（可选）', '', {
      required: false,
      mono: true,
      rows: 4,
      hint: '使用系统内置受信任证书时留空。仅提交 PEM 格式的公开证书。',
    }),
  ];
  form(
    '连接 ' + item.name,
    input,
    async (values) => {
      let key = { id: item.id, ...values },
        selected;
      const result = await api('links.query', key);
      const box = D('stack'),
        m = show(item.name + ' · 只读', box, 'large');
      m.dialog.addEventListener('close', () => {
        key = null;
      });
      const list = async (database) => {
        if (!key) return;
        const data = await api('links.query', { ...key, database });
        selected = database;
        paint(data);
      };
      function paint(info) {
        const redis = item.engine === 'redis';
        box.replaceChildren(
          split(
            row(strong(label(item.engine)), code(info.version || '—'), status('TLS 已验证', 'ok')),
            toolbar(
              selected !== undefined && b('返回实例', () => list()),
              b('刷新', () => list(selected), '', 'refresh-cw'),
            ),
          ),
          table(
            [
              [
                selected !== undefined
                  ? item.engine === 'mongo'
                    ? '集合'
                    : '对象'
                  : redis
                    ? '逻辑库'
                    : '数据库',
                'name',
              ],
              ...(selected !== undefined ? [['类型', 'type']] : []),
              ...(redis || (selected !== undefined && item.engine === 'mysql')
                ? [[redis ? '键数量' : '估计行数', 'count']]
                : []),
              ...(selected === undefined ? [['操作', (x) => link('查看', () => list(x.name))]] : []),
            ],
            info.rows,
            {
              empty: redis ? '此实例没有可见的非空逻辑库' : '没有可见条目',
              tools: small(
                selected !== undefined
                  ? '当前数据库　' + selected
                  : '仅列出当前账号可见的资源，最多 1000 项。',
              ),
            },
          ),
        );
      }
      paint(result);
    },
    {
      intro:
        '连接 ' +
        item.username +
        '@' +
        item.host +
        ':' +
        item.port +
        '，必须使用与服务器证书匹配的 DNS 名称。密码只用于当前窗口内的读取。',
      submit: '连接',
      pending: '校验证书并登录…',
    },
  );
}
async function remote(engine) {
  const data = D('stack');
  show('远程服务器 · 连接簿', data, 'large');
  const refresh = async () => {
    const rows = (await api('links.list')).filter((x) => x.engine === engine);
    const edit = (x = {}) =>
      form(
        '登记远程数据库',
        [
          field('name', '名称', x.name),
          field('host', '地址', x.host),
          field('port', '端口', x.port || engines.find((a) => a[0] === engine)[2], 'number'),
          field('username', '用户名', x.username),
          ...(['postgres', 'mongo'].includes(engine)
            ? [
                optional(
                  'base',
                  engine === 'mongo' ? '认证数据库' : '初始数据库',
                  x.base || (engine === 'mongo' ? 'admin' : 'postgres'),
                ),
              ]
            : []),
        ],
        (p) => change('links.save', { ...p, id: x.id, engine }, '已保存', refresh),
      );
    data.replaceChildren(
      tip(
        '保存地址和用户名。通过 TLS 查询远程实例的版本、数据库和表或集合。远端写操作请使用受控的 SSH 终端。',
      ),
      table(
        [
          ['名称', 'name'],
          ['主机', 'host'],
          ['端口', 'port'],
          ['用户名', 'username'],
          [
            '操作',
            (x) =>
              actions(
                link('连接', () => connectRemote(x)),
                link('终端', () => go('terminal', { host: x.host })),
                link('编辑', () => edit(x)),
                link(
                  '删除',
                  () =>
                    remove('移除连接记录', '不会修改远程实例。', 'links.delete', { id: x.id }, null, refresh),
                  'danger',
                ),
              ),
          ],
        ],
        rows,
        { tools: b('添加服务器', () => edit(), 'primary') },
      ),
    );
  };
  await refresh();
}
async function instanceView(x) {
  const running = x.state === 'running',
    redis = x.engine === 'redis';
  const version = code(x.image);
  const control = pane(
    null,
    split(
      row(strong(label(x.engine)), stateOf(x.state), version),
      actions(
        link(running ? '停止' : '启动', () =>
          instanceAction({ ...x, id: x.container }, running ? 'stop' : 'start', running ? '停止' : '启动'),
        ),
        running && link('重启', () => instanceAction({ ...x, id: x.container }, 'restart', '重启')),
        link('设置', () => configuration(x)),
      ),
    ),
  );
  if (!running) return stack(control, empty('实例未运行', '启动实例后可管理数据库和用户。'));
  const data = D('stack', waiting('正在从实例同步…'));
  let retries = 0,
    timer,
    busy = false;
  const serial = C.version;
  onLeave(() => clearTimeout(timer));
  const renderList = async () => {
    if (busy || serial !== C.version) return;
    busy = true;
    clearTimeout(timer);
    try {
      const result = await db('catalog', { id: x.id }),
        rows = result.rows,
        names = rows.map((t) => t.name);
      version.textContent = result.version ? '版本 ' + result.version : x.image;
      const description = (v) =>
        optional('description', '描述', v || '', 'text', {
          maxLength: 180,
          placeholder: '记录用途或所属项目',
        });
      const annotate = (r) =>
        form('数据库描述 · ' + r.name, [description(r.description)], (p) =>
          action('describe', { id: x.id, name: r.name, ...p }, '描述已更新', renderList),
        );
      const create = () =>
        form(
          '创建数据库',
          [nameField(), description()],
          (p) => action('create', { id: x.id, ...p }, '数据库已创建', renderList),
          { submit: '创建' },
        );
      const tools = toolbar(
        !redis && b('创建', create, 'primary', 'plus'),
        b('连接信息', () => connection(x)),
        b('用户', () => users(x, names)),
        b('从服务器同步', renderList, '', 'refresh-cw'),
        b('终端', () => go('terminal', { database: x })),
        b('备份管理', () => backups(x)),
      );
      data.replaceChildren(
        table(
          [
            [
              redis ? '逻辑库' : '名称',
              (s) => link(redis ? 'DB ' + s.name : s.name, () => objects(x, s.name)),
              'name',
            ],
            ...(redis ? [['键数量', 'count']] : [['已授权用户', (s) => s.users.join('、') || '—']]),
            ['描述', (s) => link(s.description || '添加描述', () => annotate(s), 'description-cell')],
            ...(!redis ? [['创建时间', (s) => (s.created ? stamp(s.created) : '—'), 'created']] : []),
            [
              '操作',
              (s) =>
                actions(
                  link(redis ? '管理键值' : '浏览', () => objects(x, s.name)),
                  link('备份', () => backupForm(x, s.name)),
                  link('备份列表', () => backups(x, s.name)),
                  link('导入备份', () => importForm(x, s.name, () => backups(x, s.name))),
                  !redis &&
                    link(
                      '删除',
                      () =>
                        remove(
                          '删除数据库',
                          '该库中的表、文档与所有数据将被永久删除。',
                          'docker.db.drop',
                          { id: x.id, name: s.name },
                          s.name,
                          renderList,
                        ),
                      'danger',
                    ),
                ),
            ],
          ],
          rows,
          { tools, empty: '暂无业务数据库', hint: '系统保留库不会显示。' },
        ),
      );
    } catch (e) {
      if (!C.session || serial !== C.version) return;
      const pending =
        (e.code === 503 && e.message.includes('启动')) || (e.code === 422 && e.message.includes('未就绪'));
      const inspect = () => go('docker', { tab: 'containers', name: x.name });
      if (pending && retries++ < 48) {
        const delay = retries < 13 ? 5000 : 10000;
        if (retries % 3 === 0) {
          const current = await db('list').catch(() => null);
          if (current && current.rows.find((v) => v.id === x.id)?.state !== 'running') {
            data.replaceChildren(
              tip('实例已停止或正在重启。请查看容器日志。', 'warn'),
              row(b('刷新实例状态', reload), b('容器详情', inspect)),
            );
            return;
          }
        }
        if (serial !== C.version) return;
        data.replaceChildren(
          waiting('正在等待数据库就绪，' + delay / 1000 + ' 秒后自动重试…'),
          row(b('立即检查', renderList), b('容器详情', inspect)),
        );
        timer = setTimeout(renderList, delay);
      } else data.replaceChildren(failed(e, renderList), row(b('容器详情', inspect)));
    } finally {
      busy = false;
    }
  };
  renderList();
  return stack(control, data);
}
export async function render() {
  const engine = C.params.engine || 'mysql';
  const serial = C.version;
  const root = stack(navTabs(engines, engine, (k) => jump(k)));
  const head = toolbar(
    b('安装实例', () => install(engine), 'primary', 'plus'),
    b('远程服务器', () => remote(engine), '', 'server'),
    b('刷新实例', reload, '', 'refresh-cw'),
  );
  root.append(head);
  try {
    const { rows, others } = await db('list');
    if (serial !== C.version) return;
    const mine = rows.filter((x) => x.engine === engine);
    const targeted = !!(C.params.id || C.params.container);
    const x = targeted
      ? mine.find((r) => (C.params.id ? r.id === C.params.id : r.container === C.params.container))
      : mine[0];
    if (x) {
      C.params.engine = engine;
      C.params.id = x.id;
      delete C.params.container;
      head.prepend(
        select(
          mine.map((x) => [x.id, x.name]),
          x.id,
          (id) => jump(engine, { id }),
          '数据库实例',
        ),
      );
      root.append(await instanceView(x));
    } else if (targeted) {
      root.append(tip('原数据库实例已不存在或暂时不可用。请核对名称，重新选择后再操作。', 'warn'));
      if (mine.length)
        head.prepend(
          select(
            [['', '请选择数据库实例'], ...mine.map((r) => [r.id, r.name])],
            '',
            (id) => {
              if (id) jump(engine, { id });
            },
            '数据库实例',
          ),
        );
    } else
      root.append(
        pane(
          null,
          empty(
            '尚无托管的 ' + label(engine) + ' 实例',
            '使用 Docker 安装独立数据库，数据卷与容器分开保留。',
            b('安装 ' + label(engine), () => install(engine), 'secondary'),
            'database',
          ),
        ),
      );
    const external = others.filter(
      (r) => r.image.includes(engine) || (engine === 'mysql' && r.image.includes('mariadb')),
    );
    if (external.length)
      root.append(
        pane(
          '外部实例',
          table(
            [
              ['容器', 'name'],
              ['镜像', 'image'],
              ['状态', 'state'],
              ['操作', (r) => link('容器管理', () => go('docker', { tab: 'containers', name: r.name }))],
            ],
            external,
            { simple: true },
          ),
        ),
        tip('外部数据库不自动接管凭据或业务库。'),
      );
    if (C.params.create) {
      delete C.params.create;
      queueMicrotask(() => install(engine));
    }
  } catch (e) {
    root.append(failed(e));
  }
  return root;
}
