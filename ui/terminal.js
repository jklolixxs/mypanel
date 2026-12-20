import {
  C,
  E,
  D,
  small,
  code,
  row,
  stack,
  kv,
  b,
  ib,
  link,
  go,
  pane,
  status,
  tip,
  empty,
  toast,
  onLeave,
  api,
  select,
  field,
  opt,
  area,
  pass,
  form,
  copy,
  toolbar,
} from './common.js';

let styles;
function stylesheet() {
  if (!styles)
    styles = new Promise((resolve, reject) => {
      const link = E('link', {
        href: './term.css',
        rel: 'stylesheet',
        onload: resolve,
        onerror: () => {
          styles = null;
          reject(Error('终端样式加载失败。'));
        },
      });
      document.head.append(link);
    });
  return styles;
}
export const sshFields = (x = {}, local = []) => [
  field('host', '主机名或 IPv4', x.host || '127.0.0.1'),
  field('port', 'SSH 端口', x.port || 22, 'number', { min: 1, max: 65535 }),
  field('username', 'SSH 用户', x.username || ''),
  field('pin', '主机公钥指纹', x.pin || '', 'text', {
    placeholder: 'SHA256:…',
    hint: '请通过可信渠道核对服务器的 SSH 公钥指纹。',
    extra: (el) =>
      local.length
        ? b(
            '填入本机 ' + local[0].type + ' 指纹',
            () => {
              el.value = local[0].value;
            },
            'link',
          )
        : null,
  }),
];
export const authFields = () => [
  opt(
    'auth',
    '认证方式',
    [
      ['password', 'SSH 密码'],
      ['key', 'SSH 私钥'],
    ],
    'password',
  ),
  pass('password', 'SSH 密码', { when: (s) => s.auth === 'password', autocomplete: 'off' }),
  area('privateKey', 'SSH 私钥', '', { when: (s) => s.auth === 'key', sensitive: true, mono: true, rows: 5 }),
  pass('passphrase', '私钥口令（如有）', { required: false, when: (s) => s.auth === 'key' }),
];
export async function render() {
  const serial = C.version,
    root = stack(),
    heading = toolbar(),
    slot = D('terminal-slot');
  const { rows, local } = await api('hosts.list');
  if (serial !== C.version) return;
  const item = C.params.item || { host: C.params.host || '127.0.0.1' };
  const state = D('row', status('未连接'));
  let active,
    opening = false;
  function close(notify = true) {
    const old = active;
    if (!old) return;
    active = null;
    C.terminalBusy = false;
    old.observer.disconnect();
    old.term.dispose();
    old.controller.abort();
    if (notify) api('terminal.disconnect', { ref: old.ref }, true).catch(() => {});
    state.replaceChildren(status('已断开'));
    slot.replaceChildren(
      empty(
        '终端已断开',
        '可以重新选择主机并连接。',
        b('重新连接', () => open(old.host), 'primary'),
        'square-terminal',
      ),
    );
  }
  onLeave(() => {
    C.terminalBusy = false;
    close();
  });
  C.refresh = async () => {
    if (active || opening) {
      if (active) {
        active.term.refresh(0, Math.max(0, active.term.rows - 1));
        active.term.focus();
        toast('终端画面已刷新，SSH 保持连接。');
      }
      return;
    }
    C.reload();
  };
  async function mount(credentials) {
    if (active || opening) throw Error('请先断开当前连接。');
    opening = true;
    C.terminalBusy = true;
    let term, ref;
    try {
      const [{ Terminal, FitAddon }] = await Promise.all([import('./term.js'), stylesheet()]);
      if (C.version !== serial) return;
      const target = D('terminal-shell');
      slot.replaceChildren(target);
      term = new Terminal({
        cursorBlink: true,
        fontSize: 14,
        scrollback: 1800,
        theme: { background: '#0d2034', foreground: '#deefff', cursor: '#54e6d2' },
        fontFamily: '"Cascadia Mono",Consolas,monospace',
        allowProposedApi: false,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(target);
      fit.fit();
      const size = () => ({
        cols: Math.max(10, Math.min(400, term.cols)),
        rows: Math.max(3, Math.min(180, term.rows)),
      });
      const host = {
        host: credentials.host,
        username: credentials.username,
        pin: credentials.pin,
        port: credentials.port,
      };
      state.replaceChildren(status('正在连接…', 'warn'));
      ref = (await api('terminal.connect', { ...credentials, ...size() })).ref;
      if (C.version !== serial) {
        term.dispose();
        await api('terminal.disconnect', { ref }, true);
        return;
      }
      const controller = new AbortController();
      let pending = '',
        resize = null;
      const observer = new ResizeObserver(() => {
        if (term && target.clientWidth > 10) {
          fit.fit();
          resize = size();
        }
      });
      observer.observe(target);
      active = { term, observer, ref, controller, host };
      const exchange = async () => {
        while (active?.ref === ref) {
          const data = pending.slice(0, 12000);
          pending = pending.slice(data.length);
          const options = { ref, data, ...resize };
          resize = null;
          try {
            const result = await api('terminal.exchange', options, !data, controller.signal);
            if (active?.ref !== ref) break;
            if (result.data) term.write(Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0)));
            if (result.done) {
              close(false);
              break;
            }
          } catch (e) {
            if (active?.ref === ref) {
              close();
              if (e.name !== 'AbortError') toast(e.message, 'error');
            }
            break;
          }
        }
      };
      term.onData((chunk) => {
        if (pending.length + chunk.length < 50000) pending += chunk;
        else toast('粘贴内容过大，请分段输入。', 'error');
      });
      state.replaceChildren(status(host.username + '@' + host.host + ' · 已连接', 'ok'));
      exchange();
      setTimeout(() => term?.focus(), 80);
    } catch (e) {
      term?.dispose();
      state.replaceChildren(status('连接失败', 'error'));
      slot.replaceChildren(tip(e.message, 'error'));
      throw e;
    } finally {
      opening = false;
      if (C.version === serial) C.terminalBusy = !!active;
    }
  }
  function open(x = {}) {
    if (active) return toast('请先断开当前连接。', 'error');
    const fields = [...sshFields(x, x.host === '127.0.0.1' || !x.host ? local : []), ...authFields()];
    form('连接 SSH 终端', fields, mount, {
      intro: '使用目标系统自己的 SSH 账号。密码和私钥仅用于本次连接，断开后不保存。',
      submit: '连接',
    });
  }
  heading.append(
    b('新建连接', () => open(item), 'primary', 'plus'),
    ...(rows.length
      ? [
          select(
            [['', '选择已存主机'], ...rows.map((x) => [x.id, x.name])],
            '',
            (v) => {
              if (v) open(rows.find((x) => x.id === v));
            },
            '主机列表',
          ),
        ]
      : []),
    b('清屏', () => active?.term.clear()),
    b('断开', () => close()),
    b('主机管理', () => go('nodes'), '', 'server'),
  );
  slot.append(
    empty(
      '连接到 Linux 终端',
      '可连接本机 SSH 服务或已登记的远程主机。切换页面会断开会话。',
      b('连接主机', () => open(item), 'secondary', 'square-terminal'),
      'square-terminal',
    ),
  );
  root.append(pane('终端', stack(heading, slot), state));
  const db = C.params.database;
  if (db) {
    const cmd = {
      mysql: 'mysql -h 127.0.0.1 -P ' + db.port + ' -u root -p',
      postgres: 'psql -h 127.0.0.1 -p ' + db.port + ' -U postgres -W',
      mongo: 'mongosh --host 127.0.0.1 --port ' + db.port + ' -u root --authenticationDatabase admin -p',
      redis: 'redis-cli -h 127.0.0.1 -p ' + db.port + ' --askpass',
    }[db.engine];
    root.append(
      pane(
        '数据库客户端',
        stack(
          small('登录安装了对应客户端的本机后，在终端执行以下命令。密码由客户端交互读取。'),
          row(
            code(cmd),
            ib('copy', '复制客户端命令', () => copy(cmd)),
          ),
        ),
      ),
    );
  }
  if (local.length) root.append(pane('本机 SSH 主机指纹', kv(local.map((x) => [x.type, code(x.value)]))));
  if (C.params.item) queueMicrotask(() => open(item));
  return root;
}
