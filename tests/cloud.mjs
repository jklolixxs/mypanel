import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Docker } from '../lib/docker.mjs';
assert.equal(hostname(), 'mypanel-lab');
const docker = new Docker('/root/docker-cloud');
const name = 'test-cloud-' + randomBytes(4).toString('hex'),
  port = 19448;
const c = await docker.handle('install', { app: 'nextcloud', name, port });
try {
  const end = Date.now() + 300000;
  let passed = false;
  do {
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/status.php', {
        signal: AbortSignal.timeout(18000),
      });
      const info = await response.json();
      if (info.productname === 'Nextcloud' && info.installed === false) {
        passed = true;
        break;
      }
    } catch {}
    await delay(3200);
  } while (Date.now() < end);
  assert.ok(passed, 'Nextcloud is not ready');
  const result = await fetch('http://127.0.0.1:' + port + '/', { signal: AbortSignal.timeout(80000) });
  assert.ok(result.ok && /nextcloud/i.test(await result.text()));
  console.log('PASS Nextcloud wizard on local address, status indicates not installed');
} finally {
  await docker.handle('activity', { id: c.id, action: 'stop' });
  await docker.handle('activity', { id: c.id, action: 'remove' });
  await docker.handle('volumeRemove', { name: 'mp-' + name + '-data' });
}
