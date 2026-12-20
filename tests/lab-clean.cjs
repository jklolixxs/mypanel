// Tear down only the isolated deployment created by the preceding lab browser scenarios.
const { lab } = require('./lab-browser.cjs');
const assert = require('node:assert/strict');
lab(async ({ page, login, call, btn, guest }) => {
  assert.equal(guest('hostname').trim(), 'mypanel-lab');
  await login();
  if (await btn('知道了').count()) await btn('知道了').click();
  const apps = ['city-blog', 'demo-python', 'web-nginx'];
  const managed = ['panel-mysql', 'demo-redis', 'panel-postgres', 'panel-mongo'];
  const known = ['demo-redis', 'mp-bookshop-shop-1', ...apps, ...managed];
  const containers = () => call('docker.containers');
  for (const x of await containers())
    assert.ok(known.includes(x.name), 'Lab contains a container outside this fixture');
  for (const c of (await call('docker.compose.list')).filter((x) => x.name === 'bookshop' && x.managed)) {
    await call('docker.compose.delete', { id: c.id });
  }
  for (const name of apps) {
    const c = (await containers()).find((x) => x.name === name);
    if (!c) continue;
    assert.ok(c.app && ['app', 'runtime'].includes(c.role));
    if (c.state === 'running') await call('docker.activity', { id: c.id, action: 'stop' });
    await call('docker.activity', { id: c.id, action: 'remove' });
  }
  for (const x of (await call('docker.db.list')).rows) {
    assert.ok(managed.includes(x.name) && x.volume.startsWith('mp-db-'));
    if (x.state === 'running') await call('docker.activity', { id: x.container, action: 'stop' });
    await call('docker.db.remove', { id: x.id });
    await call('docker.volumeRemove', { name: x.volume });
  }
  const cmsVolume = (await call('docker.volumes')).find((x) => x.Name === 'mp-city-blog-data');
  if (cmsVolume) await call('docker.volumeRemove', { name: cmsVolume.Name });
  assert.equal((await containers()).length, 0);
  console.log('PASS disposable app, Compose, database and volume cleanup');
  await page.locator('.top-actions [aria-label="退出登录"]').click();
  await page.locator('#access').waitFor();
}).catch((e) => {
  console.error('Guest cleanup did not start: ' + e.name);
  process.exitCode = 1;
});
