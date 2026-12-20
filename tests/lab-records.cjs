// Lab-only browser check. All data is scoped to this run's own temporary database.
const { lab } = require('./lab-browser.cjs');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');

lab(async ({ guest, page, login, btn, route, call }) => {
  assert.equal(guest('hostname').trim(), 'mypanel-lab');
  await login();
  if (await btn('知道了').count()) await btn('知道了').click();
  const active = () => page.locator('dialog[open]').last();
  const row = (value, where = active()) => where.locator('tbody tr').filter({ hasText: value }).first();
  const click = (name, where = active()) => btn(name, where).click();
  const field = (name) => active().locator('[name="' + name + '"]');
  const select = process.argv[2] || 'all';
  assert.ok(['all', 'mysql', 'postgres'].includes(select));
  for (const [engine, label] of [
    ['mysql', 'MySQL'],
    ['postgres', 'PostgreSQL'],
  ]) {
    if (select !== 'all' && select !== engine) continue;
    const item = (await call('docker.db.list')).rows.find((r) => r.name === 'panel-' + engine);
    assert.ok(item && item.state === 'running');
    const name = 'edit' + randomBytes(10).toString('hex');
    const base = { id: item.id, name };
    const browse = (action, params = {}) =>
      call('docker.db.browse', { ...base, table: 'products', action, ...params });
    await call('docker.db.create', base);
    try {
      await browse('createTable', {
        columns: [
          { name: 'title', type: 'varchar' },
          { name: 'note', type: 'text', nullable: true },
          { name: 'active', type: 'boolean' },
        ],
      });
      const note = "质检记录\r\nO'Brien\t🍏  ";
      for (const title of ['保留商品', '待改商品']) {
        await browse('insert', { values: { title, note, active: false } });
      }
      await route('database');
      await click(label, page.locator('.tabs'));
      await click('浏览', row(name, page.locator('.page-body')));
      await click('浏览数据', row('products'));
      const first = () => active().locator('tbody tr').first();
      await first().getByText('待改商品', { exact: true }).waitFor();
      await field('order').selectOption('asc');
      await first().getByText('保留商品', { exact: true }).waitFor();
      await field('primaryKey').fill('01');
      await click('查找');
      await active().getByRole('alert').filter({ hasText: '前导零' }).waitFor();
      await field('primaryKey').fill('9007199254740993');
      await field('primaryKey').press('Enter');
      await active().getByText('未找到该主键的记录', { exact: true }).waitFor();
      assert.equal(await field('primaryKey').inputValue(), '9007199254740993');
      assert.equal(await btn('导出本页 CSV', active()).count(), 0);
      await click('显示全部');
      await first().getByText('保留商品', { exact: true }).waitFor();
      assert.equal(await field('order').inputValue(), 'asc');
      await field('primaryKey').fill('2');
      await click('查找');
      await first().getByText('待改商品', { exact: true }).waitFor();
      assert.equal(await active().locator('tbody tr').count(), 1);
      const [dl] = await Promise.all([page.waitForEvent('download'), click('导出本页 CSV')]);
      const csv = readFileSync(await dl.path(), 'utf8');
      assert.ok(csv.includes('待改商品') && !csv.includes('保留商品'));
      await click('编辑', row('待改商品'));
      assert.equal(await field('value_id').count(), 0);
      assert.ok((await field('value_title').inputValue()) === '待改商品');
      assert.ok((await field('value_active').inputValue()) === 'false');
      await field('value_title').fill('已改商品');
      await click('保存修改');
      await row('已改商品').waitFor();
      assert.equal(await field('primaryKey').inputValue(), '2');
      assert.equal(await field('order').inputValue(), 'asc');
      const data = await browse('page');
      assert.ok(data.rows.length === 2 && data.rows[0].id === '2' && data.rows[0].note === note);
      await click('编辑', row('已改商品'));
      await field('value_title').fill('旧表单');
      await browse('updateRow', {
        original: data.rows[0],
        version: data.versions[0],
        values: { title: '并发更新' },
      });
      await click('保存修改');
      await active()
        .locator('.form-error')
        .getByText(/记录已更改/)
        .waitFor();
      await click('取消');
      await row('并发更新').waitFor();
      assert.ok((await browse('page')).rows[0].title === '并发更新');
      await page.setViewportSize({ width: 390, height: 844 });
      await click('删除', row('并发更新'));
      await field('confirm').fill('1');
      await click('确认删除');
      await active()
        .locator('.form-error')
        .getByText(/目标主键不符/)
        .waitFor();
      assert.equal((await browse('page')).rows.length, 2);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      await field('confirm').fill('2');
      await click('确认删除');
      await active().getByText('未找到该主键的记录', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      await click('显示全部');
      await row('保留商品').waitFor();
      const result = await browse('page');
      assert.ok(result.rows.length === 1 && result.rows[0].title === '保留商品');
      await page.setViewportSize({ width: 1440, height: 970 });
      while (await page.locator('dialog[open]').count()) await click('关闭');
      console.log(
        'PASS ' + engine + ' primary sort and lookup, scoped CSV, edit, conflict, delete and mobile reset',
      );
    } finally {
      await call('docker.db.drop', base);
    }
  }
  await page.locator('.top-actions [aria-label="退出登录"]').click();
  await page.locator('#access').waitFor();
}).catch((e) => {
  console.error('Lab record checks could not run', e.name);
  process.exitCode = 1;
});
