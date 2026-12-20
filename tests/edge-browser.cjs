'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { login } = require('./dev.cjs');
const engines = require('playwright');
const capture = process.env.MP_CAPTURE;
const list =
  process.env.MP_ENGINE === 'all' ? ['chromium', 'firefox', 'webkit'] : [process.env.MP_ENGINE || 'chromium'];

async function test(engine) {
  const { fixture } = await import('./edge-fixture.mjs');
  const { r, c, password, manager, collected } = await fixture();
  let browser;
  try {
    browser = await engines[engine].launch({
      headless: true,
      executablePath: engine === 'chromium' ? process.env.MYPANEL_BROWSER : undefined,
    });
    const p = await browser.newPage({
      ignoreHTTPSErrors: true,
      viewport: { width: 1440, height: 960 },
      locale: 'zh-CN',
    });
    const url = 'https://127.0.0.1:' + c.port + '/' + c.entry + '/';
    const external = [],
      errors = [];
    p.on('pageerror', (e) => errors.push(e.name));
    p.on('request', (r) => {
      if (!r.url().startsWith(url)) external.push(r.method());
    });
    p.setDefaultTimeout(9000);
    const modal = () => p.locator('dialog[open]').last();
    const click = (name, area = p) => area.getByRole('button', { name, exact: true }).first().click();
    const ready = () => p.locator('[data-ready=xray]').waitFor();
    const input = (name) => modal().locator('[name="' + name + '"]');
    const action = async (label) => {
      await click(label);
      await click('确认' + label, modal());
      await p.locator('dialog[open]').waitFor({ state: 'hidden' });
      await ready();
    };
    async function layout(name, width, height = 960) {
      if (capture) await p.locator('#notices .toast').first().waitFor({ state: 'hidden' });
      await p.setViewportSize({ width, height });
      await p.waitForTimeout(160);
      const overflow = await p.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll('dialog[open] .modal-body,.edge-live,.edge-details,.edge-path'),
        ]
          .filter((el) => el.scrollWidth > el.clientWidth + 2)
          .map((el) => el.className || el.nodeName),
      );
      assert.deepEqual(overflow, [], name + ' @ ' + width + ' horizontal overflow ' + overflow.join(','));
      if (capture) {
        fs.mkdirSync(capture, { recursive: true });
        await p.screenshot({
          path: join(capture, engine + '-' + name + '-' + width + '.png'),
          fullPage: true,
          animations: 'disabled',
        });
      }
    }
    manager.edge.enabled = false;
    manager.config.proxied = false;
    await login(p, url, c.auth.user, password);
    await p.locator('.page-body[data-ready=home]').waitFor();
    if (await p.getByRole('button', { name: '知道了' }).count()) await click('知道了');
    await p.locator('[data-route=web]').click();
    await p.locator('[data-route=xray]').click();
    await ready();
    await p.getByText('尚未启用联动', { exact: true }).waitFor();
    await layout('disabled', 1260);
    await layout('disabled', 320, 740);
    manager.edge.enabled = true;
    // The worker and displayed gateway state are fixtures. transport.mjs still handles real local TLS.
    manager.config = { ...manager.config, proxied: true };
    await click('重新检查');
    await ready();
    await layout('empty', 1440);
    await click('创建联动配置');
    await layout('editor', 320, 740);
    await layout('editor', 1440);
    await input('domain').fill('portal.test');
    await input('certId').selectOption({ index: 1 });
    for (const k of ['visionId', 'xhttpId', 'shortId', 'path']) await click('生成', input(k).locator('..'));
    const sensitive = await Promise.all(
      ['visionId', 'xhttpId', 'shortId', 'path'].map((k) => input(k).inputValue()),
    );
    assert(sensitive.every((x) => x.length >= 16));
    await input('webPort').fill('34081');
    await click('校验配置', modal());
    await modal().locator('.form-error .tip').waitFor();
    assert(!collected.includes('apply'));
    await input('webPort').fill('34443');
    await click('校验配置', modal());
    await p.getByText('配置、证书、Xray、OpenResty 和监听端口校验通过。').waitFor();
    await click('取消', modal());
    assert(!collected.includes('apply'));
    await click('校验配置', modal());
    await click('确认应用配置', modal());
    await modal().locator('.form-error .tip').waitFor();
    assert(!collected.includes('apply'));
    await input('saved').check();
    await click('确认应用配置', modal());
    await p.locator('dialog[open]').first().waitFor({ state: 'hidden' });
    await ready();
    await action('启动');
    console.log(
      'PASS',
      engine,
      'login, disabled and empty state, generated inputs, validation errors, cancellation, confirmed apply and start',
    );
    await click('编辑配置');
    for (const k of ['visionId', 'xhttpId', 'path', 'privateKey', 'shortId', 'decryption'])
      assert.equal(await input(k).inputValue(), '');
    await input('loglevel').selectOption('error');
    await click('校验配置', modal());
    await click('确认应用配置', modal());
    await p.locator('dialog[open]').first().waitFor({ state: 'hidden' });
    await ready();
    await p.getByText('仅错误', { exact: true }).waitFor();
    await layout('desktop', 1440, 1160);
    for (const w of [1440, 1024, 768, 390, 320]) await layout('running', w, w <= 390 ? 844 : 960);
    await p.setViewportSize({ width: 1440, height: 960 });
    await click('切换亮暗主题');
    await p.locator('html[data-theme=dark]').waitFor();
    await layout('dark', 1440, 1160);
    await layout('dark', 390, 844);
    await p.setViewportSize({ width: 1440, height: 960 });
    await click('查看差异');
    await modal().getByText('版本对比', { exact: true }).waitFor();
    await click('关闭', modal());
    await click('回滚到上一版');
    await click('确认回滚', modal());
    await p.locator('dialog[open]').waitFor({ state: 'hidden' });
    await ready();
    await p.getByText('警告与错误', { exact: true }).waitFor();
    await action('重启');
    await click('刷新日志');
    assert(collected.includes('logs'));
    await action('停止');
    await p.locator('.edge-live').getByText('已停止', { exact: true }).first().waitFor();
    await click('编辑配置');
    await input('bind').selectOption('public');
    await click('校验配置', modal());
    await click('确认应用配置', modal());
    await p.locator('dialog[open]').first().waitFor({ state: 'hidden' });
    await ready();
    await click('启动');
    await input('domain').fill('wrong.test');
    await click('确认启动', modal());
    await modal().locator('.form-error .tip').waitFor();
    await click('取消', modal());
    assert.equal(collected.filter((op) => op === 'start').length, 1);
    // If a profile becomes unreadable, administrators must still be able to stop the service.
    await click('启动');
    await input('domain').fill('portal.test');
    await click('确认启动', modal());
    await p.locator('dialog[open]').waitFor({ state: 'hidden' });
    await ready();
    const backend = manager.call;
    manager.call = async (...args) => {
      const result = await backend(...args);
      if (args[1] === 'config') return { ...result, active: null, activeUnavailable: true };
      return result;
    };
    await click('刷新联动状态');
    await p.getByText('当前版本不可读', { exact: true }).waitFor();
    await action('停止');
    await p.getByRole('button', { name: '重新配置' }).waitFor();
    manager.call = backend;
    await click('回滚到上一版');
    await click('确认回滚', modal());
    await p.locator('dialog[open]').waitFor({ state: 'hidden' });
    await ready();
    await p.getByRole('button', { name: '编辑配置', exact: true }).waitFor();
    console.log('PASS', engine, 'unreadable current profile still allows confirmed stop and rollback');
    const content = await p.evaluate(
      () =>
        document.body.innerText + JSON.stringify([localStorage, sessionStorage, history.state, location.href]),
    );
    assert(!sensitive.some((x) => content.includes(x)));
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    console.log(
      'PASS',
      engine,
      'redaction, versions, rollback, restart, logs, stop, public confirmation and responsive layouts',
    );
  } finally {
    await browser?.close();
    await r.cleanup();
  }
}
(async () => {
  for (const engine of list) await test(engine);
})().catch((e) => {
  console.error(
    e.stack
      ?.split('\n')
      .filter((x) => !x.includes('https://'))
      .slice(0, 10)
      .join('\n'),
  );
  process.exitCode = 1;
});
