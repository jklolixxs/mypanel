'use strict';
// Delayed replies on the disposable local TLS server. No SSH connection is made.
// Set MP_UI_CASE=UI-01 through UI-06 to run one case against the baseline or a patched tree.
const assert = require('node:assert/strict');
const engines = require('playwright');
const { preview, login } = require('./dev.cjs');

const single = process.env.MP_UI_CASE;
if (single && !/^UI-0[1-6]$/.test(single)) throw Error('Expected MP_UI_CASE=UI-01 through UI-06');
const selected = (id) => !single || single === id;

async function suite({ browser, manager, url, user, password }) {
  manager.settings.refresh = 0;
  const p = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1360, height: 920 } });
  p.setDefaultTimeout(13000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.name));
  await p.route('**/*', (route) => {
    if (route.request().url().startsWith(url)) return route.continue();
    errors.push('external');
    return route.abort();
  });
  const ready = (name) => p.locator('[data-ready="' + name + '"]').waitFor();
  const click = (name) => p.getByRole('button', { name, exact: true }).first().click();
  const refresh = p.locator('.top-actions [aria-label="刷新数据"]');
  const refreshDone = () => p.locator('.top-actions [aria-label="刷新数据"]:enabled').waitFor();
  const pass = (text) => console.log('PASS', browser.browserType().name(), text);

  // Hold one operation after the server accepted it, then wait for the browser to consume the reply.
  const handle = manager.handle.bind(manager);
  const holds = [];
  manager.handle = async (op, input, session) => {
    const i = holds.findIndex((h) => h.op === op && h.range === input.range);
    if (i >= 0) {
      const [h] = holds.splice(i, 1);
      h.started.resolve();
      await h.gate.promise;
    }
    return handle(op, input, session);
  };
  const delay = (op, range) => {
    const started = Promise.withResolvers(),
      gate = Promise.withResolvers();
    holds.push({ op, range, started, gate });
    return {
      get started() {
        setTimeout(() => started.reject(Error('No request for ' + op)), 13000).unref();
        return started.promise;
      },
      async release(status = 200) {
        const received = p.waitForResponse((res) => {
          if (res.url() !== url + 'api/action') return false;
          const body = res.request().postDataJSON();
          return body.op === op && body.input.range === range;
        });
        gate.resolve();
        const res = await received;
        assert.equal(res.status(), status);
        await res.finished();
        await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      },
    };
  };

  await login(p, url, user, password);
  await ready('home');

  if (selected('UI-06')) {
    manager.settings.refresh = 3;
    await p.reload();
    await ready('home');
    const automatic = delay('home.metrics');
    await automatic.started;
    manager.store.set('memo', { content: 'updated on the server' });
    await refresh.click();
    await automatic.release();
    await refreshDone();
    assert.equal(await p.locator('.memo').innerText(), 'updated on the server');
    const leaving = delay('home.metrics');
    await leaving.started;
    await refresh.click();
    await click('终端');
    await ready('terminal');
    const requests = [];
    const observe = (req) => {
      if (req.url() === url + 'api/action') requests.push(req.postDataJSON().op);
    };
    p.on('request', observe);
    await leaving.release();
    p.off('request', observe);
    assert.ok(!requests.includes('home.metrics'), 'queued refresh ran after navigation');
    manager.settings.refresh = 0;
    await p.reload();
    await ready('terminal');
    await click('概览');
    await ready('home');
    pass('manual refresh during automatic sampling fetches newer data unless the page changed');
  }

  if (selected('UI-05')) {
    const sample = manager.monitor.sample;
    const reading = await manager.monitor.sample();
    let cpu = 13;
    manager.monitor.sample = async () => ({ ...reading, at: Date.now(), cpu });
    await click('概览');
    await ready('home');
    const gauge = p.locator('.gauge').filter({ hasText: 'CPU' });
    assert.match(await gauge.innerText(), /13\s*%/);
    cpu = 73;
    const metrics = delay('home.metrics');
    await refresh.click();
    await metrics.started;
    await gauge.focus();
    await metrics.release();
    await refreshDone();
    assert.ok(await gauge.evaluate((el) => el === document.activeElement), 'gauge lost keyboard focus');
    assert.match(await gauge.innerText(), /73\s*%/);
    await p.keyboard.press('Enter');
    assert.match(await p.locator('dialog[open] .pairs').first().innerText(), /73%/);
    await p.keyboard.press('Escape');
    await p.locator('dialog[open]').waitFor({ state: 'hidden' });
    manager.monitor.sample = sample;
    pass('a focused CPU gauge and its details follow the latest reading');
  }

  if (selected('UI-04')) {
    const draft = p.locator('dialog textarea[name="content"]');
    const memo = p.locator('.memo');
    const save = delay('memo.save');
    await click('编辑备忘录');
    await draft.fill('maintenance');
    await click('保存');
    await save.started;
    // A real pointer and keyboard can reach an editable field while the save button is busy.
    const rect = await draft.boundingBox();
    await p.mouse.click(rect.x + 12, rect.y + 12);
    await p.keyboard.type('late');
    const displayed = await draft.inputValue();
    await save.release();
    await memo.filter({ hasText: 'maintenance' }).waitFor();
    assert.equal(await memo.innerText(), displayed, 'visible edits disappeared after saving');
    assert.equal(displayed, 'maintenance');

    await click('编辑备忘录');
    await draft.fill('maintenance retry');
    await p.route(url + 'api/action', (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
    await click('保存');
    await p.locator('dialog .form-error .tip').waitFor();
    assert.equal(await draft.inputValue(), 'maintenance retry');
    await draft.fill('recovered');
    await click('保存');
    await memo.filter({ hasText: 'recovered' }).waitFor();
    await click('编辑备忘录');
    await click('取消');
    await draft.waitFor({ state: 'hidden' });
    assert.equal(await memo.innerText(), 'recovered');
    pass('pending saves lock draft edits and failed saves allow correction, retry and cancellation');

    await click('面板设置');
    await ready('settings');
    await click('编辑设置');
    const saveSettings = delay('settings.save');
    const alias = p.locator('dialog input[name="alias"]');
    const hidden = p.locator('dialog input[name="hideAddress"]');
    await hidden.check();
    await p.locator('dialog select[name="accent"]').selectOption('teal');
    await alias.fill('Monitor');
    await alias.press('Enter');
    await saveSettings.started;
    await p.keyboard.type('late');
    const label = await p.locator('dialog .check-line label').boundingBox();
    await p.mouse.click(label.x + 8, label.y + 8);
    assert.ok(await hidden.isChecked());
    assert.equal(await alias.inputValue(), 'Monitor');
    await p.keyboard.press('Escape');
    await alias.waitFor({ state: 'hidden' });
    await saveSettings.release();
    await p.locator('html[data-accent="teal"] [data-ready="settings"]').waitFor();
    await click('编辑设置');
    assert.equal(await alias.inputValue(), 'Monitor');
    assert.equal(await p.locator('dialog select[name="accent"]').inputValue(), 'teal');
    assert.ok(await hidden.isChecked());
    await click('关闭窗口');
    await alias.waitFor({ state: 'hidden' });
    await click('概览');
    await ready('home');
    pass('Enter submits the complete settings form and Escape still closes it');
  }

  if (selected('UI-03')) {
    const originalSeries = manager.monitor.series;
    manager.monitor.series = async (range) => [
      { at: Date.now() - 60000, cpu: 7, mem: 15 },
      { at: Date.now(), cpu: range === 'hour' ? 77 : 11, mem: 15 },
    ];
    await click('详细监控');
    await ready('monitor');
    await click('CPU 与内存');
    const period = p.getByLabel('时间范围', { exact: true });
    const hour = delay('monitor.series', 'hour');
    const live = delay('monitor.series', 'live');
    await period.selectOption('hour');
    await hour.started;
    await refresh.click();
    await live.started;
    await hour.release();
    await p.locator('[aria-label="时间范围"]:enabled').waitFor();
    await live.release();
    await refreshDone();
    assert.equal(await period.inputValue(), 'hour');
    const chart = p.locator('.monitor-pane canvas');
    await chart.press('End');
    assert.match(await p.locator('.hover-data').innerText(), /77%/);
    pass('a delayed live refresh cannot overwrite the selected hour of history');
    manager.monitor.series = originalSeries;
    await click('概览');
    await ready('home');
  }

  if (selected('UI-01')) {
    const hosts = delay('hosts.list');
    await click('终端');
    await hosts.started;
    await click('概览');
    await ready('home');
    await click('磁盘 IO');
    await hosts.release();
    await refresh.click();
    await refreshDone();
    await ready('home');
    assert.equal(await p.locator('.monitor-pane .tabs .selected').innerText(), '磁盘 IO');
    pass('late terminal inventory leaves the overview refresh and chart selection intact');
  }

  if (selected('UI-02')) {
    const sessionRead = delay('home.metrics');
    await refresh.click();
    await sessionRead.started;
    await p.locator('.top-actions [aria-label="退出登录"]').click();
    await p.locator('#access').waitFor();
    await p.fill('#account', user);
    await p.fill('#password', password);
    await p.click('#enter');
    await ready('home');
    await sessionRead.release(401);
    assert.ok(await p.locator('.overview').isVisible(), 'old request logged out the new session');
    await refresh.click();
    await refreshDone();
    assert.equal(await p.locator('.sample-error .tip').count(), 0);
    pass('expired request from a previous login leaves the new session usable');

    await p.route(url + 'api/action', (route) => route.fulfill({ status: 401, json: {} }), { times: 1 });
    await refresh.click();
    await p.locator('#access').waitFor();
    assert.match(await p.innerText('#auth-note'), /会话已到期/);
    pass('a 401 for the current session still returns to login');
  }

  assert.deepEqual(errors, []);
  await p.close();
}

(async () => {
  const engine = process.env.MP_ENGINE || 'chromium';
  for (const key of engine === 'all' ? ['chromium', 'firefox', 'webkit'] : [engine])
    await preview(suite, engines[key]);
})().catch((e) => {
  console.error(e.name, e.stack?.match(/ui-reliability.cjs:\d+/g));
  if (e.name === 'AssertionError') console.error(e.message);
  process.exitCode = 1;
});
