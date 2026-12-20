// Read-only checks for an installed instance. Never emit access parameters.
import { readConfig, configFiles } from '../security.mjs';
import { healthy } from '../lifecycle.mjs';
import { readFileSync, lstatSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { client } from './client.mjs';

const root = '/opt/mypanel';
const cmd = (file, ...args) =>
  execFileSync(file, args, { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function check(ok, what) {
  if (!ok) throw new Error(what);
  console.log('PASS ' + what);
}
async function main() {
  const c = readConfig(root + '/etc');
  const pid = Number(cmd('systemctl', 'show', '--property=MainPID', '--value', 'mypanel.service'));
  const uid = Number(cmd('id', '-u', 'mypanel')),
    gid = Number(cmd('id', '-g', 'mypanel'));
  const proc = (file) => readFileSync('/proc/' + pid + '/' + file, 'utf8');
  const data = proc('status');
  check(
    pid > 1 &&
      uid > 0 &&
      gid > 0 &&
      Number(data.match(/^Uid:\s+(\d+)/m)?.[1]) === uid &&
      Number(data.match(/^Gid:\s+(\d+)/m)?.[1]) === gid,
    'dedicated non-root process'
  );
  check(
    /^NoNewPrivs:\s+1$/m.test(data) && /^CapEff:\s+0+$/m.test(data),
    'no new privileges or effective capabilities'
  );
  function secure(path, mode, group = gid) {
    const s = lstatSync(root + path);
    return !s.isSymbolicLink() && s.uid === 0 && s.gid === group && (s.mode & 0o7777) === mode;
  }
  check(
    ['', '/etc', '/app'].every((p) => secure(p, 0o750)) &&
      configFiles.every((f) => secure('/etc/' + f, 0o640)) &&
      secure('/private', 0o700, 0),
    'root ownership and restricted modes'
  );
  const v6 = c.listen === 'ipv6';
  check(
    cmd('ss', '-H', v6 ? '-lnt6p' : '-lnt4p')
      .split('\n')
      .some((line) => line.split(/\s+/)[3] === (v6 ? '[::]:' : '0.0.0.0:') + c.port && line.includes('pid=' + pid + ',')),
    'wildcard ' + c.listen.toUpperCase() + ' listening socket owned by service'
  );
  check(await healthy(c, 5), 'loopback certificate and health');
  const request = client(c);
  let refused = false;
  try {
    await request('', { plain: true });
  } catch {
    refused = true;
  }
  check(
    refused && (await request('', { raw: '/' })).code === 404 && (await request()).code === 200,
    'plain HTTP refused, wrong path rejected, correct entry served'
  );
  const logs = cmd('journalctl', '-q', '-u', 'mypanel.service', '-n', '100', '-o', 'cat', '--no-pager');
  const text = [logs, proc('cmdline'), proc('environ')].join('\n');
  check(
    ![
      c.auth.user,
      c.entry,
      c.auth.digest,
      c.auth.salt,
      'PRIVATE KEY',
      '__Secure-mypanel=',
      ':' + c.port,
    ].some((item) => text.includes(item)),
    'sampled journal, argv and environment redact access fields'
  );
}
main().catch((e) => {
  console.error('FAIL installed audit at ' + (e.stack?.match(/audit\.mjs:\d+/)?.[0] || 'preflight'));
  process.exitCode = 1;
});
