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
