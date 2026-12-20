// Run the first disk sample exactly as panel startup does, also on the minimum Node version.
import assert from 'node:assert/strict';
import { Monitor } from '../lib/monitor.mjs';

const monitor = new Monitor();
try {
  const first = await monitor.sample();
  for (const [name, values] of [['application', first.disk], ['root', first.rootDisk]]) {
    assert.ok(Array.isArray(values) && values.length === 3, name + ' disk usage');
    assert.ok(values.every(Number.isFinite) && values[1] > 0, name + ' disk counters');
  }
  console.log('PASS first monitor sample has application and root disk metrics on Node ' + process.version);
} finally {
  monitor.stop();
}
