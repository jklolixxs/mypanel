const $ = (id) => document.getElementById(id);
let client,
  css,
  current,
  challenge,
  sending = false;
const note = (s) => {
  $('auth-note').textContent = s;
};
async function request(path, body, background = false, signal) {
  const session = current;
  const headers = { 'X-Mypanel': '1' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session?.csrf) headers['X-CSRF-Token'] = session.csrf;
  if (background) headers['X-Panel-Background'] = '1';
  let res;
  try {
    res = await fetch('./api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw Error('连接失败，请检查网络和证书后重试。');
  }
  const data = await res.json().catch(() => null);
  if (session !== current) throw new DOMException('会话已切换', 'AbortError');
  if (!res.ok) {
    if (res.status === 401 && path !== 'login' && current) end('会话已到期，请重新登录。');
    const msg =
      data?.error ||
      {
        400: '输入格式或长度无效，请检查后重试。',
        401: '账号或密码不正确。',
        403: path === 'verify' ? '管理密码错误，请重试。' : '访问验证失败，请重新载入页面。',
        404: '此入口或功能不可用。',
        429: '请求过于频繁，请稍后再试。',
      }[res.status] ||
      '服务暂时不可用，请稍后重试。';
    const err = Error(msg);
    err.code = res.status;
    throw err;
  }
  return data;
}
function step(ref) {
  challenge = ref;
  const second = !!ref;
  $('login-code').value = '';
  $('login-code').disabled = !second;
  $('back-login').disabled = false;
  $('account').disabled = second;
  $('password').disabled = second;
  $('identity-fields').hidden = second;
  $('factor-fields').hidden = !second;
  $('enter').textContent = second ? '验证并登录' : '登录';
  $('welcome').textContent = second ? '两步验证' : '登录面板';
  $('access-hint').textContent = second
    ? '请在 90 秒内输入验证器中的 6 位动态码。每组动态码仅可使用一次。'
    : '使用安装时生成的管理账号和密码。';
  note('');
  if (second) {
    $('password').value = '';
    $('login-code').focus();
  }
}
$('back-login').onclick = () => {
  step();
  $('password').focus();
};
function end(message = '') {
  step();
  current = null;
  client?.stop();
  $('console').hidden = true;
  $('console').replaceChildren();
  $('login').reset();
  $('access').hidden = false;
  $('password').type = 'password';
  $('reveal').textContent = '显示';
  $('reveal').setAttribute('aria-pressed', 'false');
  $('enter').disabled = false;
  $('enter').textContent = '登录';
  note(message);
  document.title = 'mypanel · 服务器面板';
  document.documentElement.removeAttribute('data-theme');
  if (location.hash) history.replaceState(null, '', location.pathname);
  $('account').focus();
}
async function logout() {
  try {
    await request('logout', {});
    end('已退出登录。');
  } catch (e) {
    if (!current || e.code === 401 || e.name === 'AbortError') return;
    throw e;
  }
}
function loadStyle() {
  if (!css) {
    css = new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = './workspace.css';
      link.onload = resolve;
      link.onerror = () => {
        link.remove();
        css = null;
        reject(Error('样式加载失败，请刷新页面。'));
      };
      document.head.append(link);
    });
  }
  return css;
}
async function start(session) {
  current = session;
  try {
    const [module] = await Promise.all([import('./workspace.js'), loadStyle()]);
    if (session !== current) return;
    client = module;
    step();
    $('password').value = '';
    $('access').hidden = true;
    $('console').hidden = false;
    client.start({ request, session, end, logout });
  } catch (e) {
    $('password').value = '';
    $('console').hidden = true;
    $('access').hidden = false;
    note('管理界面加载失败，请重新载入页面。');
    throw Error('管理界面加载失败，请重新载入页面。');
  }
}
$('reveal').onclick = () => {
  const show = $('password').type === 'password';
  $('password').type = show ? 'text' : 'password';
  $('reveal').textContent = show ? '隐藏' : '显示';
  $('reveal').setAttribute('aria-pressed', String(show));
};
$('login').onsubmit = async (e) => {
  e.preventDefault();
  if (sending) return;
  const user = $('account').value.trim(),
    password = $('password').value;
  if (!challenge && (!user || !password)) {
    note('请填写账号和密码。');
    return;
  }
  if (!challenge && new TextEncoder().encode(JSON.stringify({ user, password })).length > 1024) {
    note('输入长度超限，请核对账号和密码。');
    return;
  }
  sending = true;
  $('enter').disabled = true;
  $('enter').textContent = '正在登录…';
  note('');
  try {
    $('back-login').disabled = true;
    const info = await request(
      'login',
      challenge ? { challenge, code: $('login-code').value } : { user, password },
    );
    if (info?.challenge) step(info.challenge);
    else await start(info);
  } catch (e) {
    note(e.message);
    $('password').value = '';
    $('login-code').value = '';
    $(challenge ? 'login-code' : 'password').focus();
  } finally {
    sending = false;
    $('back-login').disabled = false;
    $('enter').disabled = false;
    $('enter').textContent = challenge ? '验证并登录' : '登录';
  }
};
$('enter').textContent = '正在验证连接…';
try {
  await start(await request('session'));
} catch (e) {
  if (e.code !== 401) note(e.message);
} finally {
  $('enter').disabled = false;
  $('enter').textContent = '登录';
}
