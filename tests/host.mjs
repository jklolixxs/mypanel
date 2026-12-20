// Disposable VM only. This file never runs during installation.
import fs from 'node:fs';
import { hostname } from 'node:os';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Host } from '../lib/host.mjs';
import { Terminal, localFingerprint } from '../lib/terminal.mjs';
import { Store, run } from '../lib/base.mjs';
assert.equal(hostname(), 'mypanel-lab');
const dir = fs.mkdtempSync(join(tmpdir(), 'host-check-'));
const host = new Host(dir, 24364);
const check = (s) => console.log('PASS ' + s);
const api = (op, input = {}) => host.handle(op, input);
const tag = process.argv[2] || 'all';
if (['host', 'all'].includes(tag)) {
  const p = await api('system.info');
  assert.equal(p.hostname, 'mypanel-lab');
  assert.ok((await api('system.ports')).includes('22'));
  assert.ok((await api('system.disks')).length);
  assert.ok((await api('service.list')).find((x) => x.Id === 'ssh.service'));
  check('host settings, listener, disk, services');
  const proc = await api('process.detail', { pid: process.pid });
  assert.ok(proc.protected);
  const ssh = await api('ssh.status');
  assert.ok(ssh.ports.includes(22));
  await api('ssh.tune', { tries: 5, grace: 120, alive: 60, count: 4 });
  assert.equal((await api('ssh.status')).settings.clientaliveinterval, '60');
  await api('ssh.reset');
  assert.equal((await api('ssh.status')).settings.maxauthtries, ssh.settings.maxauthtries);
  check('read process, SSH configuration, validate, reload and undo');
  const opts = { port: 18678, source: '192.0.2.88', proto: 'tcp', decision: 'allow' };
  const fw = await api('firewall.status');
  assert.ok(!fw.added.includes('18678'));
  assert.ok((await api('firewall.preview', opts)).args.length > 0);
  const mine = await api('firewall.add', opts);
  assert.ok((await api('firewall.status')).added.includes('18678'));
  await api('firewall.remove', { id: mine.id });
  assert.ok(!(await api('firewall.status')).added.includes('18678'));
  check('isolated UFW preview, add and remove');
}
if (['ssh', 'all'].includes(tag)) {
  const t = new Terminal(new Store(dir));
  try {
    const session = { owner: 'local-test', alive: () => true };
    const privateKey = fs.readFileSync('/root/.ssh/mypanel_test', 'utf8');
    const { ref } = await t.connect(
      { host: '127.0.0.1', port: 22, pin: localFingerprint()[0].value, username: 'example', privateKey },
      session
    );
    let output = '';
    for (let i = 0; i < 20; i++) {
      const reply = await t.handle(
        'exchange',
        { ref, data: i === 0 ? 'id -un && echo $((127 * 114))\n' : '', cols: 93, rows: 23 },
        session
      );
      output += Buffer.from(reply.data, 'base64').toString();
      if (output.includes('14478')) break;
    }
    assert.ok(output.includes('example') && output.includes('14478'));
    await t.handle('disconnect', { ref }, session);
    check('SSH client with pinned host key, unprivileged PTY, output, resize, close');
  } finally {
    t.close();
  }
}
if (['vm', 'all'].includes(tag)) {
  const list = await api('vm.overview');
  assert.ok(list.ready, list.error);
  const base = { name: 'labtest', memory: 256, cores: 1, network: '', size: 1 };
  const template = await api('vm.templateSave', base);
  assert.ok((await api('vm.templates')).some((x) => x.id === template.id));
  await api('vm.templateDelete', template);
  const resources = (action) => api('vm.manage', { action, name: 'mp-labtest' });
  await api('vm.networkCreate', { name: 'labtest', block: 237 });
  assert.ok((await api('vm.networks')).some((n) => n.name === 'mp-labtest'));
  await resources('net-undefine');
  await api('vm.poolCreate', { name: 'labtest' });
  assert.ok((await api('vm.pools')).some((n) => n.name === 'mp-labtest'));
  await resources('pool-start');
  await resources('pool-refresh');
  await resources('pool-destroy');
  await resources('pool-undefine');
  fs.rmdirSync('/var/lib/libvirt/mp-labtest');
  check('libvirt overview, template, network and storage pool lifecycle');
  const iso = '/var/lib/libvirt/images/mypanel-lab.iso';
  fs.mkdirSync('/var/lib/libvirt/images', { recursive: true });
  fs.writeFileSync(iso, Buffer.alloc(65536), { flag: 'wx' });
  const vm = await api('vm.create', { ...base, software: true, iso: 'mypanel-lab.iso' });
  assert.ok((await api('vm.list')).some((x) => x.name === vm.name && x.cores === 1));
  await resources('start');
  await wait(2000);
  const running = (await api('vm.list')).find((x) => x.name === vm.name);
  assert.equal(running.state, 'running');
  await resources('suspend');
  await resources('resume');
  await run('virsh', ['-c', 'qemu:///system', 'destroy', vm.name]);
  await resources('undefine');
  assert.ok(fs.existsSync('/var/lib/libvirt/images/mp-labtest.qcow2'));
  fs.unlinkSync('/var/lib/libvirt/images/mp-labtest.qcow2');
  fs.unlinkSync(iso);
  check('test ISO, QCOW2, define, start, suspend, resume and undefine, retained disk');
}
fs.rmSync(dir, { recursive: true, force: true });
