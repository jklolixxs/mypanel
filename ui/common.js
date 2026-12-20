import icons from './icons.js';
import { computeSizeForDocker, csvLine } from './reference.js';
export const C = { route: 'home', version: 0, store: {}, cache: {}, disposers: [], state: {}, params: {} };
export const $ = (q) => document.querySelector(q);
export function E(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (typeof attrs === 'string') node.className = attrs;
  else if (attrs)
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue;
      if (k === 'class') node.className = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (k.startsWith('aria-') || k.startsWith('data-') || k === 'role' || k === 'list')
        node.setAttribute(k, v);
      else node[k] = v;
    }
  node.append(...children.flat(Infinity).filter((v) => v !== undefined && v !== null && v !== false));
  return node;
}
export const D = (cls, ...items) => E('div', cls, ...items);
export const S = (cls, ...items) => E('span', cls, ...items);
export const small = (...items) => E('small', 'sub', ...items);
export const strong = (...items) => E('strong', null, ...items);
export const code = (value) => E('code', null, value);
export const row = (...items) => D('row', ...items);
export const stack = (...items) => D('stack', ...items);
export const split = (...items) => D('split', ...items);
export const kv = (pairs) =>
  E(
    'dl',
    'pairs',
    pairs.map(([k, v]) => [E('dt', null, k), E('dd', null, v ?? '—')]),
  );
export const stamp = (at, full = false) =>
  at ? new Date(at).toLocaleString('sv-SE', { hour12: false }).slice(0, full ? 19 : 16) : '—';
export const time = (at) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false });
export const duration = (seconds) =>
  seconds == null
    ? '—'
    : (seconds >= 86400 ? Math.floor(seconds / 86400) + ' 天 ' : '') +
      (seconds >= 3600 ? (Math.floor(seconds / 3600) % 24) + ' 时 ' : '') +
      (seconds >= 60 ? (Math.floor(seconds / 60) % 60) + ' 分 ' : '') +
      Math.floor(seconds % 60) +
      ' 秒';
export const bytes = (value) => (Number.isFinite(value) ? computeSizeForDocker(Math.round(value)) : '—');
export function icon(name, size = 17) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.8,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    width: size,
    height: size,
    'aria-hidden': true,
    class: 'ic',
  }))
    el.setAttribute(k, v);
  // The only HTML source is the bundled, locked Lucide and Simple Icons set.
  el.innerHTML = Object.hasOwn(icons, name) ? icons[name] : icons.box;
  return el;
}
export function b(label, work, style = '', symbol, title) {
  const button = E(
    'button',
    { type: 'button', class: 'btn ' + style, title: title || undefined, 'aria-label': title || undefined },
    symbol && icon(symbol),
    label || null,
  );
  if (work)
    button.addEventListener('click', async (event) => {
      if (button.disabled) return;
      try {
        const task = work(event, button);
        if (task?.then) {
          button.disabled = true;
          button.setAttribute('aria-busy', 'true');
          try {
            await task;
          } finally {
            button.disabled = false;
            button.removeAttribute('aria-busy');
          }
        }
      } catch (e) {
        if (e.name !== 'AbortError' && C.session) toast(e.message, 'error');
      }
    });
  return button;
}
export const ib = (symbol, title, work, style = '') => b('', work, 'icon ' + style, symbol, title);
export const link = (label, work, style = '') => b(label, work, 'link ' + style);
export const go = (route, params = {}) => C.go(route, params);
export const reload = () => C.reload();
export const h2 = (name, tools) => D('heading', E('h2', null, name), tools);
export const pane = (title, body, actions, cls = '') =>
  E('section', 'pane ' + cls, title ? h2(title, actions) : null, body);
export const status = (label, color = '') => S('status ' + color, S('dot'), label);
export function tip(content, kind = 'info') {
  return D(
    'tip ' + kind,
    icon(kind === 'success' ? 'circle-check' : kind === 'info' ? 'info' : 'circle-alert', 17),
    D('wrap', content),
  );
}
export const empty = (title = '暂无数据', desc, action, symbol = 'inbox') =>
  D('empty', icon(symbol, 32), strong(title), desc && small(desc), action);
export const waiting = (label = '正在加载…') => D('waiting', S('spinner'), label);
export function toast(message, type = 'success') {
  if (!message || !C.session) return;
  const target = $('#notices'),
    node = D('toast ' + type, icon(type === 'error' ? 'circle-alert' : 'circle-check'), S('', message));
  node.append(ib('x', '关闭', () => node.remove()));
  target.append(node);
  while (target.childElementCount > 3) target.firstChild.remove();
  setTimeout(() => node.remove(), type === 'error' ? 8000 : 3200);
}
export function onLeave(fn) {
  C.disposers.push(fn);
  return fn;
}
export function repeat(fn, ms) {
  if (!ms) return;
  let busy = false;
  const tick = async () => {
    if (!busy && !document.hidden) {
      busy = true;
      try {
        await fn();
      } catch (e) {
        if (e.name !== 'AbortError' && C.session) console.info('后台更新未完成');
      } finally {
        busy = false;
      }
    }
  };
  const timer = setInterval(tick, ms);
  onLeave(() => clearInterval(timer));
}
let verifying;
async function verify() {
  if (!verifying) {
    verifying = new Promise((resolve, reject) => {
      let accepted = false;
      const m = form(
        '再次确认身份',
        [
          {
            k: 'password',
            label: '管理密码',
            type: 'password',
            required: true,
            autocomplete: 'current-password',
          },
          ...(C.session.totp ? [otpField()] : []),
        ],
        async (v) => {
          await C.request('verify', v);
          accepted = true;
          resolve();
        },
        { submit: '确认身份', intro: '上次验证超过 5 分钟。验证后继续刚才的操作。', size: 'small' },
      );
      m.dialog.addEventListener('close', () => {
        if (!accepted) reject(new DOMException('已取消', 'AbortError'));
      });
    }).finally(() => {
      verifying = null;
    });
  }
  return verifying;
}
export async function api(op, input = {}, bg = false, signal) {
  const call = async () => (await C.request('action', { op, input }, bg, signal)).result;
  try {
    return await call();
  } catch (err) {
    if (err.code !== 428) throw err;
    await verify();
    return call();
  }
}
export function select(options, value, onchange, label) {
  const el = E(
    'select',
    { 'aria-label': label, title: label },
    options.map((opt) => {
      const [v, t] = Array.isArray(opt) ? opt : [opt, opt];
      return E('option', { value: String(v) }, String(t));
    }),
  );
  if (value !== undefined && value !== null) el.value = String(value);
  if (onchange)
    el.onchange = () =>
      Promise.resolve()
        .then(() => onchange(el.value))
        .catch((e) => toast(e.message, 'error'));
  return el;
}
export function modal(title, body, options = {}) {
  const dialog = E('dialog', { class: 'modal ' + (options.size || ''), 'aria-label': title });
  const close = () => dialog.close();
  const head = D('modal-top', E('h2', null, title), ib('x', '关闭窗口', close));
  const content = D('modal-body', body),
    foot = D('modal-foot');
  dialog.append(head, content, foot);
  document.body.append(dialog);
  dialog.addEventListener(
    'close',
    () => {
      dialog.remove();
      options.onClose?.();
    },
    { once: true },
  );
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') e.stopPropagation();
  });
  dialog.showModal();
  return { dialog, body: content, foot, close };
}
export function show(title, content, size = '') {
  const m = modal(
    title,
    typeof content === 'string' ? E('pre', 'output', content || '没有记录。') : content,
    { size },
  );
  m.foot.append(b('关闭', m.close));
  return m;
}
export const dump = (title, value) => show(title, JSON.stringify(value, null, 2), 'large');
export function field(k, label, def = '', type = 'text', extra = {}) {
  return { k, label, def, type, required: true, ...extra };
}
export const opt = (k, label, options, def, extra = {}) =>
  field(k, label, def, 'select', { options, ...extra });
export const check = (k, label, def = false, extra = {}) =>
  field(k, label, def, 'checkbox', { required: false, ...extra });
export const area = (k, label, def = '', extra = {}) =>
  field(k, label, def, 'textarea', { rows: 5, ...extra });
export const optional = (...args) => ({ ...field(...args), required: false });
export const pass = (k = 'password', label = '密码', extra = {}) =>
  field(k, label, '', 'password', { autocomplete: 'new-password', ...extra });
export const otpField = () =>
  field('code', '验证器动态码', '', 'text', {
    autocomplete: 'one-time-code',
    inputMode: 'numeric',
    pattern: '[0-9]{6}',
    minLength: 6,
    maxLength: 6,
    sensitive: true,
    hint: '请输入 6 位数字。已使用过的动态码需等下一组。',
  });
let fieldSeq = 0;
export function form(title, fields, onSubmit, options = {}) {
  const form = E('form', { class: 'controls', autocomplete: 'off' });
  const m = modal(title, form, options),
    error = E('div', { class: 'form-error', role: 'alert' }),
    inputs = {},
    rows = {};
  const data = () => {
    const out = {};
    for (const f of fields) {
      const el = inputs[f.k];
      if (!el || (el.disabled && !f.keep)) continue;
      out[f.k] =
        f.type === 'checkbox'
          ? el.checked
          : f.type === 'file'
            ? f.multiple
              ? [...el.files]
              : el.files?.[0]
            : f.type === 'number' && el.value
              ? Number(el.value)
              : el.value;
    }
    return out;
  };
  const update = () => {
    const values = Object.fromEntries(
      fields
        .filter((f) => f.k)
        .map((f) => [f.k, f.type === 'checkbox' ? inputs[f.k]?.checked : inputs[f.k]?.value]),
    );
    for (const f of fields) {
      if (!f.k) continue;
      const active = !f.when || f.when(values);
      inputs[f.k].disabled = !active || !!f.disabled;
      rows[f.k].hidden = !active;
    }
    options.changed?.(values, inputs, rows);
  };
  if (options.intro) form.append(typeof options.intro === 'string' ? tip(options.intro) : options.intro);
  for (const f of fields) {
    if (!f.k) {
      form.append(f);
      continue;
    }
    const { type = 'text', def = '', required = false, label, k } = f;
    const props = {
      id: 'control-' + ++fieldSeq,
      name: k,
      placeholder: f.placeholder,
      disabled: f.disabled,
      required,
      readOnly: !!f.readonly,
      autocomplete: f.autocomplete || 'off',
      spellcheck: false,
      min: f.min,
      max: f.max,
      step: f.step,
      inputMode: f.inputMode,
      pattern: f.pattern,
      minLength: f.minLength,
      maxLength: f.maxLength,
      accept: f.accept,
      multiple: f.multiple,
    };
    let el;
    if (type === 'select') {
      el = select(f.options, def || def === 0 ? def : undefined);
      Object.assign(el, { id: props.id, name: k, required });
    } else if (type === 'textarea')
      el = E('textarea', {
        ...props,
        rows: f.rows || 4,
        value: String(def ?? ''),
        class: f.mono ? 'editor' : '',
      });
    else
      el = E('input', {
        ...props,
        type,
        ...(type === 'checkbox' ? { checked: !!def } : type === 'file' ? {} : { value: def ?? '' }),
      });
    inputs[k] = el;
    const lab = E('label', { htmlFor: el.id }, label, required && !f.readonly ? S('required', ' *') : null);
    const wrap = type === 'checkbox' ? D('check-line', el, lab) : D('field', lab, el);
    if (f.hint) wrap.append(small(f.hint));
    if (f.extra) wrap.append(f.extra(el, inputs));
    rows[k] = wrap;
    form.append(wrap);
  }
  const implicit = E('button', { type: 'submit', hidden: true, tabIndex: -1, 'aria-hidden': 'true' }, '保存');
  form.append(implicit, error);
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  const submit = b(
    options.submit || '保存',
    () => form.requestSubmit(),
    options.danger ? 'destructive' : 'primary',
  );
  const cancel = b('取消', m.close);
  m.foot.append(cancel, submit);
  let busy = false;
  update();
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    submit.disabled = true;
    cancel.disabled = true;
    submit.setAttribute('aria-busy', 'true');
    error.replaceChildren();
    const before = submit.textContent;
    submit.textContent = options.pending || '处理中…';
    // Prevent edits after submission without excluding active fields from the form data.
    const editing = [...form.querySelectorAll(':is(input, textarea, select):enabled:not([readonly])')]
      .flatMap((el) => [el, ...(el.labels || [])])
      .filter((el) => !el.inert);
    try {
      const values = data();
      if (editing.includes(document.activeElement)) document.activeElement.blur();
      for (const el of editing) el.inert = true;
      const result = await onSubmit(values, m, inputs);
      if (result !== false) m.close();
    } catch (err) {
      if (err.name !== 'AbortError') {
        error.replaceChildren(tip(err.message, 'error'));
        error.scrollIntoView({ block: 'nearest' });
      }
    } finally {
      for (const el of editing) el.inert = false;
      busy = false;
      submit.disabled = false;
      cancel.disabled = false;
      submit.removeAttribute('aria-busy');
      submit.textContent = before;
    }
  };
  m.dialog.addEventListener('close', () => {
    for (const f of fields) if (f.type === 'password' || f.sensitive) inputs[f.k].value = '';
  });
  m.inputs = inputs;
  m.update = update;
  m.form = form;
  requestAnimationFrame(() => {
    if (m.dialog.open)
      form
        .querySelector(
          'input:not([type="checkbox"]):not(:disabled),textarea:not(:disabled),select:not(:disabled)',
        )
        ?.focus();
  });
  return m;
}
export function confirmAction(title, detail, work, options = {}) {
  const fields = options.phrase ? [field('name', '输入 ' + options.phrase + ' 确认')] : [];
  return form(
    title,
    fields,
    async (values) => {
      if (options.phrase && values.name !== String(options.phrase)) throw Error('输入内容与目标不符。');
      return work();
    },
    {
      intro: tip(detail, options.danger ? 'error' : 'warn'),
      size: 'small',
      submit: options.submit || '确认',
      danger: !!options.danger,
    },
  );
}
export async function change(op, input, msg = '已保存', after = true) {
  const version = C.version,
    result = await api(op, input);
  if (msg) toast(msg);
  if (version === C.version) {
    if (after === true) reload();
    else if (typeof after === 'function') await after(result);
  }
  return result;
}
export const remove = (title, detail, op, input, name, after = true) =>
  confirmAction(title, detail, () => change(op, input, '已移除', after), {
    danger: true,
    submit: '确认移除',
    phrase: name,
  });
export function blocked(kind, message) {
  const name = kind === 'host' ? '主机管理' : kind === 'web' ? '网站服务' : 'Docker 管理';
  const cmd =
    kind === 'web'
      ? 'sudo systemctl status mypanel-web.service'
      : 'sudo bash /opt/mypanel/app/install enable-' + kind;
  return D(
    'blocked',
    icon(kind === 'docker' ? 'container' : 'server-cog', 28),
    strong(name + '未就绪'),
    E('p', null, message || '请在服务器终端完成授权，然后刷新此页。'),
    row(
      code(cmd),
      ib('copy', '复制命令', () => copy(cmd)),
    ),
    b('重新检查', reload, '', 'refresh-cw'),
  );
}
export function failed(e, retry = reload) {
  if (e.message.includes('enable-host')) return blocked('host');
  if (e.message.includes('enable-docker')) return blocked('docker');
  return D(
    'empty failure',
    icon('circle-alert', 26),
    strong('未能完成请求'),
    small(e.message),
    b('重试', retry, '', 'refresh-cw'),
  );
}
export function fileData(file, max = 4194304) {
  if (!file || file.size > max) throw Error('文件不能超过 ' + bytes(max) + '。');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(Error('读取文件失败。'));
    reader.readAsDataURL(file);
  });
}
export function download(name, content, binary = false, mime = 'application/octet-stream') {
  const url = URL.createObjectURL(
    new Blob([binary ? Uint8Array.from(atob(content), (x) => x.charCodeAt(0)) : content], { type: mime }),
  );
  const a = E('a', { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export const csv = (name, rows) =>
  download(name + '.csv', '\ufeff' + rows.map(csvLine).join('\r\n'), false, 'text/csv;charset=utf-8');
export async function copy(text) {
  try {
    await navigator.clipboard.writeText(String(text));
    toast('已复制');
  } catch {
    show('请手动复制', String(text));
  }
}
export const actions = (...items) => D('actions', ...items);
export const toolbar = (...items) => D('toolbar', ...items);
export function navTabs(items, active, work) {
  const wrap = D(
    'tabs',
    items.map(([k, label]) => {
      const btn = b(label, () => work(k), k === active ? 'selected' : '');
      if (k === active) btn.setAttribute('aria-current', 'page');
      return btn;
    }),
  );
  const reveal = () => {
    const selected = wrap.querySelector('.selected');
    if (!selected || !wrap.clientWidth) return;
    const left = selected.getBoundingClientRect().left - wrap.getBoundingClientRect().left;
    if (left < 0 || left + selected.clientWidth > wrap.clientWidth)
      wrap.scrollLeft += left - (wrap.clientWidth - selected.clientWidth) / 2;
  };
  requestAnimationFrame(reveal);
  return wrap;
}
export function table(columns, items, options = {}) {
  const root = D('table-area'),
    list = E('table'),
    head = E('tr'),
    tbody = E('tbody'),
    foot = D('pager');
  list.append(E('thead', null, head), tbody);
  const search = E('input', {
    type: 'search',
    placeholder: options.placeholder || '搜索',
    'aria-label': options.placeholder || '搜索',
    class: 'filter-box',
  });
  const size = select(
    [10, 20, 50, 100],
    options.size || 20,
    () => {
      page = 0;
      paint();
    },
    '每页条数',
  );
  let page = 0,
    sort = -1,
    reverse = false;
  const keyOf = (r, col) => (typeof col[1] === 'string' ? r[col[1]] : col[2] ? r[col[2]] : null);
  const paint = () => {
    const keyword = search.value.toLowerCase().trim();
    let filtered = keyword
      ? items.filter((item) =>
          Object.values(item).some((v) =>
            (Array.isArray(v) ? v : [v]).some(
              (t) => ['string', 'number'].includes(typeof t) && String(t).toLowerCase().includes(keyword),
            ),
          ),
        )
      : [...items];
    if (sort >= 0)
      filtered.sort((a, c) => {
        const x = keyOf(a, columns[sort]),
          y = keyOf(c, columns[sort]);
        return (
          (reverse ? -1 : 1) *
          (typeof x === 'number' && typeof y === 'number'
            ? x - y
            : String(x ?? '').localeCompare(String(y ?? ''), 'zh-CN', { numeric: true }))
        );
      });
    const n = +size.value,
      last = Math.max(0, Math.ceil(filtered.length / n) - 1);
    page = Math.min(page, last);
    const pageRows = filtered.slice(page * n, (page + 1) * n);
    const trs = pageRows.map((r) =>
      E(
        'tr',
        null,
        columns.map(([name, fmt]) => {
          let value = typeof fmt === 'string' ? r[fmt] : fmt(r);
          if (value === undefined || value === null || value === '') value = '—';
          return E(
            'td',
            { class: name === '操作' ? 'cell-controls' : '', 'data-label': name },
            typeof value === 'boolean' ? (value ? '是' : '否') : value,
          );
        }),
      ),
    );
    tbody.replaceChildren(
      ...(trs.length
        ? trs
        : [
            E(
              'tr',
              null,
              E(
                'td',
                { colSpan: columns.length },
                empty(
                  keyword ? '没有符合条件的结果' : options.empty || '暂无数据',
                  keyword ? '换个关键词再试。' : options.hint,
                  keyword ? null : options.cta,
                ),
              ),
            ),
          ]),
    );
    options.onPage?.(pageRows);
    const prev = ib('chevron-left', '上一页', () => {
        page--;
        paint();
      }),
      next = ib('chevron-right', '下一页', () => {
        page++;
        paint();
      });
    prev.disabled = page === 0;
    next.disabled = page >= last;
    foot.replaceChildren(
      small('共 ' + filtered.length + ' 条'),
      size,
      prev,
      S('page-count', page + 1 + ' / ' + (last + 1)),
      next,
    );
    foot.hidden = !!options.simple && last === 0;
  };
  const sortable = columns
    .map((col, i) => [i, col])
    .filter(([, col]) => typeof col[1] === 'string' || col[2]);
  const mobile = select(
    [['', '默认顺序'], ...sortable.map(([i, c]) => [i, c[0]])],
    '',
    (value) => {
      sort = value === '' ? -1 : Number(value);
      reverse = false;
      updateSort();
    },
    '排序字段',
  );
  const direction = link('升序', () => {
    reverse = !reverse;
    updateSort();
  });
  direction.disabled = true;
  function updateSort() {
    page = 0;
    paint();
    for (const el of head.children) el.removeAttribute('aria-sort');
    if (sort >= 0) head.children[sort].setAttribute('aria-sort', reverse ? 'descending' : 'ascending');
    mobile.value = sort < 0 ? '' : String(sort);
    direction.textContent = reverse ? '降序' : '升序';
    direction.disabled = sort < 0;
  }
  columns.forEach((col, i) => {
    const can = typeof col[1] === 'string' || col[2];
    const cell = E('th', { scope: 'col' });
    if (can)
      cell.append(
        b(
          col[0],
          () => {
            reverse = sort === i ? !reverse : false;
            sort = i;
            updateSort();
          },
          'sort',
          'chevrons-up-down',
        ),
      );
    else cell.append(col[0]);
    head.append(cell);
  });
  search.oninput = () => {
    page = 0;
    paint();
  };
  if ((!options.simple && options.search !== false) || options.tools) {
    root.append(
      D(
        'table-tools',
        options.tools || null,
        options.search !== false && !options.simple ? D('search', icon('search', 16), search) : null,
      ),
    );
  }
  if (sortable.length && items.length > 1 && !options.simple)
    root.append(D('mobile-sort', small('排序'), mobile, direction));
  const scroll = D('scroll-table', list);
  root.append(scroll, foot);
  paint();
  return root;
}
export function chartNumber(value) {
  return value == null ? '—' : Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}
export function usePage(fn) {
  const serial = C.version;
  return (...args) => {
    if (C.session && C.version === serial) return fn(...args);
  };
}

export function meter(parent) {
  const title = strong('准备传输'),
    bar = E('progress', { max: 1, value: 0, 'aria-label': '文件传输进度' }),
    line = small('');
  parent.replaceChildren(D('file-progress', title, bar, line));
  return (label, count, size) => {
    title.textContent = label;
    bar.value = size ? count / size : 0;
    line.textContent = bytes(count) + ' / ' + bytes(size);
  };
}
export async function uploadBundle(file, kind, dialog, parent, submit) {
  const limit = (kind === 'runtime' ? 32 : kind === 'snapshot' ? 48 : 64) * 1048576;
  const op = kind === 'snapshot' ? 'snapshots.upload' : 'docker.bundle';
  if (!file?.size || file.size > limit) throw Error('请选择大于 0 且不超过 ' + bytes(limit) + ' 的文件。');
  const check = () => {
    if (!dialog.open || !C.session) throw new DOMException('已取消', 'AbortError');
  };
  const progress = meter(parent);
  progress(file.name, 0, file.size);
  const task = await api(op, { action: 'begin', kind, size: file.size });
  const ref = task.ref;
  try {
    let offset = 0;
    while (offset < file.size) {
      check();
      const data = await fileData(file.slice(offset, offset + task.block));
      check();
      const result = await api(op, { action: 'chunk', ref, offset, data });
      if (result.offset <= offset || result.offset > file.size) throw Error('数据传输未完成。');
      offset = result.offset;
      progress(file.name, offset, file.size);
    }
    check();
    progress('已上传，正在处理…', offset, file.size);
    return await submit(ref);
  } catch (e) {
    if (C.session) await api(op, { action: 'abort', ref }, true).catch(() => {});
    throw e;
  }
}

export async function verifiedDownload(title, name, record, fetchBlock) {
  const holder = D(''),
    m = modal(title, holder, { size: 'small' });
  const progress = meter(holder),
    pieces = [];
  m.foot.append(b('取消', m.close));
  let offset = 0;
  try {
    while (offset < record.size) {
      if (!m.dialog.open || !C.session) return;
      progress(name, offset, record.size);
      const data = await fetchBlock(offset);
      const raw = Uint8Array.from(atob(data.data), (c) => c.charCodeAt(0));
      if (!raw.length || data.offset !== offset + raw.length || data.offset > record.size)
        throw Error('下载长度异常。');
      offset = data.offset;
      pieces.push(raw);
    }
    progress('正在校验 SHA-256…', offset, record.size);
    const file = new Blob(pieces),
      hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    if ([...new Uint8Array(hash)].map((v) => v.toString(16).padStart(2, '0')).join('') !== record.sha)
      throw Error('文件摘要不一致，已取消下载。');
    if (m.dialog.open && C.session) download(name, file);
  } finally {
    m.close();
  }
}
