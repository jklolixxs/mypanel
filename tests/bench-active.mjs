// Identical read-only requests to a populated one-off Debian installation.
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { Agent } from 'node:https';
import assert from 'node:assert/strict';
import { client } from './client.mjs';
import { readConfig } from '../security.mjs';

const sample = (data) => {
  const sorted = data.slice().sort((a,b) => a-b);
  const p = (n) => Number(sorted[Math.ceil(n*sorted.length)-1].toFixed(3));
  return { n: sorted.length, p50: p(0.5), p95: p(0.95) };
};

async function run() {
  assert.ok(hostname() === 'mypanel-lab' && process.getuid() === 0);
  const c = readConfig('/opt/mypanel/etc');
  const password = JSON.parse(readFileSync('/run/mypanel-lab.json', 'utf8')).password;
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const request = client(c, agent);
  try {
    const login = await request('api/login', {body: {user: c.auth.user, password}});
    assert.equal(login.code, 200);
    const headers = {
      Cookie: login.headers['set-cookie'][0].split(';')[0],
      'X-CSRF-Token': JSON.parse(login.bytes).csrf,
    };
    const forced = [], reuse = [], metrics = [];
    try {
      for (let i = -2; i < 20; i++) {
        for (const data of [forced, reuse, metrics]) {
          const op = data === metrics ? 'home.metrics' : 'home.summary';
          const t = performance.now();
          const response = await request('api/action', {headers, body: {op,input:{force:data===forced}}});
          const elapsed = performance.now()-t;
          assert.equal(response.code, 200);
          const x = JSON.parse(response.bytes).result;
          if (data === metrics) assert.ok(x.memory && x.rootDisk && x.net && x.cores);
          else {
            assert.ok(x.ready && x.caps.web && x.caps.docker && x.caps.host && x.traffic && !x.traffic.error);
            assert.deepEqual([x.sites, x.databases, x.containers, x.running, x.apps.length],[4,4,8,8,7]);
          }
          if (i >= 0) data.push(elapsed);
        }
      }
    } finally {
      await request('api/logout', {headers, body:{}});
    }
    console.log('PASS authenticated populated inventory and metrics, 4 sites, 4 database instances, 8 containers, 7 installed apps');
    console.log('POPULATED', JSON.stringify({
      forcedInventoryMs: sample(forced), reuseInventoryMs: sample(reuse), metricsMs: sample(metrics)
    }));
  } finally {
    agent.destroy();
  }
}
run().catch((e) => {
  console.error('FAIL populated benchmark', e.name, e.stack?.match(/bench-active.mjs:\d+/)?.[0]);
  process.exitCode = 1;
});
