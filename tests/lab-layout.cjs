/* Run after lab-flows.cjs, against the same ephemeral VM. No browser profile is reused. */
const { lab } = require('./lab-browser.cjs');
const assert = require('node:assert/strict');
const names =
  'home sites certs dns templates runtime apps database docker vm files monitor firewall process ssh disks network terminal tasks tools waf nodes reports analytics sync integrity ha appearance logs settings'.split(
    ' ',
  );
lab(async ({ browser, page: p, route, snap, login, btn, call, clean }) => {
  const click = (name, scope) => btn(name, scope).click();
  p.on('response', (response) => {
    if (response.status() >= 400 && response.url().endsWith('/api/action')) {
      let op = '';
      try {
        op = response.request().postDataJSON().op;
      } catch {}
      console.log('Management action failed', op, response.status());
    }
  });
  const issue = [],
    tab = p.locator('.page-body .tabs').first();
  let total = 0;
  const views = [
    [1440, 998],
    [1151, 800],
    [900, 762],
    [768, 1024],
    [620, 812],
    [390, 844],
    [320, 650],
  ];
  console.log(browser.browserType().name(), browser.version());
  async function measure(name) {
    const faults = await p.evaluate(() => {
      const issues = [];
      if (document.documentElement.scrollWidth > innerWidth + 1)
        issues.push(['width', document.documentElement.scrollWidth - innerWidth]);
      for (const el of document.querySelectorAll(
        '.page-body, .pane, .table-area, .row, .split, .toolbar, .heading, .grid, .counter, .app-line, .modal, .topbar, .metric-box, .btn',
      )) {
        const r = el.getBoundingClientRect();
        if (!r.width || el.closest('.tabs,.scroll-table,.side,.xterm,.browser-path')) continue;
        if (r.left < -1 || r.right > innerWidth + 1)
          issues.push([el.className, Math.ceil(r.right - innerWidth)]);
        if (
          el.scrollWidth > el.clientWidth + 3 &&
          el.matches('button,.pane,.heading,.metric-box,.table-area,.modal,.row,.topbar,.toolbar')
        )
          issues.push([el.className, 'clips', el.scrollWidth - el.clientWidth]);
      }
      return issues.slice(0, 3);
    });
    total++;
    if (faults.length) issue.push({ name, width: p.viewportSize().width, faults });
  }
  const ready = async () => {
    await p.locator('[data-ready],[data-error]').waitFor({ state: 'attached' });
    if (await p.locator('[data-error]').count()) {
      const e = await p.locator('[data-error]').getAttribute('data-error');
      console.log('Failed to open', e, clean(await p.locator('[data-error]').innerText()).slice(0, 130));
      throw Error('Page load failed ' + e);
    }
  };
  await login();
  if (await btn('知道了').count()) await click('知道了');
  for (const name of names) {
    await route(name);
    await ready();
    assert.equal(await p.locator('.failure').count(), 0, name + ' action did not load');
    for (const [width, height] of views) {
      await p.setViewportSize({ width, height });
      await p.waitForTimeout(35);
      await measure(name);
      if (
        [390, 1440].includes(width) &&
        ['home', 'sites', 'apps', 'monitor', 'files', 'docker', 'vm', 'tasks'].includes(name)
      )
        await snap(name + '-' + width, [], name === 'home');
    }
    if (name === 'analytics') {
      await click('可用性监测', tab);
      await ready();
      for (const [width, height] of views) {
        await p.setViewportSize({ width, height });
        await p.waitForTimeout(35);
        await measure('availability');
      }
      await click('访问统计', tab);
      await ready();
      await p.locator('canvas:visible').waitFor();
    }
    if (name === 'monitor') {
      for (const label of ['磁盘 IO', 'IOPS', 'CPU 与内存', '负载与磁盘', '流量']) {
        await click(label, tab);
        await p.waitForTimeout(140);
        assert.equal(await p.locator('canvas:visible').count(), 1, label);
        await p.locator('canvas').focus();
        await p.keyboard.press('ArrowLeft');
        await p.locator('.hover-data:visible').waitFor();
        assert.ok(!(await p.locator('.hover-data').innerText()).includes('NaN'));
        await p.keyboard.press('Escape');
        await measure(name + ' ' + label);
      }
      for (const period of ['hour', 'day', 'week', 'live']) {
        await p.getByLabel('时间范围', { exact: true }).selectOption(period);
        await p.waitForTimeout(450);
        await measure(name + ' ' + period);
      }
      await p.getByLabel('图表起点', { exact: true }).focus();
      await p.keyboard.press('ArrowRight');
      assert.equal(await p.getByLabel('图表起点', { exact: true }).inputValue(), '1');
      await click('全部', p.locator('.time-brush'));
      assert.equal(await p.getByLabel('图表起点', { exact: true }).inputValue(), '0');
      console.log('PASS 5 modes, 4 time ranges, data cursor and time handles');
    }
    if (name === 'docker') {
      for (const label of ['容器', '编排', '镜像', '网络', '存储卷', '仓库', '编排模板', '配置', '概览']) {
        await click(label, tab);
        await ready();
        await measure(name + label);
        if (label === '容器') {
          await p.setViewportSize({ width: 390, height: 844 });
          await snap('containers-390', [], true);
          await p.setViewportSize({ width: 1440, height: 980 });
          await snap('containers-1440');
        }
      }
    }
    if (name === 'database') {
      for (const label of ['MySQL', 'PostgreSQL', 'Redis', 'MongoDB']) {
        await click(label, tab);
        await ready();
        await measure(name + label);
        if (label === 'Redis') {
          await p.setViewportSize({ width: 390, height: 844 });
          await snap('redis-390');
          await p.setViewportSize({ width: 1440, height: 1080 });
          await snap('redis-1440');
        }
      }
    }
    await p.setViewportSize({ width: 1440, height: 998 });
  }
  await route('home');
  await click('切换亮暗主题');
  await p.waitForTimeout(800);
  await ready();
  await snap('dark-1440');
  await click('切换亮暗主题');
  await p.waitForTimeout(900);
  await ready();
  await p.setViewportSize({ width: 390, height: 844 });
  await click('展开导航');
  await click('系统', p.locator('aside'));
  await snap('menu-390');
  await p.keyboard.press('Escape');
  await p.locator('.top-actions [aria-label="退出登录"]').click();
  await p.locator('#access').waitFor();
  if (issue.length) console.log(JSON.stringify(issue.slice(0, 25)));
  console.log('Layout checks', total, 'issues', issue.length);
  assert.equal(issue.length, 0);
}).catch((e) => {
  console.error('Lab layout could not run', e.name);
  process.exitCode = 1;
});
