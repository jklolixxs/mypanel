// Real Caddy, per-task history and batch container lifecycle in a disposable VM.
const { lab } = require('./lab-browser.cjs');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
lab(async ({ page, guest, login, btn, route, call, snap }) => {
  assert.equal(guest('hostname').trim(), 'mypanel-lab');
  const wanted = process.argv[2] || 'all';
  assert.ok(['all', 'sites', 'batch'].includes(wanted));
  const tag = 'check' + randomBytes(5).toString('hex');
  const modal = () => page.locator('dialog[open]').last();
  const click = (name, scope = page) => btn(name, scope).click();
  const field = (key) => modal().locator('[name="' + key + '"]');
  const row = (value) => page.locator('.page-body tbody tr').filter({ hasText: value }).first();
  const done = (label) => console.log('PASS', label);
  await login();
  if (await btn('知道了').count()) await click('知道了');
  if (wanted !== 'batch') {
    const domain = tag + '.test',
      port = 18692;
    const sites = async () => (await call('sites.list')).rows;
    const certs = async () => (await call('certs.list')).rows;
    const item = await call('certs.generate', { name: tag, domain });
    assert.match(item.id, /^[a-f0-9]{24}$/);
    let site;
    try {
      site = await call('sites.save', {
        name: tag,
        domains: domain,
        port,
        type: 'static',
        tls: 'manual',
        cert: item.id,
      });
      const fingerprint = () =>
        guest(
          'echo | openssl s_client -connect 127.0.0.1:18692 -servername ' +
            domain +
            ' 2>/dev/null | openssl x509 -noout -fingerprint -sha256',
        )
          .trim()
          .split('=')
          .at(-1);
      assert.equal(fingerprint(), item.fingerprint);
      await route('certs');
      await click('重新签发', row(tag));
      await field('name').fill('renewed-' + tag);
      await field('confirm').check();
      await click('确认更新并切换', modal());
      await modal().waitFor({ state: 'hidden' });
      await row('renewed-' + tag).waitFor();
      const after = await certs();
      const changed = after.find((c) => c.name === 'renewed-' + tag);
      assert.equal(changed.bindings.length, 1);
      assert.equal(changed.bindings[0].id, site.id);
      assert.equal(after.find((c) => c.id === item.id).bindings.length, 0);
      assert.notEqual(changed.fingerprint, item.fingerprint);
      assert.equal(fingerprint(), changed.fingerprint);
      done('browser certificate reissue and binding, old certificate retained, live TLS verified');
      await route('analytics');
      await click('可用性监测');
      await click('添加监测');
      await field('target').selectOption(site.id);
      await click('开启监测', modal());
      await modal().waitFor({ state: 'hidden' });
      await row(tag).waitFor();
      const task = (await call('tasks.availability')).rows.find((t) => t.target === site.id);
      assert.ok(task && task.enabled && task.every === 5);
      await click('立即检查', row(tag));
      await row(tag).getByText('100%', { exact: true }).waitFor();
      await click('检查记录', row(tag));
      await modal().getByText('HTTP 200', { exact: true }).waitFor();
      const [out] = await Promise.all([page.waitForEvent('download'), click('导出 CSV', modal())]);
      assert.ok(fs.readFileSync(await out.path(), 'utf8').includes(domain));
      await out.delete();
      await click('关闭', modal());
      await snap('monitor-task', [], true);
      await call('sites.toggle', { id: site.id });
      await click('立即检查', row(tag));
      await row(tag).getByText('50%', { exact: true }).waitFor();
      const records = (await call('tasks.availability', { id: task.id })).samples;
      assert.equal(records.length, 2);
      assert.equal(records[0].ok, false);
      assert.equal(records[1].status, 200);
      const alarms = async () =>
        (await call('alerts.list', { refresh: true })).rows.filter((r) => r.key === 'task-' + task.id);
      assert.ok((await alarms()).some((a) => !a.resolved));
      await call('sites.toggle', { id: site.id });
      await click('立即检查', row(tag));
      await row(tag)
        .getByText(/66[.,]67%/)
        .waitFor();
      assert.ok((await alarms()).every((a) => a.resolved));
      await page.setViewportSize({ width: 320, height: 700 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await click('管理任务', row(tag));
      await field('target').waitFor();
      assert.equal(await field('target').inputValue(), site.id);
      await click('取消', modal());
      await page.setViewportSize({ width: 1440, height: 970 });
      done('browser 24-hour checks, hourly display, export, failure and recovery, targeted task at 320 px');
    } finally {
      if (site) {
        for (const t of (await call('tasks.availability')).rows.filter((x) => x.target === site.id))
          await call('tasks.delete', { id: t.id });
        const s = (await sites()).find((x) => x.id === site.id);
        if (s?.active) await call('sites.toggle', { id: s.id });
        if (s) await call('sites.delete', { id: site.id });
        const path = 'sites/' + tag;
        await call('files.delete', { path });
        await call('files.purge', { id: (await call('files.trash')).find((x) => x.path === path).id });
      }
      for (const c of (await certs()).filter((c) => c.id === item.id || c.name === 'renewed-' + tag))
        await call('certs.delete', { id: c.id });
    }
  }
  if (wanted !== 'sites') {
    const items = [];
    const mine = async () =>
      (await call('docker.containers')).filter((x) => items.some((i) => i.id === x.id && i.name === x.name));
    const visit = async () => {
      await route('docker');
      await click('容器', page.locator('.tabs'));
      await row(tag).waitFor();
    };
    const checkbox = (name) => page.getByRole('checkbox', { name: '选择容器 ' + name, exact: true });
    async function batch(title, n, skip = 0) {
      for (const x of items) await checkbox(x.name).check();
      await click('批量' + title);
      await click('确认' + title, modal());
      await btn('完成并刷新', modal()).waitFor({ timeout: 85000 });
      const summary = await modal().locator('.file-progress [role=status]').innerText();
      assert.ok(summary.includes('成功 ' + n + ' · 失败 0 · 跳过 ' + skip));
      await click('完成并刷新', modal());
      await modal().waitFor({ state: 'hidden' });
      await page.getByText('已选 0 个', { exact: true }).waitFor();
    }
    try {
      for (const suffix of ['-a', '-b']) {
        const x = await call('docker.create', { name: tag + suffix, image: 'nginx:alpine', restart: 'no' });
        assert.match(x.id, /^[0-9a-f]{64}$/);
        items.push(x);
      }
      await call('docker.activity', { id: items[0].id, action: 'stop' });
      await visit();
      await batch('停止', 1, 1);
      assert.equal((await mine()).filter((x) => x.state === 'exited').length, 2);
      await batch('启动', 2);
      assert.equal((await mine()).filter((x) => x.state === 'running').length, 2);
      await batch('重启', 2);
      assert.equal((await mine()).filter((x) => x.state === 'running').length, 2);
      done('browser Docker batch start, stop, restart and skip a stopped container');
    } finally {
      for (const x of await mine()) {
        if (x.state === 'running') await call('docker.activity', { id: x.id, action: 'stop' });
        await call('docker.activity', { id: x.id, action: 'remove' });
      }
      assert.equal((await mine()).length, 0);
    }
  }
  await page.locator('.top-actions [aria-label="退出登录"]').click();
  await page.locator('#access').waitFor();
}).catch((e) => {
  console.error('Lab unavailable', e.name);
  process.exitCode = 1;
});
