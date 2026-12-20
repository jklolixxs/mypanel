// Optional continuation of gallery.cjs on the same disposable QEMU fixture.
const { lab } = require('./lab-browser.cjs');
const { join } = require('node:path');
const { mkdirSync } = require('node:fs');
const assert = require('node:assert/strict');

lab(async ({ page, login, route, btn, auth, call, guest }) => {
  assert.equal(guest('hostname').trim(), 'mypanel-lab');
  const root = join(process.env.MP_LAB, 'gallery');
  mkdirSync(root, { recursive: true });
  const modal = () => page.locator('dialog[open]').last();
  const row = (name) => page.locator('.page-body tbody tr').filter({ hasText: name }).first();
  const field = (name) => modal().locator('[name="' + name + '"]');
  const shot = async (name, dialogs = 0) => {
    await page.waitForTimeout(600);
    assert.equal(await page.locator('.failure,[data-error],input[type=password]:visible').count(), 0);
    assert.equal(await page.locator('dialog[open]').count(), dialogs);
    assert.equal(await page.inputValue('#password'), '');
    assert.equal(await page.inputValue('#login-code'), '');
    const visible = await page.evaluate(() =>
      [document.body.innerText, ...[...document.querySelectorAll('input,textarea')].filter((x) => x.getClientRects().length).map((x) => x.value)].join('\n'),
    );
    for (const token of [auth.entry, auth.password, auth.user])
      if (visible.includes(token)) throw Error('Unexpected personal data');
    if (/-----BEGIN |otpauth:|https?:\/\/\S+:\S+@/.test(visible)) throw Error('Sensitive content');
    const bounds = await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth]);
    assert.ok(bounds[1] <= bounds[0] + 1);
    await page.screenshot({ path: join(root, name + '.png'), fullPage: false, animations: 'disabled' });
    for (let i = 0; i < dialogs; i++) {
      await btn('关闭窗口', modal()).click();
      await page.waitForFunction((count) => document.querySelectorAll('dialog[open]').length === count, dialogs-i-1);
    }
    console.log('PASS preview', name);
  };
  await page.setViewportSize({ width: 1440, height: 1170 });
  await login();
  if (await btn('知道了').count()) await btn('知道了').click();
  assert.ok((await call('home.summary')).settings.hideAddress);
  await route('sites');
  await btn('配置', row('landing.test')).click();
  await field('port').waitFor();
  assert.equal(await field('tls').inputValue(), 'manual');
  await shot('21-site-settings', 1);
  await route('database');
  await btn('浏览', row('cityblog')).click();
  await modal().getByText('wp_posts').first().waitFor();
  await shot('22-tables', 1);
  await page.setViewportSize({ width: 1440, height: 970 });
  const dns = [];
  try {
    for (const [name, content] of [['landing.test','192.0.2.11'],['proxy.test','192.0.2.12'],['blog.test','192.0.2.13']]) {
      const item = await call('dns.save', { type: 'A', name, ttl: 300, content });
      dns.push(item.id);
    }
    await route('dns');
    await row('blog.test').waitFor();
    await shot('23-dns');
  } finally {
    for(const id of dns) await call('dns.delete', {id});
  }
  await route('templates');
  await btn('创建模板').click();
  await field('name').fill('welcome');
  await shot('24-templates', 1);
  await route('runtime');
  await row('demo-python').waitFor();
  await shot('25-runtime');
  await route('process');
  await page.locator('.page-body tbody tr').first().waitFor();
  await shot('26-processes');
  await route('firewall');
  await btn('添加规则').click();
  await field('source').fill('192.0.2.50');
  await field('port').fill('8443');
  await btn('预览规则', modal()).click();
  await btn('应用规则', modal()).waitFor();
  await shot('27-firewall', 2);
  await route('ssh');
  await btn('调整会话').click();
  await field('grace').waitFor();
  await shot('28-ssh', 1);
  await route('network');
  await row('enp0s2').waitFor();
  await shot('29-network');
  await route('vm');
  await shot('30-vm');
  await route('reports');
  await shot('31-reports');
  await route('settings');
  await btn('告警', page.locator('.page-body .tabs')).click();
  await btn('调整阈值').click();
  await field('disk').waitFor();
  await shot('32-alerts', 1);
  await route('docker');
  await btn('镜像', page.locator('.page-body .tabs')).click();
  await btn('nginx', page.locator('.page-body tbody')).click();
  await modal().getByText('文件层数').waitFor();
  await shot('33-image', 1);
  await route('files');
  for (const name of ['sites', 'landing', 'index.html']) await btn(name, row(name)).click();
  await modal().locator('textarea').waitFor();
  await shot('34-editor', 1);
  await page.locator('.top-actions [aria-label="退出登录"]').click();
  await page.locator('#access').waitFor();
  console.log('PASS 14 additional browser previews with real QEMU resources');
}).catch((e) => {
  console.error('Gallery detail test failed', e.name);
  process.exitCode = 1;
});
