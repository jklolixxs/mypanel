/* System-level tests only in the hostname-guarded QEMU lab. Does not enable services on any other machine. */
const { lab } = require('./lab-browser.cjs');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
lab(async ({ call, login, guest, btn, route, page }) => {
  const test = process.argv[2] || 'all';
  const step = (key) => test === key || test === 'all';
  const tag = 'mp' + randomBytes(4).toString('hex');
  const ok = (name) => console.log('PASS', name);
  await login();
  if (step('host')) {
    const st = await call('host.ssh.status');
    assert.ok(!st.managed && st.ports.includes(22));
    const fp = (await call('hosts.list')).local;
    assert.ok(fp.some((x) => x.type === 'ed25519'));
    try {
      await call('host.ssh.tune', { tries: 6, alive: 150, count: 3, grace: 120 });
      assert.equal((await call('host.ssh.status')).settings.clientaliveinterval, '150');
    } finally {
      if ((await call('host.ssh.status')).managed) await call('host.ssh.reset');
    }
    assert.equal(
      (await call('host.ssh.status')).settings.clientaliveinterval,
      st.settings.clientaliveinterval
    );
    ok('systemd helper reads local SSH fingerprint, updates only idle limits, validates and reverses');
    const params = { port: 18677, source: '192.0.2.101', proto: 'tcp', decision: 'allow' };
    assert.ok(!(await call('host.firewall.status')).added.includes('18677'));
    assert.ok((await call('host.firewall.preview', params)).args.includes('tcp'));
    const rule = await call('host.firewall.add', params);
    assert.ok((await call('host.firewall.status')).mine.some((v) => v.id === rule.id));
    await call('host.firewall.remove', { id: rule.id });
    assert.ok(!(await call('host.firewall.status')).added.includes('18677'));
    ok('systemd helper UFW scoped add and remove');
    assert.equal((await call('host.system.info')).hostname, 'mypanel-lab');
    assert.ok((await call('host.system.disks')).length > 0);
    assert.ok((await call('host.service.list')).some((x) => x.Id === 'ssh.service'));
    assert.ok((await call('host.system.ports')).includes('22'));
    assert.ok((await call('host.vm.overview')).ready);
    const item = await call('host.vm.templateSave', { name: tag, cores: 1, memory: 512, size: 4 });
    assert.ok((await call('host.vm.templates')).some((x) => x.id === item.id));
    await call('host.vm.templateDelete', { id: item.id });
    ok('systemd host information, disks, service, listeners, libvirt and template');
  }
  if (step('sites')) {
    const origin = (await call('sites.list')).rows.find((x) => x.name === 'landing');
    assert.ok(origin && origin.active && origin.guard);
    await call('sites.baseline', { id: origin.id });
    assert.deepEqual(await call('sites.integrity', { id: origin.id }), []);
    await call('sites.lock', { id: origin.id });
    assert.ok((await call('sites.list')).rows.find((x) => x.name === 'landing').locked);
    await call('sites.lock', { id: origin.id });
    const dns = await call('dns.save', { type: 'A', name: tag + '.test', ttl: 300, content: '192.0.2.42' });
    assert.ok((await call('dns.export')).includes(tag + '.test.'));
    await call('dns.delete', { id: dns.id });
    const tpl = await call('templates.save', { name: tag, content: '<h1>{{domain}}</h1>' });
    const web = await call('sites.save', {
      domains: tag + '.test',
      port: 18676,
      type: 'static',
      name: tag,
      template: tpl.id,
    });
    assert.ok(guest("curl -fsS -H 'Host: " + tag + ".test' http://127.0.0.1:18676/").includes(tag + '.test'));
    await call('sites.toggle', { id: web.id });
    assert.equal((await call('sites.list')).rows.find((x) => x.id === web.id).active, false);
    await call('sites.delete', { id: web.id });
    await call('templates.delete', { id: tpl.id });
    assert.ok(
      (await call('files.read', { path: 'sites/' + tag + '/index.html' })).data.includes(tag + '.test')
    );
    await call('files.delete', { path: 'sites/' + tag });
    await call('files.purge', { id: (await call('files.trash')).find((x) => x.path === 'sites/' + tag).id });
    ok(
      'site template serving, integrity baseline, protect, offline, delete retaining files, DNS zone export'
    );
    const snapshot = {
      name: tag,
      kind: 'snapshot',
      target: origin.id,
      cycle: 'interval',
      every: 5,
      keep: 1,
      group: 'lab',
    };
    const task = await call('tasks.save', snapshot);
    const a = await call('tasks.run', { id: task.id }),
      b = await call('tasks.run', { id: task.id });
    const files = await call('snapshots.list');
    assert.ok(!files.some((x) => x.id === a.artifact) && files.some((x) => x.id === b.artifact));
    await call('snapshots.delete', { id: b.artifact });
    await call('tasks.delete', { id: task.id });
    ok('two consecutive scheduled backup operations, keep last one');
  }
  if (step('docker')) {
    const cs = await call('docker.containers');
    assert.ok(cs.find((x) => x.name === 'web-nginx'));
    const image = 'nginx:alpine';
    const volume = tag,
      network = tag;
    await call('docker.networkCreate', { name: network });
    await call('docker.volumeCreate', { name: volume });
    try {
      const c = await call('docker.create', {
        name: tag,
        image,
        ports: '18675:80',
        network,
        volume: 'mp-' + tag,
        target: '/data',
      });
      assert.ok((await call('docker.activity', { action: 'detail', id: c.id })).image === image);
      await wait(700);
      assert.ok(guest('curl -fsS http://127.0.0.1:18675/').includes('nginx'));
      for (const action of ['stop', 'remove']) await call('docker.activity', { id: c.id, action });
    } finally {
      await call('docker.volumeRemove', { name: 'mp-' + volume });
      await call('docker.networkRemove', { name: network });
    }
    ok('systemd Docker helper real bridge, volume, container and HTTP');
    const spec = await call('stacks.save', {
      name: tag,
      content: 'services:\n  app:\n    image: nginx:alpine\n',
    });
    assert.ok((await call('stacks.list')).some((x) => x.id === spec.id));
    await call('docker.compose.validate', { content: spec.content });
    await call('stacks.delete', { id: spec.id });
    ok('template and integrated Compose validation');
  }
  await page.locator('.top-actions [aria-label="退出登录"]').click();
  await page.locator('#access').waitFor();
}).catch((e) => {
  console.error('Lab operations could not run', e.name);
  process.exitCode = 1;
});
