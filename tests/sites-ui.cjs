'use strict';
const assert = require('node:assert/strict');
const { join } = require('node:path');
const engines = require('playwright');

async function main() {
  const key = process.env.MP_ENGINE || 'chromium';
  const browser = await engines[key].launch({
    headless: true,
    executablePath: key === 'chromium' ? process.env.MYPANEL_BROWSER || undefined : undefined,
  });
  try {
    // Fulfill every request in-process with the actual UI modules and an empty document.
    const page = await browser.newPage();
    await page.route('**/*', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/')
        return route.fulfill({ contentType: 'text/html', body: '<main></main><div id="notices"></div>' });
      if (!/^\/(common|reference|icons|sites)\.js$/.test(path)) return route.abort();
      return route.fulfill({ path: join(__dirname, '..', 'ui', path), contentType: 'text/javascript' });
    });
    await page.goto('https://panel.test/');
    await page.evaluate(async () => {
      const { C } = await import('/common.js');
      const { siteList } = await import('/sites.js');
      C.session = {};
      C.params = { inspect: 'a'.repeat(24) };
      C.request = async () => ({ result: { rows: [], ready: true, certs: [], templates: [] } });
      document.querySelector('main').append(await siteList());
    });
    assert.match(await page.locator('#notices').innerText(), /网站已不在列表中/);
    assert.match(await page.locator('main').innerText(), /还没有网站/);
    assert.equal(await page.locator('dialog[open]').count(), 0);
    console.log('PASS', key, browser.version(), 'stale website search result shows notice and renders list');
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
