// Exercise the manager and real incident store with deterministic local samples.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Manager } from '../lib/manage.mjs';
import { id } from '../lib/base.mjs';

function setup(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'mypanel-sample-'));
  const sample = { at: Date.now(), cpu: 10, boot: 100000, netTotals: { eth0: [0, 0] } };
  const monitor = { sample: async () => sample, stop() {} };
  const manager = new Manager(
    { host: 'panel.test', port: 29333, x509: { validTo: new Date(Date.now() + 300 * 86400000) } },
    { dir, monitor },
  );
  t.after(() => {
    manager.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const next = () => {
    sample.at += 1000;
    monitor.usage.observe(sample);
    return manager.alerts.scan();
  };
  const open = (key) => manager.alerts.rows.find((x) => x.key === key && !x.resolved);
  return { manager, usage: monitor.usage, sample, next, open };
}

test('Losing an interface does not resolve or re-announce an acknowledged traffic limit', async (t) => {
  const { usage, manager, sample, next, open } = setup(t);
  const rule = { type: 'network', target: 'eth0', cycle: 'month', gib: 1, threshold: 50, direction: 'tx' };
  const item = await usage.handle('save', rule, sample);
  const key = 'network-' + item.id;
  sample.netTotals = { eth0: [2 ** 30, 0] };
  await next();
  const alert = open(key + '-bytes');
  await manager.alerts.handle('ack', { id: alert.id });
  sample.netTotals = {};
  await next();
  assert.ok(open(key + '-absent'));
  assert.equal(open(key + '-bytes')?.id, alert.id);
  sample.netTotals = { eth0: [2 ** 30, 0] };
  await next();
  assert.ok(!open(key + '-absent'));
  assert.ok(open(key + '-bytes').ack);
  assert.equal(manager.alerts.count(), 0);
  await usage.handle('reset', { id: item.id }, sample);
  await next();
  assert.ok(!open(key + '-bytes'));
});

test('An absent mount preserves space and inode incidents until the rule is removed', async (t) => {
  const { usage, manager, sample, next, open } = setup(t);
  const item = { id: id(), type: 'disk', target: '/absent-mp-test', device: '/dev/missing' };
  usage.rows = [item];
  const key = 'disk-' + item.id;
  manager.alerts.observe({
    at: sample.at,
    alerts: ['bytes', 'inode'].map((metric) => ({ key: key + '-' + metric, topic: '挂载点', detail: metric })),
  });
  await next();
  for (const metric of ['absent', 'bytes', 'inode']) assert.ok(open(key + '-' + metric), metric);
  await usage.handle('delete', { id: item.id }, sample);
  await next();
  assert.equal(manager.alerts.count(), 0);
});

test('Unreadable expiry is not evidence of renewal for an active automatic certificate', async (t) => {
  const { manager, sample, next, open } = setup(t);
  const cert = { domain: 'expiry.test', active: true, until: sample.at + 86400000 };
  manager.web.cert = async () => ({ automatic: [cert] });
  const key = 'cert-domain-' + cert.domain;
  await next();
  const alert = open(key);
  delete cert.until;
  await next();
  assert.equal(open(key)?.id, alert.id);
  cert.until = sample.at + 300 * 86400000;
  await next();
  assert.ok(!open(key));
});
