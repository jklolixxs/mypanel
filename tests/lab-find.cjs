// Search real data in the disposable integration fixture, without sending the query.
const { lab } = require('./lab-browser.cjs');
const assert = require('node:assert/strict');
lab(async ({ guest, page, btn, call, login, snap }) => {
  assert.equal(guest('hostname').trim(), 'mypanel-lab');
  await login();
  if (await btn('知道了').count()) await btn('知道了').click();
  let sent = false;
  const guarded = 'unique-needle-testing';
  const listener = (request) => {
    if ([request.url(), request.postData()].some((v) => v?.includes(guarded))) sent = true;
  };
  page.on('request', listener);
  const input = page.getByRole('combobox', { name: '查找功能或资源' });
  const option = page.getByRole('option');
  const find = async (query, label) => {
    await btn('快速查找').click();
    await input.fill(query);
    const target = option.filter({ hasText: label }).first();
    await target.waitFor();
    return target;
  };
  const ready = (route) => page.locator('[data-ready=' + route + ']').waitFor();
  const modal = () => page.locator('dialog[open]').last();
  await btn('快速查找').click();
  await input.fill(guarded);
  await page.getByText('没有匹配结果').waitFor();
  assert.equal(sent, false);
  await input.fill('landing.test');
  await option.filter({ hasText: 'landing.test' }).waitFor();
  await input.press('Enter');
  await ready('sites');
  await modal().getByText('网站详情', { exact: true }).waitFor();
  await modal().getByText('landing.test', { exact: true }).waitFor();
  assert.ok(
    !page.url().includes('landing') &&
      !(await page.evaluate(() => JSON.stringify(history.state))).includes('landing'),
  );
  await btn('网站监控', modal()).click();
  await ready('analytics');
  const site = (await call('sites.list')).rows.find((x) => x.name === 'landing');
  assert.equal(await page.getByLabel('网站范围', { exact: true }).inputValue(), site.id);
  await btn('可用性监测').click();
  await page.locator('.probe-legend').waitFor();
  await page.goBack();
  await page.locator('canvas:visible').waitFor();
  await page.goForward();
  await page.locator('.probe-legend').waitFor();
  assert.equal(await page.getByLabel('网站范围', { exact: true }).inputValue(), site.id);
  console.log(
    'PASS browser search stays local, opens selected website, scoped analytic tabs survive navigation',
  );
  await (await find('web-nginx', '容器 · nginx')).click();
  await ready('docker');
  await btn('web-nginx').waitFor();
  assert.equal(await page.locator('.page-body tbody tr').count(), 1);
  await btn('查看全部').click();
  await btn('web-nginx').waitFor();
  await page.locator('.page-body tbody tr').nth(1).waitFor();
  const db = await find('panel-postgres', '数据库 · postgres');
  await db.click();
  await ready('database');
  assert.equal(await page.locator('.page-body .tabs .selected').first().innerText(), 'PostgreSQL');
  await page.locator('tbody tr').filter({ hasText: 'store' }).first().waitFor();
  console.log('PASS browser search sends a container ID or managed DB identity to the intended view');
  await page.setViewportSize({ width: 320, height: 740 });
  await (await find('Compose', '编排')).click();
  await ready('docker');
  assert.equal(await page.locator('.page-body .tabs .selected').first().innerText(), '编排');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.equal(sent, false);
  await page.locator('.top-actions [aria-label="退出登录"]').click();
  await page.locator('#access').waitFor();
  console.log('PASS 320px find, Compose shortcut and logout');
}).catch((e) => {
  console.error('Lab unavailable', e.name);
  process.exitCode = 1;
});
