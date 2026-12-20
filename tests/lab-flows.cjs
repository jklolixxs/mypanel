/* Exercise actual management operations through the browser in an isolated Debian guest. */
const { lab } = require('./lab-browser.cjs');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const tag = process.argv[2] || 'all';
lab(async ({ page: p, auth, guest, route, snap, login, btn, errors, call, clean }) => {
  const click = (name, scope) => btn(name, scope).click();
  const modal = () => p.locator('dialog[open]').last();
  const get = (name) => modal().locator('[name="' + name + '"]');
  async function form(values, submit, timeout = 60000) {
    const m = modal();
    await m.waitFor();
    for (const [k, text] of Object.entries(values)) {
      const el = get(k);
      if ((await el.getAttribute('type')) === 'file') await el.setInputFiles(text);
      else if ((await el.evaluate((t) => t.tagName)) === 'SELECT') await el.selectOption(String(text));
      else if (typeof text === 'boolean') await el.setChecked(text);
      else await el.fill(String(text));
    }
    const handle = await m.elementHandle();
    await click(submit, m);
    const end = Date.now() + timeout;
    for (;;) {
      const dialogs = p.locator('dialog[open]');
      if (!(await handle.evaluate((d) => d.open && d.isConnected))) break;
      const err = await modal()
        .locator('.form-error')
        .first()
        .textContent({ timeout: 1000 })
        .catch(() => '');
      if (err) throw Error('Form ' + submit + ': ' + err.slice(0, 180));
      if (Date.now() > end) throw Error('Form timeout ' + submit);
      await wait(150);
    }
    await p.locator('.page-body[data-ready],.page-body[data-error]').waitFor({ state: 'attached' });
  }
  const row = (name) => p.locator('tbody tr').filter({ hasText: name }).first();
  const done = (s) => console.log('PASS ' + s);
  async function check(name) {
    await row(name).waitFor();
    assert.ok(await row(name).isVisible());
  }
  const active = (t) => tag === 'all' || tag === t;
  try {
    await login();
    if (await btn('知道了').count()) await click('知道了');
    if (active('site')) {
      await route('sites');
      const rows = (await call('sites.list')).rows;
      if (!rows.some((x) => x.name === 'landing')) {
        await click('创建网站');
        await form({ name: 'landing', domains: 'landing.test', port: 18180 }, '发布网站');
      }
      await check('landing');
      await click('文件', row('landing'));
      await check('index.html');
      await click('编辑', row('index.html'));
      await form(
        {
          data: '<html lang="zh-CN"><meta charset="utf-8"><title>mypanel</title><h1>服务器运行正常</h1></html>',
        },
        '保存',
      );
      if (rows.find((x) => x.name === 'landing')?.tls === 'manual') {
        const item = rows.find((x) => x.name === 'landing');
        await call('sites.save', { ...item, domains: item.domains.join(','), tls: 'off', port: 18180 });
      }
      assert.ok(
        guest("curl -fsS -H 'Host: landing.test' http://127.0.0.1:18180/").includes('服务器运行正常'),
      );
      done('browser create website, edit file, verify HTTP');
      await snap('files');
      await route('certs');
      if (!(await call('certs.list')).rows.some((x) => x.name === 'landing')) {
        await click('自签证书');
        await form({ name: 'landing', domain: 'landing.test' }, '生成');
      }
      const cert = (await call('certs.list')).rows.find((x) => x.name === 'landing');
      await route('sites');
      await click('配置', row('landing'));
      await form({ tls: 'manual', cert: cert.id, port: 18443 }, '保存并应用');
      assert.ok(
        (
          await call('sites.check', {
            id: (await call('sites.list')).rows.find((x) => x.name === 'landing').id,
          })
        ).includes('200'),
      );
      done('browser bind independently issued TLS certificate, check active gateway');
      await snap('sites');
      await route('certs');
      await snap('certs');
      await route('settings');
      await click('快照');
      await click('创建快照');
      await form({ id: (await call('sites.list')).rows.find((x) => x.name === 'landing').id }, '保存');
      await check('landing');
      await click('恢复到新目录', row('landing'));
      const dest = 'restored-' + randomBytes(3).toString('hex');
      await form({ name: dest }, '保存');
      await check('index.html');
      assert.ok(
        (await call('files.read', { path: 'uploads/' + dest + '/index.html' })).data.includes(
          '服务器运行正常',
        ),
      );
      done('browser create snapshot and restore into new folder');
    }
    if (active('files')) {
      const id = 'check-' + randomBytes(4).toString('hex');
      await route('files');
      await click('打开', row('uploads'));
      await click('上传');
      const buffer = randomBytes(5 * 1024 * 1024 + 57);
      await form(
        {
          file: [
            { name: id + '.bin', mimeType: 'application/octet-stream', buffer },
            { name: id + '.txt', mimeType: 'text/plain', buffer: Buffer.from('文件管理测试') },
          ],
        },
        '上传',
        100000,
      );
      await check(id + '.bin');
      await check(id + '.txt');
      const saved = p.waitForEvent('download');
      await click('下载', row(id + '.bin'));
      const down = await saved;
      assert.ok(buffer.equals(require('node:fs').readFileSync(await down.path())));
      await down.delete();
      done('browser multiple file upload, download, exact byte comparison above 5 MiB');
      await click('工作目录');
      await click('打开', row('sites'));
      await click('打包', row('landing'));
      await form({ name: id }, '打包');
      await check(id + '.zip');
      await click('解压', row(id + '.zip'));
      await form({ name: id }, '解压到新目录');
      await check('index.html');
      const site = (await call('sites.list')).rows.find((x) => x.name === 'landing');
      const live = async () => call('files.read', { path: 'sites/landing/index.html' }).then((x) => x.data);
      const prior = await live();
      await click('编辑', row('index.html'));
      await form({ data: '<h1>发布验证</h1>' }, '保存');
      const publish = async () => {
        await click('发布到网站');
        await get('site').selectOption(site.id);
        await get('approve').check();
        await click('确认发布', modal());
        await modal().getByText('查看上一版').waitFor();
        const orig = await modal().locator('code').innerText();
        await click('查看上一版', modal());
        await check('index.html');
        return orig;
      };
      const savedPath = await publish();
      assert.equal(await live(), '<h1>发布验证</h1>');
      assert.equal((await call('files.read', { path: savedPath + '/index.html' })).data, prior);
      const second = await publish();
      assert.equal(await live(), prior);
      done('browser ZIP, extract, publish, restore previous content');
      for (const file of [
        savedPath,
        second,
        ...[id, id + '.bin', id + '.txt', id + '.zip'].map((v) => 'uploads/' + v),
      ]) {
        await call('files.delete', { path: file });
      }
      const trash = await call('files.trash');
      for (const entry of trash.filter(
        (x) => x.path === second || x.path === savedPath || x.path.startsWith('uploads/' + id),
      ))
        await call('files.purge', { id: entry.id });
    }
    if (active('sync')) {
      const tag = 'verify-' + randomBytes(4).toString('hex');
      const pin = guest("ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | cut -d' ' -f2").trim();
      const privateKey = guest('cat /root/.ssh/mypanel_test');
      const node = await call('hosts.save', {
        name: tag,
        username: 'example',
        host: '127.0.0.1',
        port: 22,
        pin,
      });
      const site = (await call('sites.list')).rows.find((x) => x.name === 'landing');
      await route('sync');
      await click('推送网站');
      await form(
        { hostId: node.id, site: site.id, remote: tag, auth: 'key', privateKey },
        '推送到新目录',
        80000,
      );
      await check(tag);
      await click('拉取目录');
      await form({ hostId: node.id, name: tag, remote: tag, auth: 'key', privateKey }, '拉取到新目录', 80000);
      await check(tag);
      const first = (await call('files.read', { path: 'sites/landing/index.html' })).hash;
      assert.equal((await call('files.read', { path: 'uploads/' + tag + '/index.html' })).hash, first);
      assert.equal((await call('sync.list')).filter((x) => x.node === tag && x.ok).length, 2);
      await call('hosts.delete', { id: node.id });
      done('browser SFTP site export/import via pinned test account and verified content');
    }
    if (active('docker')) {
      await route('apps');
      if (!(await call('docker.containers')).some((x) => x.name === 'web-nginx')) {
        const item = p.locator('.app-grid section').filter({ hasText: 'Nginx' }).first();
        await click('安装', item);
        await form({ name: 'web-nginx', port: 18385 }, '安装并启动', 140000);
      }
      await route('docker');
      await click('容器', p.locator('.page-body .tabs'));
      await check('web-nginx');
      await snap('containers');
      const isUp = () =>
        call('docker.containers').then((rows) =>
          rows.some((x) => x.name === 'web-nginx' && x.state === 'running'),
        );
      if (await isUp()) {
        await click('停止', row('web-nginx'));
        await form({}, '停止');
        assert.equal(await isUp(), false);
      }
      await click('启动', row('web-nginx'));
      await form({}, '启动');
      assert.equal(await isUp(), true);
      assert.ok(guest('curl -fsS http://127.0.0.1:18385/').includes('Welcome to nginx'));
      done('app store install, stop/start container and fetch real HTTP');
      await route('sites');
      if (!(await call('sites.list')).rows.some((x) => x.name === 'webproxy')) {
        await click('创建网站');
        await form(
          {
            type: 'proxy',
            name: 'webproxy',
            domains: 'proxy.test',
            port: 18181,
            targets: 'http://127.0.0.1:18385',
          },
          '发布网站',
        );
      }
      assert.ok(
        guest("curl -fsS -H 'Host: proxy.test' http://127.0.0.1:18181/").includes('Welcome to nginx'),
      );
      done('proxy fronting the app store container');
      await snap('sites');
      await route('docker');
      if (!(await call('docker.compose.list')).some((x) => x.name === 'bookshop')) {
        await click('编排');
        await click('创建编排');
        await form(
          {
            name: 'bookshop',
            content: 'services:\n  shop:\n    image: nginx:alpine\n    ports: ["18388:80"]\n',
          },
          '保存',
          90000,
        );
        await check('bookshop');
      }
      assert.ok(guest('curl -fsS http://127.0.0.1:18388/').includes('Welcome to nginx'));
      done('Compose browser deployment');
    }
    if (active('runtime')) {
      const { makeZip } = await import('../lib/resources.mjs');
      await route('runtime');
      const name = 'demo-python';
      if (!(await call('docker.containers')).some((x) => x.name === name)) {
        await click('安装', p.locator('.app-grid section').filter({ hasText: 'Python' }).first());
        await form({ name, port: 18585 }, '安装并启动', 175000);
      }
      await check(name);
      const app = (await call('docker.containers')).find((x) => x.name === name);
      const service = await call('docker.runtime', { action: 'read', id: app.id });
      const sites = await call('sites.list');
      if (!sites.rows.some((x) => x.name === name)) {
        await click('绑定网站', row(name));
        assert.equal(await get('type').inputValue(), 'proxy');
        assert.equal(await get('targets').inputValue(), 'http://127.0.0.1:18585');
        await form({ domains: 'python.test', port: 18586 }, '发布网站');
        await check(name);
        done('browser creates website with the actual runtime host port prefilled');
        await route('runtime');
      }
      const url =
        "curl --retry 4 --retry-delay 1 --retry-connrefused -fsS -H 'Host: python.test' http://127.0.0.1:18586/";
      const original = guest(url);
      const title = 'deployment ' + randomBytes(6).toString('hex');
      const data = await makeZip([
        { name: service.filename, data: Buffer.from(service.content) },
        { name: 'index.html', data: Buffer.from(title) },
        { name: 'assets/data.bin', data: randomBytes(1200000) },
      ]);
      await click('项目部署', row(name));
      await click('发布 ZIP', modal());
      await form(
        { file: { name: 'app.zip', mimeType: 'application/zip', buffer: data } },
        '确认发布',
        130000,
      );
      assert.equal(guest(url), title);
      done('browser runtime deployment ZIP through proxy');
      await click('项目部署', row(name));
      await click('回退上一版', modal());
      await form({}, '确认回退', 90000);
      assert.equal(guest(url), original);
      await click('更多', row(name));
      await click('资源与重启策略', modal());
      await form({ memory: 192, cpus: 1.5 }, '应用配置');
      const cfg = await call('docker.activity', { id: app.id, action: 'detail' });
      assert.equal(cfg.cpu, 1500000000);
      assert.equal(cfg.memory, 192 * 1048576);
      await click('更多', row(name));
      await click('资源统计', modal());
      await modal()
        .getByText(/最后更新/)
        .waitFor();
      await click('关闭', modal());
      await click('日志', modal());
      await click('自动刷新', modal());
      await wait(4600);
      assert.ok((await modal().locator('pre').innerText()).includes('GET'));
      await click('暂停刷新', modal());
      await click('关闭', modal());
      await click('关闭', modal());
      done('browser runtime rollback, container CPU and memory quota, live stats and logs');
      await snap('runtime');
    }
    if (active('backup')) {
      await route('database');
      await check('store');
      const current = (await call('docker.db.list')).rows.find((x) => x.name === 'panel-mysql');
      const data = Buffer.concat([
        Buffer.from('-- export '),
        Buffer.from('z'.repeat(5 * 1024 * 1024)),
        Buffer.from('\n'),
      ]);
      await click('导入备份', row('store'));
      await form({ file: { name: 'store.sql', mimeType: 'application/sql', buffer: data } }, '导入', 100000);
      const lookup = async () =>
        call('docker.db.backups', { engine: 'mysql' }).then((rows) =>
          rows.find((b) => b.instance === current.id && b.size === data.length),
        );
      const entry = await lookup();
      assert.ok(entry);
      const item = modal().locator('tbody tr').first();
      const downloading = p.waitForEvent('download', { timeout: 90000 });
      await click('下载', item);
      const file = await downloading;
      assert.ok(data.equals(require('node:fs').readFileSync(await file.path())));
      await file.delete();
      await click('删除', item);
      await form({}, '确认移除');
      assert.ok(!(await call('docker.db.backups', { engine: 'mysql' })).some((x) => x.id === entry.id));
      done('browser database 5 MiB SQL import, digest verified download, exact bytes and remove');
      await click('关闭', modal());
    }
    if (active('redis')) {
      await route('database');
      await click('Redis');
      if (!(await call('docker.db.list')).rows.some((x) => x.name === 'demo-redis')) {
        await click('安装实例');
        await form(
          { name: 'demo-redis', port: 16379, password: randomBytes(18).toString('hex') },
          '安装实例',
          130000,
        );
        await wait(10000);
        await route('database');
        await click('Redis');
      }
      await check('DB 0');
      await click('管理键值', row('DB 0'));
      await click('设置键值');
      await form({ key: 'mypanel-check', value: 'passed' }, '保存');
      await check('mypanel-check');
      await click('关闭', modal());
      await click('备份', row('DB 0'));
      await form({}, '立即备份');
      assert.ok((await call('docker.db.backups', { engine: 'redis' })).length);
      done('Redis browser provisioning, key write and backup');
      await snap('redis');
    }
    if (active('cms')) {
      const title = '城市日记',
        site = 'blog.test',
        port = 18551,
        front = 18552;
      const url = 'http://' + site + ':' + front,
        name = 'city-blog';
      const mysql = (await call('docker.db.list')).rows.find((x) => x.name === 'panel-mysql');
      assert.ok(mysql);
      await route('apps');
      const already = (await call('docker.containers')).some((x) => x.name === name);
      if (!already) {
        await click('安装', p.locator('.app-grid section').filter({ hasText: 'WordPress' }).first());
        await form(
          {
            name,
            port,
            mysql: mysql.id,
            database: 'cityblog',
            url,
            title,
            admin: 'cityeditor',
            email: 'manager@example.invalid',
            adminPassword: randomBytes(24).toString('hex'),
          },
          '安装并初始化',
          280000,
        );
      } else await p.getByRole('button', { name: /^已安装 / }).click();
      await check(name);
      await snap('apps-installed');
      if (!(await call('sites.list')).rows.some((x) => x.name === name)) {
        await click('绑定网站', row(name));
        assert.equal(await get('domains').inputValue(), site);
        assert.equal(await get('port').inputValue(), String(front));
        assert.equal(await get('targets').inputValue(), 'http://127.0.0.1:' + port);
        await form({}, '发布网站');
        await check(name);
      }
      assert.equal(
        guest(
          "curl --max-time 35 -fsS -H 'Host: blog.test:18552' http://127.0.0.1:18552/ | grep -c '城市日记'",
        ).trim() !== '0',
        true,
      );
      assert.equal(
        guest(
          "curl --max-time 35 -fsS -H 'Host: blog.test:18552' http://127.0.0.1:18552/wp-login.php | grep -c loginform",
        ).trim() !== '0',
        true,
      );
      await route('database');
      await check('cityblog');
      await click('浏览', row('cityblog'));
      await modal().getByText('wp_posts').first().waitFor();
      await click('关闭', modal());
      await click('备份', row('cityblog'));
      await form({}, '立即备份', 120000);
      const b = (await call('docker.db.backups', { engine: 'mysql' })).find((x) => x.name === 'cityblog');
      assert.ok(b.size > 1000);
      done(
        'browser WordPress and MySQL install, URL binding, proxy, home and login page, table list and backup',
      );
    }
    if (active('snap')) {
      await route('settings');
      await click('快照');
      await check('landing');
      const saved = p.waitForEvent('download');
      await click('下载', row('landing'));
      const down = await saved;
      const buf = require('node:fs').readFileSync(await down.path());
      const sha = require('node:crypto').createHash('sha256').update(buf).digest('hex');
      await down.delete();
      const name = 'portable-' + randomBytes(3).toString('hex');
      await click('导入快照');
      await form(
        { name, sha, file: { name: 'copy.json.gz', mimeType: 'application/gzip', buffer: buf } },
        '导入快照',
      );
      await check(name);
      await click('恢复到新目录', row(name));
      await form({ name }, '保存');
      await check('index.html');
      const src = await call('files.read', { path: 'sites/landing/index.html' });
      assert.equal(src.hash, (await call('files.read', { path: 'uploads/' + name + '/index.html' })).hash);
      done('browser download, digest match, import portable snapshot, restore and compare');
    }
    if (active('newops')) {
      await route('disks');
      const root = p
        .locator('tbody tr')
        .filter({ has: p.getByText('/', { exact: true }) })
        .first();
      await root.waitFor();
      await click((await btn('调整提醒', root).count()) ? '调整提醒' : '设置提醒', root);
      await form({ threshold: 1, inode: 1 }, '保存');
      const alarms = (await call('monitor.alerts')).alerts;
      assert.ok(alarms.some((x) => x.link === 'disks'));
      await click('移除提醒', root);
      await form({ name: '/' }, '确认移除');
      await click('监测磁盘 IO');
      await p.locator('.tabs .selected').filter({ hasText: '磁盘 IO' }).waitFor();
      done('mount alarm with live root data and disk monitor shortcut');
      await route('network');
      const target = 'enp0s2';
      await click('流量提醒', row(target));
      await form({ gib: 300, cycle: 'month', direction: 'both' }, '保存');
      const quota = (await call('usage.list')).rows.find((x) => x.target === target);
      assert.equal(quota.limit, 300 * 2 ** 30);
      await snap('network');
      await click('监测', row(target));
      await p.getByLabel('设备', { exact: true }).waitFor();
      assert.equal(await p.getByLabel('设备', { exact: true }).inputValue(), target);
      await route('network');
      await click('移除提醒');
      await form({ name: target }, '确认移除');
      done('interface quota and per-interface traffic shortcut');
      const resolver = async () => call('host.resolver.list');
      const original = await resolver();
      assert.ok(!original.item);
      assert.match(original.raw, /enp0s2\): 10[.]0[.]2[.]3 fec0::3/);
      try {
        await click('设置网卡 DNS');
        await form({ target, addresses: '10.0.2.3', confirm: true }, '临时应用');
        assert.equal((await resolver()).item.pending, true);
        await click('确认保留');
        await btn('还原 DNS').waitFor();
        await p
          .locator('.page-body')
          .getByText(/已确认/)
          .first()
          .waitFor();
        assert.equal((await resolver()).item.pending, false);
        await click('还原 DNS');
        await form({}, '确认');
        assert.equal((await resolver()).raw, original.raw);
      } finally {
        const current = (await resolver()).item;
        if (current) await call('host.resolver.restore', { id: current.id });
      }
      done('browser runtime DNS confirm and restore, exact state');
      await route('sites');
      await click('配置', row('landing'));
      await form({ force: true, plainPort: 18298 }, '保存并应用');
      const targetUrl = guest("curl -sI -H 'Host: landing.test' http://127.0.0.1:18298/path").toLowerCase();
      assert.ok(targetUrl.includes('location: https://landing.test:18443/path'));
      await click('配置', row('landing'));
      await form({ force: false }, '保存并应用');
      await route('waf');
      await click('配置规则', row('landing'));
      await form(
        { limit: 4, mode: 'allow', addresses: '127.0.0.1', paths: '/staging', readonly: true },
        '保存并启用',
      );
      const status = () =>
        guest(
          "curl -s -o /dev/null -w '%{response_code}' --noproxy '*' --resolve landing.test:18443:127.0.0.1 --cacert /opt/mypanel/data/certs/" +
            cert.id +
            '/server.crt https://landing.test:18443/staging/docs',
        );
      const cert = (await call('certs.list')).rows.find((r) => r.name === 'landing');
      assert.equal(status(), '403');
      await snap('waf');
      await click('配置规则', row('landing'));
      await form({ limit: 16, mode: 'deny', addresses: '', paths: '', readonly: false }, '保存并启用');
      assert.equal(status(), '404');
      await route('analytics');
      await p.locator('canvas:visible').waitFor();
      const site = (await call('sites.list')).rows.find((s) => s.name === 'landing');
      await p.getByLabel('网站范围').selectOption(site.id);
      await p.getByLabel('时间范围').selectOption('10');
      await p.locator('canvas:visible').waitFor();
      const data = await call('sites.analytics', { id: site.id, minutes: 10 });
      assert.equal(data.points.length, 60);
      assert.ok(data.codes[4] >= 2);
      assert.equal(
        data.rows[0].n,
        data.points.reduce((sum, v) => sum + v.web['*'][0], 0),
      );
      await snap('traffic');
      done('HTTPS fallback, site rules, status distribution, chart and per-site aggregation');
    }
    if (active('tasks')) {
      await route('tasks');
      if (!(await call('tasks.list')).rows.some((x) => x.name === '主机日报')) {
        await click('创建任务');
        await form({ name: '主机日报', kind: 'report', cycle: 'daily', time: '03:45' }, '保存');
      }
      await check('主机日报');
      await click('执行', row('主机日报'));
      await form({}, '确认');
      assert.equal((await call('tasks.logs'))[0].ok, true);
      done('task via UI, force now and verify report');
      await snap('tasks');
    }
    if (active('terminal')) {
      await route('terminal');
      await click('新建连接');
      const pin = guest("ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | cut -d' ' -f2").trim();
      const reported = (await call('hosts.list')).local.find((x) => x.type === 'ed25519');
      if (reported) assert.equal(reported.value, pin);
      const privateKey = guest('cat /root/.ssh/mypanel_test');
      await form({ host: '127.0.0.1', username: 'example', pin, auth: 'key', privateKey }, '连接');
      await p.locator('.xterm').waitFor();
      await wait(1200);
      await p.locator('.xterm-helper-textarea').focus();
      if (await btn('快速查找').count()) {
        await p.keyboard.press('Control+k');
        assert.equal(await p.locator('dialog.finder[open]').count(), 0);
      }
      await p.keyboard.type('echo $((114 * 127))');
      await p.keyboard.press('Enter');
      await p.waitForFunction(
        () => document.querySelector('.xterm-rows')?.innerText.includes('14478'),
        null,
        { timeout: 9000 },
      );
      const originalTheme = await p.locator('html').getAttribute('data-theme');
      for (let i = 0; i < 2; i++) {
        const before = await p.locator('html').getAttribute('data-theme');
        await click('切换亮暗主题');
        await p.waitForFunction((prev) => document.documentElement.dataset.theme !== prev, before);
      }
      assert.equal(await p.locator('html').getAttribute('data-theme'), originalTheme);
      await click('刷新数据');
      await p.locator('.xterm-helper-textarea').focus();
      await p.keyboard.type('echo $((213 * 119))');
      await p.keyboard.press('Enter');
      await p.waitForFunction(() => document.querySelector('.xterm-rows')?.innerText.includes('25347'));
      done('topbar refresh and theme changes keep the same interactive SSH session');
      await snap('terminal', [p.locator('.terminal-slot + section'), p.locator('.pairs dd')]);
      await click('断开');
      await p.locator('.terminal-slot').getByText('终端已断开', { exact: true }).waitFor();
      done('interactive SSH terminal from browser, verified output and disconnect');
    }
    await route('home');
    await wait(3300);
    await snap('home');
    await click('退出登录');
    await p.locator('#access').waitFor();
    done('logout');
  } catch (e) {
    console.log(
      'Stage',
      p.url().split('#').pop()?.slice(-18).replaceAll(auth.entry, 'hidden'),
      await p.locator('dialog[open] h2').allTextContents(),
    );
    if ((await p.locator('dialog[open] input[type="password"], dialog[open] textarea').count()) === 0)
      await snap('failed').catch(() => {});
    throw e;
  }
}).catch((e) => {
  console.error('Lab did not start: ' + e.name);
  process.exitCode = 1;
});
