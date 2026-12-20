// Interactive checks against the disposable sample in lab-flows.cjs.
const { lab } = require('./lab-browser.cjs');
const assert = require('node:assert/strict');
lab(async ({ page: p, login, route, btn, call, guest }) => {
  const modal = () => p.locator('dialog[open]').last();
  const click = (name, parent = p) => btn(name, parent).click();
  const row = (name) => p.locator('tbody tr').filter({ hasText: name }).first();
  const ready = async (r) => p.locator('.page-body[data-ready="' + r + '"]').waitFor();
  const field = (key) => modal().locator('[name="' + key + '"]');
  await login();
  if (await btn('知道了').count()) await click('知道了');
  const original = (await call('sites.list')).rows.find((s) => s.name === 'landing');
  assert.ok(
    original &&
      original.active &&
      original.type === 'static' &&
      original.port === 18443 &&
      !original.routes?.length,
  );
  await route('sites');
  await click('配置', row('landing.test'));
  await click('添加路径代理', modal());
  await field('routePath0').fill('/api');
  await field('routeTarget0').fill('http://127.0.0.1:18385');
  await field('routeMode0').selectOption('strip');
  await click('保存并应用', modal());
  await modal().waitFor({ state: 'hidden' });
  await row('landing.test')
    .getByText(/1 条路径代理/)
    .waitFor();
  const saved = (await call('sites.list')).rows.find((s) => s.id === original.id);
  assert.ok(saved.routes.length === 1 && saved.routes[0].strip);
  const cert = (await call('certs.list')).rows.find((c) => c.id === original.cert);
  assert.ok(/^[a-f0-9]{24}$/.test(cert.id));
  const curl =
    'curl --silent --cacert /opt/mypanel/data/certs/' +
    cert.id +
    '/server.crt --noproxy "*" --resolve landing.test:18443:127.0.0.1 https://landing.test:18443';
  assert.ok(guest(curl + '/api').includes('Welcome to nginx'));
  assert.ok(guest(curl + '/').includes('服务器运行正常'));
  assert.ok(!guest(curl + '/apix').includes('Welcome to nginx'));
  await click('配置', row('landing.test'));
  await field('routePath0').waitFor();
  assert.equal(await field('routePath0').inputValue(), '/api');
  await click('移除此规则', modal());
  await click('保存并应用', modal());
  await modal().waitFor({ state: 'hidden' });
  assert.ok(!guest(curl + '/api').includes('Welcome to nginx'));
  console.log('PASS site form add, persist, match exactly, strip API prefix, remove and recheck HTTP');
  await route('files');
  await click('sites', row('sites'));
  await click('landing', row('landing'));
  await row('index.html').waitFor();
  assert.ok(
    !p.url().includes('landing') &&
      !(await p.evaluate(() => JSON.stringify(history.state))).includes('landing'),
  );
  await p.goBack();
  await row('landing').waitFor();
  assert.equal(await row('index.html').count(), 0);
  await p.goForward();
  await row('index.html').waitFor();
  await route('database');
  await click('PostgreSQL', p.locator('.page-body .tabs'));
  await row('store').waitFor();
  await route('apps');
  await p
    .getByRole('button', { name: /^已安装 [0-9]+/ })
    .first()
    .click();
  await row('web-nginx').waitFor();
  await p.goBack();
  await p.locator('.app-grid').waitFor();
  await p.goBack();
  await ready('database');
  await row('store').waitFor();
  assert.equal(await p.locator('.tabs [aria-current="page"]').first().innerText(), 'PostgreSQL');
  await p.goBack();
  await row('store').waitFor();
  assert.equal(await p.locator('.tabs [aria-current="page"]').first().innerText(), 'MySQL');
  console.log('PASS Back and Forward preserve file location, application tab and target database');
  await route('home');
  await p.setViewportSize({ width: 320, height: 700 });
  assert.equal(await p.locator('.sample-time').isVisible(), true);
  assert.equal(await btn('当前告警').isVisible(), true);
  await click('当前告警');
  await click('关闭', modal());
  console.log('PASS live sample time and alerts at 320 px');
  await p.locator('.top-actions [aria-label="退出登录"]').click();
  await p.locator('#access').waitFor();
}).catch((e) => {
  console.error('Failed to use isolated browser fixture', e.name);
  process.exitCode = 1;
});
