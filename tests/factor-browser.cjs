// Tests use a clock offset so each submission is a new authenticator time step.
const { preview, login } = require('./dev.cjs');
const { strict: assert } = require('node:assert');
const { TOTP } = require('../vendor/otp.cjs');
const engines = require('playwright');
const all =
  process.env.MP_ENGINE === 'all' ? ['chromium', 'webkit', 'firefox'] : [process.env.MP_ENGINE || 'chromium'];
async function exercise(engine) {
  console.log('Browser', engine);
  let now = Date.now();
  await preview(
    async ({ browser, url, user, password }) => {
      const p = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1350, height: 880 } });
      p.setDefaultTimeout(11000);
      const requests = [],
        errors = [];
      p.on('pageerror', () => errors.push('page'));
      p.on('request', (r) => {
        if (!r.url().startsWith(url)) requests.push('external');
      });
      const click = (name, parent = p) => parent.getByRole('button', { name, exact: true }).first().click();
      const modal = () => p.locator('dialog[open]').last();
      const fill = (key, v) =>
        modal()
          .locator('[name="' + key + '"]')
          .fill(v);
      await login(p, url, user, password);
      await p.locator('.page-body[data-ready=home]').waitFor();
      if (await p.getByRole('button', { name: '知道了' }).count()) await click('知道了');
      await click('安全与会话');
      await click('启用两步验证');
      await fill('password', password);
      await click('下一步', modal());
      const canvas = p.locator('canvas.enroll-qr');
      await canvas.waitFor();
      const secret = await p.locator('details.manual-otp code').textContent();
      assert.ok(/^[A-Z2-7]{32}$/.test(secret));
      const testCode = () => new TOTP({ secret }).generate({ timestamp: now });
      await p.setViewportSize({ width: 320, height: 750 });
      assert.ok(
        await modal().evaluate(
          (x) => x.scrollWidth <= x.clientWidth + 1 && x.getBoundingClientRect().width <= innerWidth,
        ),
      );
      if (process.env.MP_QR) {
        const jsQR = require(process.env.MP_QR);
        const { data, size } = await canvas.evaluate((c) => ({
          size: c.width,
          data: Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data),
        }));
        const qr = jsQR(new Uint8ClampedArray(data), size, size);
        assert.ok(qr?.data.startsWith('otpauth://totp/'));
        const parsed = new URL(qr.data);
        assert.ok(
          parsed.searchParams.get('secret') === secret && parsed.searchParams.get('issuer') === 'mypanel',
        );
        console.log('PASS', engine, 'local QR decodes to matching TOTP settings');
      }
      await fill('code', testCode());
      await click('确认绑定', modal());
      await p.getByRole('button', { name: '关闭两步验证' }).waitFor();
      await p.locator('.top-actions [aria-label="退出登录"]').click();
      await p.locator('#access').waitFor();
      await p.fill('#account', user);
      await p.fill('#password', password);
      await click('登录');
      await p.waitForSelector('#login-code:visible');
      assert.ok(!(await p.inputValue('#password')));
      await p.fill('#login-code', testCode());
      await click('验证并登录');
      await p.locator('#auth-note').filter({ hasText: '已使用' }).waitFor();
      now += 30000;
      await p.fill('#login-code', testCode());
      await click('验证并登录');
      await p.waitForSelector('.overview');
      console.log('PASS', engine, 'narrow screen enrollment, logout and two-step login');
      now += 315000;
      await click('切换亮暗主题');
      await p.getByRole('dialog', { name: '再次确认身份' }).waitFor();
      await fill('password', password);
      await fill('code', testCode());
      await click('确认身份', modal());
      await p.waitForSelector('html[data-theme="dark"] .overview');
      await p.setViewportSize({ width: 1350, height: 880 });
      await click('安全与会话');
      await click('关闭两步验证');
      now += 30000;
      await fill('password', password);
      await fill('code', testCode());
      await click('确认关闭', modal());
      await p.getByRole('button', { name: '启用两步验证' }).waitFor();
      assert.ok(!errors.length && !requests.length);
      console.log('PASS', engine, 'two-factor confirmation, unbind and same-origin resources');
    },
    engines[engine],
    { now: () => now },
  );
}
(async () => {
  for (const k of all) await exercise(k);
})().catch((e) => {
  console.error(
    'FAIL browser authentication',
    e.name,
    e.message.split('\n')[0].slice(0, 62),
    e.stack?.match(/factor-browser.cjs:\d+/g),
  );
  process.exitCode = 1;
});
