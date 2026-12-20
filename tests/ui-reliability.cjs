'use strict';
// Delayed replies on the disposable local TLS server. No SSH connection is made.
const assert = require('node:assert/strict');
const engines = require('playwright');
const { preview, login } = require('./dev.cjs');

async function suite({ browser, manager, url, user, password }) {
  manager.settings.refresh = 0;
  const p = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1360, height: 920 } });
  p.setDefaultTimeout(8000);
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
    setTimeout(() => started.reject(Error('No request for ' + op)), 8000).unref();
    holds.push({ op, range, started, gate });
    return {
      started: started.promise,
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

  await p.route(url + 'api/action', (route) => route.fulfill({ status: 401, json: {} }), { times: 1 });
  await refresh.click();
  await p.locator('#access').waitFor();
  assert.match(await p.innerText('#auth-note'), /会话已到期/);
  pass('a 401 for the current session still returns to login');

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
