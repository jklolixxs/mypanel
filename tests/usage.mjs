import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../lib/base.mjs';
import { UsageRules, diskList, Monitor } from '../lib/monitor.mjs';
import { Host } from '../lib/host.mjs';
const dir = fs.mkdtempSync(join(tmpdir(), 'mypanel-meters-'));
try {
  const t = new Date(2025, 4, 5, 9).getTime(),
    sample = (tx, rx, at = t, boot = 10000) => ({ at, boot, netTotals: { eth0: [tx, rx] } });
  const store = new Store(dir);
  let usage = new UsageRules(store);
  const mb = 2 ** 20;
  const task = await usage.handle(
    'save',
    { type: 'network', target: 'eth0', threshold: 50, cycle: 'day', gib: 1, direction: 'both' },
    sample(5000, 5000),
  );
  usage.observe(sample(5000 + mb * 256, 5000 + mb * 256));
  assert.equal(usage.describe()[0].percent, 50);
  assert.ok((await usage.alerts(sample(10, 10))).length);
  usage.save();
  usage = new UsageRules(store);
  usage.observe(sample(100, 100));
  assert.equal(usage.describe()[0].percent, 50);
  usage.observe(sample(100 + mb * 512, 100));
  assert.equal(usage.describe()[0].percent, 100);
  usage.observe(sample(100 + mb * 700, 100, t, 30000));
  assert.equal(usage.describe()[0].percent, 100);
  usage.observe(sample(100 + mb * 790, 130, t + 86400000));
  assert.equal(usage.describe()[0].current, 0);
  await usage.handle('reset', { id: task.id }, sample(1000, 1000));
  await usage.handle('delete', { id: task.id });
  assert.equal(usage.rows.length, 0);
  console.log('PASS interface budget alarm, persistence, reset, counter and period rollover');
  if (process.platform === 'linux') {
    const mounts = await diskList();
    assert.ok(mounts.find((x) => x.path === '/').usage[1] > 0);
    await usage.handle('save', { type: 'disk', target: '/', threshold: 1, inode: 1 }, sample(100, 100));
    assert.ok((await usage.alerts(sample(100, 100))).some((x) => x.link === 'disks'));
    console.log('PASS mount statistics and disk alarm');
  }
  if (process.argv[2] !== 'lab') process.exitCode = 0;
  else {
    assert.equal(hostname(), 'mypanel-lab');
    const host = new Host(dir, 52000);
    const op = (action, p = {}) => host.handle('resolver.' + action, p);
    const before = await op('list');
    const target = 'enp0s2';
    assert.match(before.raw, /enp0s2\): 10[.]0[.]2[.]3 fec0::3/);
    try {
      const item = await op('set', { target, addresses: '10.0.2.3' });
      assert.equal((await op('list')).item.pending, true);
      const [previous, , updated, , later] = await Promise.all([
        op('list'),
        op('confirm', item),
        op('list'),
        op('restore', { ...item, auto: true }),
        op('list'),
      ]);
      assert.equal(previous.item.pending, true);
      assert.equal(updated.item.pending, false);
      assert.deepEqual(updated, later);
      const concurrent = await Promise.all(Array.from({ length: 4 }, () => op('list')));
      assert.ok(concurrent.every((v) => v.item.id === item.id && v.raw === updated.raw));
      console.log(
        'PASS concurrent DNS reads, confirmation and stale automatic restore leave confirmed servers intact',
      );
      await op('restore', item);
      assert.equal((await op('list')).raw, before.raw);
      console.log('PASS systemd-resolved runtime DNS, confirmation, manual restore');
      const other = await op('set', { target, addresses: '10.0.2.3' });
      host.store.set('resolver', { ...other, until: Date.now() + 1100 });
      host.armDns();
      for (let i = 0; i < 30 && host.store.get('resolver', null); i++) await delay(300);
      assert.equal((await op('list')).item, null);
      assert.equal((await op('list')).raw, before.raw);
      console.log('PASS timed automatic DNS rollback, original interface DNS preserved');
    } finally {
      const current = (await op('list')).item;
      if (current) await op('restore', current);
    }
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
