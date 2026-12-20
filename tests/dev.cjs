const { chromium } = require('playwright'),
  fs = require('node:fs'),
  path = require('node:path');
async function preview(fn, engine = chromium, overrides = {}) {
  const { Manager } = await import('../lib/manage.mjs'),
    { makeServer } = await import('../transport.mjs'),
    { panel } = await import('../panel.mjs'),
    { freePort, credentials, issue, writeConfig, readConfig, token } = await import('../security.mjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mypanel-dev-'));
  let server, browser;
  try {
    const port = await freePort(),
      { password, auth } = await credentials();
    issue(root, '127.0.0.1');
    writeConfig(root, { port, host: '127.0.0.1', entry: token(24), auth });
    const config = readConfig(root),
      manager = new Manager(config, { dir: path.join(root, 'data') });
    const url = 'https://127.0.0.1:' + port + '/' + config.entry + '/';
    server = makeServer(config, panel(config, { manager, ...overrides }));
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    browser = await engine.launch({
      headless: true,
      executablePath: engine === chromium ? process.env.MYPANEL_BROWSER || undefined : undefined,
      timeout: 20000,
    });
    await fn({ browser, manager, url, password, user: auth.user, root });
  } finally {
    await browser?.close();
    server?.close();
    server?.closeAllConnections();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
async function login(p, url, user, pass) {
  await p.goto(url);
  await p.fill('#account', user);
  await p.fill('#password', pass);
  await p.click('#enter');
  await p.waitForSelector('.workspace');
}
async function snap({ browser, url, password, user }) {
  const page = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 960 },
    locale: 'zh-CN',
  });
  page.on('pageerror', (e) => console.error('Error', e.message.split(url).join('app').slice(0, 200)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('Console', msg.text().split(url).join('app').slice(0, 120));
  });
  page.setDefaultTimeout(8000);
  await login(page, url, user, password);
  await page.waitForSelector('[data-ready],[data-error]');
  await page.waitForTimeout(3500);
  console.log(
    await page.locator('.page-body').getAttribute('data-ready'),
    (await page.locator('.page-body').innerText())
      .replaceAll(require('node:os').hostname(), 'host')
      .slice(0, 140)
  );
  for (const [width, height] of [
    [1440, 960],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400);
    const mask = [page.locator('.sys-info dd').first()];
    if (process.env.MP_CAPTURE) {
      fs.mkdirSync(process.env.MP_CAPTURE, { recursive: true });
      await page.screenshot({
        path: path.join(process.env.MP_CAPTURE, 'home-' + width + '.png'),
        mask,
        maskColor: '#b0c1d4',
      });
    }
  }
}
module.exports = { preview, login };
if (require.main === module)
  preview(snap).catch((e) => {
    console.error(e.message.split('\n')[0]);
    process.exitCode = 1;
  });
