import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { Alerts } from '../lib/alerts.mjs';
import { Store } from '../lib/base.mjs';

const test = mkdtempSync(join(tmpdir(), 'mypanel-alerts-'));
try {
  const store = new Store(test);
  let n = 0;
  let report = { at: 1, alerts: [{ topic: 'CPU', detail: '使用率 94%', link: 'monitor' }] };
  const pull = async () => {
    n++;
    return report;
  };
  let alerts = new Alerts(store, pull);
  const [a, b] = await Promise.all([alerts.scan(), alerts.scan()]);
  assert.equal(n, 1);
  assert.equal(a, b);
  assert.equal(a.unread, 1);
  const ref = a.rows[0].id;
  await alerts.handle('ack', { id: ref });
  assert.equal(alerts.count(), 0);
  alerts.close();
  alerts = new Alerts(store, pull);
  assert.equal(alerts.count(), 0);
  report.at += 61000;
  report.alerts[0].detail = '使用率 97%';
  const live = await alerts.scan();
  assert.equal(live.rows[0].id, ref);
  assert.equal(live.rows[0].detail, report.alerts[0].detail);
  assert.ok(live.rows[0].ack);
  alerts.observe({ at: report.at + 1, alerts: [], missing: ['CPU'] });
  assert.ok(!alerts.rows[0].resolved);
  alerts.observe({ at: report.at + 2, alerts: [] });
  assert.ok(alerts.rows[0].resolved);
  await assert.rejects(alerts.handle('ack', { id: ref }), (e) => e.status === 409);
  report.at += 70000;
  await alerts.scan();
  assert.equal(alerts.count(), 1);
  assert.notEqual(alerts.rows[0].id, ref);
  console.log('PASS persistent acknowledgement, no stale duplicate, missing sample, recovery and recurrence');
  const list = Array.from({ length: 308 }, (_, i) => ({
    topic: '证书',
    detail: 'site' + i,
    link: 'certs',
    key: 'cert-' + i,
  }));
  alerts.observe({ at: 200000, alerts: list });
  assert.equal(alerts.count(), 308);
  alerts.observe({ at: 201000, alerts: [] });
  assert.equal(alerts.rows.length, 300);
  assert.equal(alerts.count(), 0);
  alerts.close();
  console.log('PASS separate targets, bounded history and no unreported active incidents');
} finally {
  rmSync(test, { force: true, recursive: true });
}
