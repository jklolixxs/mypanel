// Test real operations only through the isolated, authenticated lab session.
const { lab } = require('./lab-browser.cjs');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');
lab(async ({ page, call, login, route, btn, guest, auth, url, browser }) => {
  assert.equal(guest('hostname').trim(), 'mypanel-lab');
  const phase = process.argv[2] || 'all';
  const wanted = (k) => phase === 'all' || phase === k;
  const click = (t, x = page) => btn(t, x).click();
  const active = () => page.locator('dialog[open]').last();
  const row = (v, x = page) => x.locator('tbody tr').filter({ hasText: v }).first();
  const submit = async (inputs, button) => {
    const m = active();
    await m.waitFor();
    for (const [name, value] of Object.entries(inputs)) await m.locator('[name="' + name + '"]').fill(value);
    const node = await m.elementHandle();
    await click(button, m);
    for (let i = 0; i < 210; i++) {
      if (!(await node.evaluate((d) => d.open && d.isConnected))) return;
      if (await m.locator('.form-error .tip.error').count()) throw Error('Form failed: ' + button);
      await wait(200);
    }
    throw Error('Timeout ' + button);
  };
  await login();
  if (await btn('知道了').count()) await click('知道了');
  if (wanted('web')) {
    assert.ok((await call('home.summary')).databases >= 4);
    for (let i = 0; i < 3; i++)
      guest('curl --max-time 15 -fsS --noproxy "*" -H "Host: proxy.test" http://127.0.0.1:18181/ >/dev/null');
    const x = await call('sites.analytics', { minutes: 10 });
    assert.ok(x.total.n >= 3 && x.points.length === 60 && x.total.p95 != null);
    await click('刷新数据');
    await page.locator('.site-totals').waitFor();
    await click('网站监控', page.locator('.site-summary'));
    await page.locator('[data-ready="analytics"]').waitFor();
    assert.equal(await page.locator('canvas:visible').count(), 1);
    console.log('PASS Caddy requests to homepage, 60-bin site analytics and real P95');
  }
  if (wanted('alerts')) {
    await route('settings');
    await click('告警');
    await btn('调整阈值').waitFor();
    const { settings } = await call('settings.read');
    try {
      await click('调整阈值');
      await submit({ disk: '1' }, '保存');
      await row('磁盘').waitFor();
      await click('确认收到', row('磁盘'));
      await row('磁盘').getByText('已确认', { exact: true }).waitFor();
    } finally {
      await call('settings.save', { disk: settings.disk });
    }
    await click('立即检查');
    await row('磁盘').getByText('已恢复', { exact: true }).waitFor();
    console.log('PASS settings threshold, persistent alert, acknowledgement and recovery');
  }
  if (wanted('sessions')) {
    const other = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const q = await other.newPage();
      await q.goto(url);
      await q.fill('#account', auth.user);
      await q.fill('#password', auth.password);
      await q.click('#enter');
      await q.locator('[data-ready="home"]').waitFor();
      await route('settings');
      await click('安全与会话', page.locator('.page-body .tabs'));
      await click('退出其他设备');
      await submit({}, '确认退出');
      await q.reload();
      await q.locator('#enter:enabled').waitFor();
      assert.equal((await call('sessions.list')).length, 1);
    } finally {
      await other.close();
    }
    console.log('PASS two independent browsers, revoke other logins, preserve current device');
  }
  if (wanted('docker')) {
    await route('docker');
    await click('网络', page.locator('.tabs'));
    await click('bridge', page.locator('.page-body tbody'));
    await active().getByText('关联容器').waitFor();
    await click('关闭', active());
    await click('镜像', page.locator('.tabs'));
    await click('nginx', page.locator('.page-body tbody'));
    await active().getByText('文件层数').waitFor();
    await click('关闭', active());
    console.log('PASS Docker image and network detail dialogs');
  }
  for (const [engine, label] of [
    ['mysql', 'MySQL'],
    ['postgres', 'PostgreSQL'],
  ]) {
    if (!wanted('sql') && !wanted(engine)) continue;
    const item = (await call('docker.db.list')).rows.find((x) => x.name === 'panel-' + engine);
    const name = 'flow' + randomBytes(5).toString('hex');
    const value = "书目 · 新品 O'Brien";
    await call('docker.db.create', { id: item.id, name });
    try {
      await route('database');
      await click(label, page.locator('.tabs'));
      await row(name).waitFor();
      await click('浏览', row(name));
      await click('创建表', active());
      await submit({ table: 'products', column0: 'title' }, '创建表');
      await row('products', active()).waitFor();
      await click('表结构', row('products', active()));
      await row('title', active()).waitFor();
      await click('关闭', active());
      await click('插入记录', row('products', active()));
      await submit({ value_title: value }, '插入记录');
      await click('浏览数据', row('products', active()));
      await row(value, active()).waitFor();
      const [dl] = await Promise.all([page.waitForEvent('download'), click('导出本页 CSV', active())]);
      assert.ok(readFileSync(await dl.path(), 'utf8').includes(value));
      await page.setViewportSize({ width: 390, height: 844 });
      await wait(200);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      await click('详情 1', active());
      await row(value, active()).waitFor();
      await page.setViewportSize({ width: 1440, height: 970 });
      while (await page.locator('dialog[open]').count()) await click('关闭', active());
      console.log(
        'PASS ' + engine + ' create table and insert with form, structure, page CSV, mobile row details'
      );
    } finally {
      await call('docker.db.drop', { id: item.id, name });
    }
  }
  await page.locator('.top-actions [aria-label="退出登录"]').click();
  await page.locator('#access').waitFor();
}).catch((e) => {
  console.error('Management test could not run', e.name);
  process.exitCode = 1;
});
