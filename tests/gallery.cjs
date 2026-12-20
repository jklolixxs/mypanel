// Sanitized product preview on the isolated guest, using real resources.
const { lab } = require('./lab-browser.cjs');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const fs = require('node:fs');
lab(async ({ page, login, route, btn, auth, guest, call }) => {
  const root = join(process.env.MP_LAB, 'gallery');
  fs.mkdirSync(root, { recursive: true });
  const shot = async (name, { find = false, clip }={}) => {
    await page.waitForTimeout(700);
    const copy = await page.locator('body').innerText();
    if (copy.includes(auth.entry) || copy.includes(auth.password) || copy.includes(auth.user))
      throw Error('Preview contains personal fields');
    assert.equal(await page.locator('.failure,[data-error],dialog[open]:not(.finder)').count(),0);
    if(name==='14-login'){
      await page.locator('#enter:enabled').waitFor();
      assert.equal(await page.locator('#access #account:visible,#access #password:visible').count(),2);
      assert.ok(!await page.inputValue('#account') && !await page.inputValue('#password'));
    }else assert.equal(await page.locator('input[type=password]:visible').count(),0);
    assert.equal(await page.locator('dialog.finder[open]').count(),find?1:0);
    assert.doesNotMatch(copy,/BEGIN [^\n]*PRIVATE KEY|otpauth:\/\//);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: join(root, name + '.png'), fullPage: !clip && !find, clip, animations: 'disabled' });
  };
  await page.setViewportSize({ width: 1440, height: 990 });
  await login();
  if (await btn('知道了').count()) await btn('知道了').click();
  // Default hideAddress is on. Only the throwaway guest hostname is visible here.
  const home = await call('home.summary');
  assert.ok(home.settings.hideAddress);
  assert.ok((await call('home.metrics')).name === 'mypanel-lab');
  assert.ok(home.apps.length >= 5);
  await route('sites');
  await shot('02-sites');
  await route('certs');
  await shot('15-certificates');
  await route('database');
  await page.locator('tbody tr').filter({ hasText: 'cityblog' }).first().waitFor();
  await shot('03-database');
  await route('docker');
  await shot('04-docker');
  await btn('容器', page.locator('.tabs')).click();
  await page.locator('tbody tr').filter({ hasText: 'city-blog' }).first().waitFor();
  await shot('05-containers');
  await btn('编排',page.locator('.tabs')).click();
  await page.locator('.page-body[data-ready=docker]').waitFor();
  await page.locator('.page-body').getByText('bookshop',{exact:true}).first().waitFor();
  await shot('17-compose');
  await route('apps');
  await shot('06-apps');
  await route('files');
  await shot('07-files');
  await route('monitor');
  await btn('CPU 与内存', page.locator('.tabs')).click();
  await shot('08-monitor');
  await route('analytics');
  await shot('09-traffic');
  const tests=[];
  try {
    const sites=(await call('sites.list')).rows.filter(s=>s.active&&['landing','webproxy','proxy'].includes(s.name));
    assert.ok(sites.length);
    for(const s of sites) {
      const t=await call('tasks.save',{name:'首页可用性 · '+s.name,kind:'check',cycle:'interval',every:15,target:s.id,group:'网站巡检',singleCheck:true});
      tests.push(t.id);
      await call('tasks.run',{id:t.id});
    }
    await btn('可用性监测').click();
    await page.locator('.check-strip').first().waitFor();
    await shot('16-availability');
    await route('tasks');
    await shot('10-tasks');
  } finally {
    for(const id of tests)await call('tasks.delete',{id});
  }
  await route('disks');
  await shot('20-disks');
  await route('terminal');
  await btn('新建连接').click();
  const form=page.locator('dialog[open]');
  const field=key=>form.locator('[name="'+key+'"]');
  await field('host').fill('127.0.0.1');
  await field('username').fill('example');
  await field('pin').fill(guest("ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | cut -d' ' -f2").trim());
  await field('auth').selectOption('key');
  await field('privateKey').fill(guest('cat /root/.ssh/mypanel_test'));
  await btn('连接',form).click();
  await form.waitFor({state:'hidden'});
  await page.locator('.xterm-rows').waitFor();
  await page.waitForTimeout(1250);
  await page.locator('.xterm-helper-textarea').focus();
  for(const line of ['clear','uname -srm','uptime','df -h /','free -h','systemctl is-active mypanel.service mypanel-web.service']){
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1150);
  }
  await page.waitForFunction(()=> document.querySelector('.xterm-rows')?.innerText.split('active').length>3);
  const loc=await page.locator('.terminal-shell').boundingBox();
  const pub=await page.locator('.page-body .pairs').first().boundingBox();
  const height=Math.floor(loc.y+loc.height+25);
  assert.ok(!pub||height<pub.y);
  await shot('18-terminal',{clip:{x:0,y:0,width:1440,height}});
  await btn('断开').click();
  await page.locator('.terminal-slot').getByText('终端已断开',{exact:true}).waitFor();
  await page.setViewportSize({ width: 1440, height: 1152 });
  await route('home');
  await page.waitForTimeout(1800);
  await shot('01-home');
  await btn('快速查找').click();
  await page.getByRole('combobox',{name:'查找功能或资源'}).fill('Docker');
  await page.getByText(/共 [0-9]+ 项/).first().waitFor();
  await shot('19-search',{find:true});
  await page.keyboard.press('Escape');
  await page.locator('dialog.finder').waitFor({state:'hidden'});
  await btn('切换亮暗主题').click();
  await page.locator('html[data-theme="dark"] .overview').waitFor();
  await page.waitForTimeout(3400);
  await shot('11-dark');
  await btn('切换亮暗主题').click();
  await page.locator('html[data-theme="light"] .overview').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(3400);
  await shot('12-mobile');
  await route('sites');
  await shot('13-mobile-sites');
  await page.locator('.top-actions [aria-label="退出登录"]').click();
  await page.locator('#access').waitFor();
  await page.setViewportSize({ width: 1400, height: 830 });
  await page.reload();
  await page.waitForTimeout(650);
  await shot('14-login');
  console.log('PASS 20 browser previews with real QEMU test resources');
}).catch((e) => {
  console.error('Lab could not run: ' + e.name);
  process.exitCode = 1;
});
