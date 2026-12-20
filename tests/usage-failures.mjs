import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Store } from '../lib/base.mjs';
import { UsageRules } from '../lib/monitor.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'mypanel-usage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const usage = new UsageRules(store);
  const at = Date.UTC(2026, 4, 1, 10);
  const sample = (tx = 0) => ({ at, boot: 100000, netTotals: { eth0: [tx, 0] } });
  const rule = { type: 'network', target: 'eth0', threshold: 50, gib: 1, cycle: 'day', direction: 'tx' };
  return { usage, store, rule, sample };
}

for (const op of ['save', 'reset', 'delete']) {
  test('A failed ' + op + ' does not apply in memory or on a later usage flush', async (t) => {
    const { usage, store, rule, sample } = fixture(t);
    const { id } = await usage.handle('save', rule, sample());
    const point = sample(768 * 2 ** 20);
    usage.observe(point);
    usage.save();
    const previous = usage.describe();
    assert.equal(previous[0].percent, 75);
    const original = store.set.bind(store);
    const full = Object.assign(Error('disk full'), { code: 'ENOSPC' });
    store.set = () => { throw full; };
    await assert.rejects(usage.handle(op, { ...rule, id, gib: 2 }, point), (err) => err === full);
    assert.deepEqual(usage.describe(), previous);
    store.set = original;
    usage.save();
    assert.deepEqual(new UsageRules(store).describe(), previous);
    await usage.handle(op, { ...rule, id, gib: 2 }, point);
    const after = new UsageRules(store).describe();
    if (op === 'delete') assert.deepEqual(after, []);
    else assert.equal(after[0].percent, op === 'reset' ? 0 : 37.5);
  });
}
