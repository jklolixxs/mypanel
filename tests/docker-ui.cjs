'use strict';
// Playwright on an empty document. No server, Docker daemon, network or login is used.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const engines = require('playwright');
const read = (file) => readFileSync(join(__dirname, '..', 'ui', file), 'utf8');
const files = ['icons', 'reference', 'common', 'dashboard', 'statistics', 'sites', 'docker'];
const sources = Object.fromEntries(files.map((name) => [name, read(name + '.js')]));
const id = (n) => n.toString(16).padStart(2, '0').repeat(32);
const states = ['running', 'running', 'exited', 'created', 'dead', 'paused', 'restarting'];
const fixtures = Array.from({ length: 23 }, (_, i) => ({
  id: id(i + 1),
  name: 'web-' + String(i + 1).padStart(2, '0'),
  state: states[i] || (i < 20 ? 'running' : 'exited'),
  image: 'web:stable',
  networks: 'bridge',
  ports: '127.0.0.1:8080->80/tcp',
}));

async function suite(browser) {
  const p = await browser.newPage({ viewport: { width: 1280, height: 855 }, locale: 'zh-CN' });
  const errors = [];
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(e.message));
  await p.route('**/*', (route) => {
    errors.push('Unexpected request');
    return route.abort();
  });
  await p.setContent(
    '<!doctype html><html lang="zh-CN"><body><div class="workspace"><main class="main"><div class="page"><div class="page-body"></div></div></main></div><div id="notices"></div></body></html>',
  );
  await p.addStyleTag({ content: read('panel.css') + read('workspace.css') });
  await p.evaluate(
    async ({ sources, fixtures }) => {
      const modules = new Map();
      const load = (key) => {
        if (!modules.has(key)) {
          const src = sources[key].replace(/from '\.\/(\w+)\.js'/g, (_, dep) => "from '" + load(dep) + "'");
          modules.set(
            key,
            'data:text/javascript;charset=utf-8,' + encodeURIComponent(src).replaceAll("'", '%27'),
          );
        }
        return modules.get(key);
      };
      const { C } = await import(load('common'));
      const { render } = await import(load('docker'));
      const box = document.querySelector('.page-body');
      const mock = (window.mock = { fixtures, writes: [], inflight: 0, peak: 0 });
      C.session = {};
      C.params = { tab: 'containers' };
      C.request = async (_, { op, input }) => {
        if (mock.hold === op) {
          mock.hold = null;
          await new Promise((resolve) => {
            mock.release = resolve;
          });
          mock.release = null;
        }
        if (op === 'docker.containers') {
          if (mock.offline) throw Error('清单不可用');
          return { result: structuredClone(fixtures) };
        }
        if (op !== 'docker.activity') throw Error('Unexpected operation ' + op);
        mock.writes.push(input);
        mock.peak = Math.max(mock.peak, ++mock.inflight);
        try {
          await new Promise((resolve) => setTimeout(resolve, 30));
          if (input.id === mock.fail) throw Error('模拟操作失败');
          return { result: {} };
        } finally {
          mock.inflight--;
        }
      };
      C.go = (_, params) => {
        C.params = params;
        return C.reload();
      };
      C.reload = async () => {
        ++C.version;
        box.replaceChildren(await render('docker'));
        box.dataset.version = C.version;
      };
      await C.reload();
    },
    { sources, fixtures },
  );

  const modal = p.locator('dialog[open]');
  const button = (name, scope = p) => scope.getByRole('button', { name, exact: true });
  const box = (n) => p.getByRole('checkbox', { name: '选择容器 ' + fixtures[n - 1].name, exact: true });
  const all = p.getByRole('checkbox', { name: '全选本页', exact: true });
  const pick = async (...numbers) => {
    for (const n of numbers) await box(n).check();
  };
  const writes = () => p.evaluate(() => window.mock.writes);
  const refreshed = async (work) => {
    const prev = await p.locator('.page-body').getAttribute('data-version');
    await work();
    await p.waitForFunction((v) => document.querySelector('.page-body').dataset.version !== v, prev);
    assert.equal(await button('批量启动').isDisabled(), true);
  };
  const done = () => refreshed(() => button('完成并刷新', modal).click());
  const fits = async () => {
    const clipped = await p.evaluate(() => {
      const nodes = document.querySelectorAll('.toolbar,.table-area,.modal,.modal-body,.modal-foot,.actions');
      return [
        document.documentElement.scrollWidth > innerWidth + 1 && 'page',
        ...[...nodes].filter((n) => n.scrollWidth > n.clientWidth + 2).map((n) => n.className),
      ].filter(Boolean);
    });
    assert.deepEqual(clipped, []);
  };

  await fits();
  assert.ok(await button('批量重启').isDisabled());
  await box(1).focus();
  await p.keyboard.press('Space');
  assert.ok(await all.evaluate((el) => el.indeterminate));
  await button('清空选择').click();
  assert.ok(!(await box(1).isChecked()));
  await pick(1);
  await button('停止', p.locator('tbody tr').filter({ hasText: 'web-01' })).click();
  await button('取消', modal).click();
  await refreshed(() => button('刷新').click());
  await pick(1);
  await p.getByRole('searchbox').fill('web-02');
  assert.ok(await button('批量停止').isDisabled());
  await all.check();
  await button('批量停止').click();
  await button('确认停止', modal).waitFor();
  assert.equal(await modal.locator('tbody tr').count(), 1);
  await p.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  await p.getByRole('searchbox').fill('');
  await all.check();
  await button('下一页').click();
  assert.ok(await button('批量启动').isDisabled());
  await all.check();
  await button('批量启动').click();
  await button('确认启动', modal).waitFor();
  assert.equal(await modal.locator('tbody tr').count(), 3);
  await button('取消', modal).click();
  await button('上一页').click();
  assert.deepEqual(await writes(), []);
  await pick(1);
  await button('名称').click();
  assert.ok(await button('批量启动').isDisabled());
  await pick(2);
  await p.getByLabel('按状态筛选').selectOption('paused');
  await box(1).waitFor({ state: 'detached' });
  assert.ok(await button('批量启动').isDisabled());
  await pick(6);
  await button('批量启动').click();
  await modal.getByText('跳过', { exact: true }).waitFor();
  assert.equal(await button('确认启动', modal).count(), 0);
  await button('关闭', modal).click();
  await p.getByLabel('按状态筛选').selectOption('');
  await box(1).waitFor();
  assert.ok(await button('批量启动').isDisabled());
  console.log('PASS keyboard, filter, search, current-page selection, sorting and cancel');

  await pick(1, 2, 3, 6, 8, 9, 10, 11);
  await p.evaluate(() => {
    const m = window.mock;
    m.fail = m.fixtures[1].id;
    m.fixtures[8].id = 'f'.repeat(64);
    m.fixtures[9].name = 'renamed';
  });
  await button('批量停止').click();
  await button('确认停止', modal).waitFor();
  assert.deepEqual(await writes(), []);
  assert.match(await modal.innerText(), /原容器已不存在/);
  assert.match(await modal.innerText(), /容器已改名/);
  await p.evaluate(() => {
    window.mock.fixtures[7].state = 'exited';
  });
  await button('确认停止', modal).click();
  await button('完成并刷新', modal).waitFor();
  assert.match(await modal.innerText(), /成功 2 · 失败 1 · 跳过 5/);
  assert.match(await modal.innerText(), /模拟操作失败/);
  assert.match(await modal.innerText(), /状态已变化/);
  assert.equal(await modal.locator('progress').evaluate((el) => el.value), 8);
  assert.deepEqual(
    await writes(),
    [1, 2, 11].map((n) => ({ id: id(n), action: 'stop' })),
  );
  assert.equal(await p.evaluate(() => window.mock.peak), 1);
  await done();
  console.log(
    'PASS preflight, same-name replacement, rename, changed state, sequential failures and progress',
  );

  await p.setViewportSize({ width: 390, height: 844 });
  await fits();
  await pick(3, 4, 5, 6, 7);
  await button('批量启动').click();
  await button('确认启动', modal).waitFor();
  await fits();
  await button('确认启动', modal).click();
  await button('完成并刷新', modal).waitFor();
  assert.deepEqual(
    (await writes()).slice(3),
    [3, 4].map((n) => ({ id: id(n), action: 'start' })),
  );
  await done();
  await p.setViewportSize({ width: 320, height: 675 });
  await fits();
  await pick(1, 2, 11);
  await button('批量重启').click();
  await button('确认重启', modal).waitFor();
  await p.evaluate(() => {
    window.mock.hold = 'docker.activity';
  });
  await button('确认重启', modal).click();
  await p.waitForFunction(() => !!window.mock.release);
  await button('停止后续操作', modal).click();
  await fits();
  await p.evaluate(() => window.mock.release());
  await button('完成并刷新', modal).waitFor();
  assert.match(await modal.innerText(), /未执行 2/);
  assert.deepEqual((await writes()).slice(5), [{ id: id(1), action: 'restart' }]);
  await done();
  console.log('PASS narrow layouts, eligible starts, restart and stop after an in-flight request');

  await pick(1, 2);
  await button('批量重启').click();
  await button('确认重启', modal).waitFor();
  await p.evaluate(() => {
    window.mock.hold = 'docker.containers';
  });
  await button('确认重启', modal).click();
  await p.waitForFunction(() => !!window.mock.release);
  await button('停止后续操作', modal).click();
  await p.evaluate(() => window.mock.release());
  await done();
  await pick(1, 2);
  await button('批量停止').click();
  await button('确认停止', modal).waitFor();
  await p.evaluate(() => {
    window.mock.hold = 'docker.containers';
  });
  await button('确认停止', modal).click();
  await p.waitForFunction(() => !!window.mock.release);
  await p.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  await refreshed(() => p.evaluate(() => window.mock.release()));
  await pick(1);
  await p.evaluate(() => {
    window.mock.offline = true;
  });
  await button('批量重启').click();
  await modal.getByText(/无法核对容器/).waitFor();
  assert.equal(await button('确认重启', modal).count(), 0);
  assert.equal((await writes()).length, 6);
  assert.deepEqual(errors, []);
  console.log('PASS cancellation during recheck and unavailable inventory without extra writes');
}
async function main() {
  const key = process.env.MP_ENGINE || 'chromium';
  const browser = await engines[key].launch({
    headless: true,
    executablePath: key === 'chromium' ? process.env.MYPANEL_BROWSER || undefined : undefined,
  });
  try {
    console.log(key, browser.version());
    await suite(browser);
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
