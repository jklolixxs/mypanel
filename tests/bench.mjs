// Called with the disposable login on stdin by tests/systemd.py inside a test network namespace.
import { Agent } from 'node:https';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { client } from './client.mjs';
import { readConfig } from '../security.mjs';

function stats(array) {
  const sorted = array.toSorted ? array.toSorted((a, b) => a - b) : [...array].sort((a, b) => a - b);
  return {
    n: sorted.length,
    p50: +sorted[Math.ceil(0.5 * sorted.length) - 1].toFixed(3),
    p95: +sorted[Math.ceil(0.95 * sorted.length) - 1].toFixed(3),
  };
}
async function run() {
  if (process.platform !== 'linux' || statSync('/proc/1/ns/net').ino === statSync('/proc/self/ns/net').ino)
    throw Error('use an isolated Linux environment');
  const c = readConfig('/opt/mypanel/etc');
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const request = client(c, agent);
    const password = readFileSync(0, 'utf8');
    const auth = await request('api/login', { body: { user: c.auth.user, password } });
    if (auth.code !== 200) throw Error('login');
    const Cookie = auth.headers['set-cookie'][0].split(';')[0];
    const { csrf } = JSON.parse(auth.bytes);
    const headers = { Cookie, 'Accept-Encoding': 'gzip' };
    const result = {};
    const proc = execFileSync('systemctl', ['show', '-p', 'MainPID', '--value', 'mypanel.service'], {
      encoding: 'utf8',
    }).trim();
    const rss = () => Number(readFileSync('/proc/' + proc + '/status', 'utf8').match(/^VmRSS:\s+(\d+)/m)[1]);
    result.rssKiB = rss();
    const login = ['', 'panel.css', 'panel.js', 'mark.svg', 'rack.svg'];
    const workspace = [
      'workspace.js',
      'workspace.css',
      'common.js',
      'dashboard.js',
      'reference.js',
      'icons.js',
      'statistics.js',
    ];
    const paths = [...login, ...workspace];
    let compressed = 0,
      raw = 0,
      revisit = 0;
    for (const path of paths) {
      const normal = await request(path);
      const offered = await request(path, { headers });
      if (normal.code !== 200 || offered.code !== 200) throw Error('assets');
      compressed += offered.bytes.length;
      raw += normal.bytes.length;
      const etag = offered.headers.etag;
      const again = await request(path, { headers: etag ? { ...headers, 'If-None-Match': etag } : headers });
      if (![200, 304].includes(again.code)) throw Error('validation');
      revisit += again.bytes.length;
      if (path === login.at(-1)) result.login = { raw, compressed, revisit };
    }
    Object.assign(result, { rawBytes: raw, transferBytes: compressed, revisitBytes: revisit });
    for (const [label, path] of [
      ['htmlMs', ''],
      ['overviewMs', 'api/overview'],
    ]) {
      const values = [];
      for (let i = 0; i < 45; i++) {
        const start = performance.now();
        const response = await request(path, { headers });
        if (response.code !== 200) throw Error('request');
        if (i >= 5) values.push(performance.now() - start);
      }
      result[label] = stats(values);
    }
    for (const op of ['home.metrics', 'home.summary', 'monitor.series']) {
      const values = [];
      for (let i = 0; i < 35; i++) {
        const start = performance.now();
        const response = await request('api/action', {
          headers: { ...headers, 'X-CSRF-Token': csrf },
          body: { op, input: { range: 'live' } },
        });
        if (response.code !== 200) throw Error('action');
        if (i >= 5) values.push(performance.now() - start);
      }
      result[op] = stats(values);
    }
    result.afterKiB = rss();
    const out = await request('api/logout', { headers: { Cookie, 'X-CSRF-Token': csrf }, body: {} });
    if (out.code !== 204) throw Error('logout');
    console.log(JSON.stringify(result));
  } finally {
    agent.destroy();
  }
}
run().catch(() => {
  console.error('FAIL benchmark');
  process.exitCode = 1;
});
