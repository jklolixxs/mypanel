// Test the deployed service, not only the local Docker class. All commands are gated by lab().
const { lab } = require('./lab-browser.cjs');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const current = process.argv[2] || 'mysql';
const targets = { mysql: ['MySQL', 21306], postgres: ['PostgreSQL', 21432], mongo: ['MongoDB', 21017] };
lab(async ({ page, auth, login, call, route, snap, btn }) => {
  const [label, port] = targets[current],
    name = 'panel-' + current;
  const click = async (title, parent) => btn(title, parent).click();
  const modal = () => page.locator('dialog[open]').last();
  const row = (value, where = page) => where.locator('tbody tr').filter({ hasText: value }).first();
  const fill = async (values, button) => {
    const m = modal();
    await m.waitFor();
    for (const [name, value] of Object.entries(values)) {
      const el = m.locator('[name="' + name + '"]');
      if ((await el.evaluate((x) => x.tagName)) === 'SELECT') await el.selectOption(value);
      else await el.fill(String(value));
    }
    const before = await page.locator('dialog[open]').count();
    await click(button, m);
    const ends = Date.now() + 270000;
    while ((await page.locator('dialog[open]').count()) >= before) {
      const msg = await modal()
        .locator('.form-error')
        .textContent({ timeout: 650 })
        .catch(() => '');
      if (msg) throw Error('Error ' + msg.substring(0, 140));
      if (Date.now() > ends) throw Error('Timeout ' + button);
      await wait(250);
    }
  };
  const pass = (label) => console.log('PASS', current, label);
  const secret = () => randomBytes(20).toString('hex');
  await login();
  if (await btn('知道了').count()) await click('知道了');
  await route('database');
  await click(label, page.locator('.page-body .tabs'));
  if (!(await call('docker.db.list')).rows.some((x) => x.name === name)) {
    await click('安装实例');
    await fill({ name, port, password: secret() }, '安装实例');
    pass('browser installation');
  }
  const item = (await call('docker.db.list')).rows.find((x) => x.name === name);
  assert.ok(item);
  if (item.state !== 'running') await call('docker.activity', { action: 'start', id: item.container });
  const db = (op, input = {}) => call('docker.db.' + op, { id: item.id, ...input });
  if (!(await btn('创建', page.locator('.page-body')).count())) await click('刷新实例');
  await btn('创建', page.locator('.page-body')).waitFor({ timeout: 440000 });
  pass('server ready with actual version');
  const dbName = 'store',
    user = 'catalog';
  const catalog = () => db('catalog');
  const existing = (await catalog()).rows.find((r) => r.name === dbName);
  if (!existing) {
    await click('创建', page.locator('.page-body'));
    await fill({ name: dbName, description: '商品与库存' }, '创建');
  }
  await row(dbName).waitFor();
  if (!(await db('users')).includes(user)) {
    await click('用户', page.locator('.page-body'));
    await click('创建用户', modal());
    await fill({ user, password: secret(), name: dbName }, '创建');
    await row(user, modal()).waitFor();
    await click('关闭', modal());
  }
  await click('从服务器同步', page.locator('.page-body'));
  await row(dbName).getByText(user, { exact: true }).waitFor();
  assert.equal((await catalog()).rows.find((x) => x.name === dbName).description, '商品与库存');
  pass('browser create, assign user and verify server sync');
  if (!(await catalog()).rows.some((r) => r.name === 'journal')) {
    await click('创建', page.locator('.page-body'));
    await fill({ name: 'journal', description: '应用日志' }, '创建');
  }
  await row('journal').waitFor();
  await click('备份', row(dbName));
  await fill({}, '立即备份');
  assert.ok((await db('backups', { engine: current })).some((x) => x.name === dbName));
  await wait(3700);
  await snap('data-' + current);
  await click('备份列表', row(dbName));
  await modal().getByText('恢复', { exact: true }).first().waitFor();
  await snap('backups-' + current);
  await click('关闭', modal());
  await page.setViewportSize({ width: 390, height: 844 });
  await snap('data-' + current + '-390', [], true);
  pass('browser backup list and mobile layout');
  await page.locator('.top-actions [aria-label="退出登录"]').click();
  await page.locator('#access').waitFor();
}).catch((e) => {
  console.error('Lab database could not run', e.name);
  process.exitCode = 1;
});
