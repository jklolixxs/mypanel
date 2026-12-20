'use strict';
/* Browser regression suite. Uses temporary credentials, real TLS and the application server.
   Optional development dependency: Playwright. Set MP_ENGINE=all to run the three engines. */
const engines = require('playwright');
const { preview } = require('./dev.cjs');
const { strict: assert } = require('node:assert');
const { join } = require('node:path');
const fs = require('node:fs');
async function suite({ browser, manager, url, password, user }) {
  const engine = browser.browserType().name();
  console.log(engine, browser.version());
  const pass = (label) => console.log('PASS', engine, label);
  const ctx = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 960 },
    locale: 'zh-CN',
  });
  const p = await ctx.newPage(),
    failures = [],
    loaded = new Set();
  p.setDefaultTimeout(13000);
  p.on('pageerror', (e) => failures.push('page ' + e.name));
  p.on('response', (r) => {
    if (r.status() === 404) failures.push('404');
    if (r.status() === 200) loaded.add(r.url().slice(url.length));
  });
  let pending,
    unblock,
    failExit = false,
    failLogin = false,
    failData = false,
    hold = false;
  let loginCount = 0,
    transient = 0;
  await ctx.route('**/*', async (route) => {
    const req = route.request(),
      u = req.url();
    if (!u.startsWith(url)) {
      failures.push('external');
      return route.abort();
    }
    if (u.endsWith('/api/login')) {
      loginCount++;
      if (failLogin) return route.abort();
    }
    if (u.endsWith('/api/logout') && failExit) return route.abort();
    if (u.endsWith('/api/action') && req.postDataJSON()?.op === 'home.summary' && transient === 1) {
      transient++;
      return route.fulfill({ status: 503, body: '', headers: { 'Cache-Control': 'no-store' } });
    }
    if (u.endsWith('/api/action') && req.postDataJSON()?.op === 'home.metrics') {
      if (failData) return route.abort();
      if (hold) {
        pending = true;
        await new Promise((done) => {
          unblock = done;
        });
      }
    }
    return route.continue();
  });
  const click = (label) => p.getByRole('button', { name: label, exact: true }).first().click();
  const wait = (selector) => p.locator(selector).first().waitFor();
  const capture = async (name) => {
    const path = process.env.MP_CAPTURE;
    if (!path || engine !== 'chromium') return;
    fs.mkdirSync(path, { recursive: true });
    await p.screenshot({
      path: join(path, name + '.png'),
      mask: [
        p.locator('.sys-info dd').first(),
        p.locator('#account'),
        p.locator('.pairs dd'),
        p.locator('code'),
      ],
      maskColor: '#aec4d7',
    });
  };
  const ready = async () => {
    await wait('.page-body[data-ready]');
    assert.equal(await p.locator('[data-error]').count(), 0);
  };
  const view = async (name) => {
    for (const width of [320, 375, 390, 620, 621, 768, 820, 850, 851, 1024, 1151, 1280, 1440]) {
      await p.setViewportSize({ width, height: width >= 1000 ? 980 : 800 });
      const overflow = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 1, name + ' width ' + width + ' overflow ' + overflow);
    }
    pass(name + ' fits 13 widths');
  };
  await p.goto(url);
  await wait('#enter:enabled');
  await view('login');
  await click('显示');
  assert.equal(await p.locator('#password').getAttribute('type'), 'text');
  await click('隐藏');
  const sign = async (userInput, secret) => {
    await p.fill('#account', userInput);
    await p.fill('#password', secret);
    await p.locator('#password').press('Enter');
  };
  await sign('甲'.repeat(128), '乙'.repeat(256));
  await p.getByText(/输入长度超限/).waitFor();
  assert.equal(loginCount, 0);
  await capture('B02-length');
  failLogin = true;
  await sign(user, 'unavailable');
  await p.getByText(/连接失败/).waitFor();
  failLogin = false;
  await sign(user, 'invalid');
  await p.getByText('账号或密码不正确。').waitFor();
  assert.equal(await p.inputValue('#password'), '');
  pass('B02 input limit, connection failure and rejected password have separate messages');
  hold = true;
  await sign(user, password);
  await wait('.waiting');
  for (let i = 0; !pending && i < 150; i++) await p.waitForTimeout(40);
  assert.ok(pending);
  assert.equal(await p.locator('.gauge').count(), 0);
  assert.doesNotMatch(await p.innerText('.page-body'), /未提供读数|暂无数据/);
  await capture('B04-waiting');
  hold = false;
  unblock();
  await ready();
  await wait('.gauge');
  assert.equal(await p.locator('.gauge').count(), 4);
  await click('知道了');
  await view('home');
  pass('B04 separated loading state from missing metrics');
  await p.keyboard.press('Control+k');
  const find = p.getByRole('combobox', { name: '查找功能或资源' });
  await find.waitFor();
  await find.fill('查找不匹配测试');
  await p.getByText('没有匹配结果').waitFor();
  await find.fill('Docker');
  await find.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
  assert.equal(await find.isVisible(), true);
  await find.press('ArrowDown');
  assert.equal(await find.getAttribute('aria-activedescendant'), 'mp-find-1');
  await find.press('ArrowUp');
  assert.equal(await find.getAttribute('aria-activedescendant'), 'mp-find-0');
  await capture('quick-find');
  await find.press('Escape');
  await p.locator('dialog.finder').waitFor({ state: 'hidden' });
  await p.setViewportSize({ width: 320, height: 690 });
  await click('快速查找');
  await find.fill('两步验证');
  assert.equal(await p.locator('.find-entry').count(), 1);
  assert.ok(
    await p.evaluate(() => {
      const f = document.querySelector('dialog.finder');
      return f.getBoundingClientRect().right <= innerWidth && f.scrollWidth <= f.clientWidth + 1;
    }),
  );
  await find.press('Enter');
  await wait('[data-ready=settings] .pairs');
  await p.goBack();
  await wait('[data-ready=home] .gauge');
  await p.setViewportSize({ width: 1440, height: 980 });
  pass('quick find keyboard, IME composition, no results, 320px, navigation and return');
  failData = true;
  await click('刷新数据');
  await wait('.sample-error .tip');
  assert.equal(await p.locator('.gauge').count(), 4);
  failData = false;
  await capture('B03-home');
  await click('安全与会话');
  await ready();
  await wait('.pairs');
  assert.equal(await p.locator('.sample-error .tip').count(), 0);
  assert.ok((await p.locator('.page-body').innerText()).includes(manager.config.x509.fingerprint256));
  await capture('B03-session');
  await view('session');
  pass('B03 failed refresh stays on its own page, preserves readings');
  transient = 1;
  await p.locator('[data-route="home"]').click();
  await ready();
  assert.equal(transient, 2);
  assert.equal(await p.locator('.gauge').count(), 4);
  pass('initial read retries after isolated 503');
  await p.reload();
  await ready();
  assert.equal(await p.locator('.first-note .tip').count(), 0);
  failExit = true;
  await click('退出登录');
  await wait('.exit-warning .tip');
  failExit = false;
  await click('刷新数据');
  await wait('.top-actions [aria-label="刷新数据"]:enabled');
  assert.ok(await p.locator('.exit-warning .tip').isVisible());
  await capture('B01-warning');
  await click('重试退出');
  await wait('#access');
  await p.reload();
  await wait('#enter:enabled');
  assert.equal((await ctx.cookies()).length, 0);
  pass('B01 logout failure retained through refresh, retry clears login');
  assert.equal(failures.length, 0, 'browser errors ' + failures.join(','));
  assert.ok(
    [
      'panel.css',
      'panel.js',
      'rack.svg',
      'mark.svg',
      'workspace.js',
      'workspace.css',
      'dashboard.js',
      'statistics.js',
    ].every((n) => loaded.has(n)),
  );
  pass('same-origin assets and no page errors');
  const off = await browser.newContext({
    ignoreHTTPSErrors: true,
    javaScriptEnabled: false,
    viewport: { width: 390, height: 844 },
  });
  const offPage = await off.newPage();
  await offPage.goto(url);
  assert.match(await offPage.innerText('body'), /请启用 JavaScript/);
  assert.equal(await offPage.innerText('#enter'), '登录');
  assert.ok(await offPage.isDisabled('#enter'));
  if (process.env.MP_CAPTURE && engine === 'chromium')
    await offPage.screenshot({ path: join(process.env.MP_CAPTURE, 'B05-no-js.png') });
  await off.close();
  await ctx.close();
  pass('B05 disabled JS has instructions and no false progress indicator');
}
async function test() {
  const chosen = process.env.MP_ENGINE || 'chromium';
  for (const key of chosen === 'all' ? ['chromium', 'firefox', 'webkit'] : [chosen])
    await preview(suite, engines[key]);
}
test().catch((e) => {
  const frames = e.stack
    ?.split('\n')
    .filter((l) => l.includes('browser.cjs:'))
    .map((l) => l.match(/browser.cjs:\d+/)?.[0]);
  console.error(
    'Browser check failed',
    e.name,
    frames,
    e.name === 'AssertionError' ? e.message.split('\n')[0].slice(0, 110) : '',
  );
  process.exitCode = 1;
});
