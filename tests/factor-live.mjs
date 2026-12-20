// Enable the factor on the isolated browser test fixture only. No secrets on stdout.
import { readFileSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import assert from 'node:assert/strict';
import { client } from './client.mjs';
import { readConfig } from '../security.mjs';
import OTPAuth from '../vendor/otp.cjs';

async function run() {
  assert.ok(hostname() === 'mypanel-lab' && process.getuid() === 0);
  const c = readConfig('/opt/mypanel/etc');
  const password = JSON.parse(readFileSync('/run/mypanel-lab.json', 'utf8')).password;
  const request = client(c);
  const login = () => request('api/login', { body: { user: c.auth.user, password } });
  const r = await login();
  const op = process.argv[2];
  if (op === 'required') {
    assert.equal(r.code, 202);
    assert.ok(!r.headers['set-cookie'] && JSON.parse(r.bytes).challenge);
    console.log('PASS Linux TOTP remains required with the new password');
    return;
  }
  assert.equal(op, 'enable');
  assert.equal(r.code, 200);
  const headers = {
    Cookie: r.headers['set-cookie'][0].split(';')[0],
    'X-CSRF-Token': JSON.parse(r.bytes).csrf,
  };
  const post = (body) => request('api/factor', { headers, body });
  const first = await post({ action: 'begin', password });
  assert.equal(first.code, 200);
  const { secret, ref } = JSON.parse(first.bytes);
  const code = new OTPAuth.TOTP({ secret }).generate();
  const active = await post({ action: 'activate', ref, code });
  assert.equal(active.code, 200);
  assert.equal((await login()).code, 202);
  const attr = statSync('/opt/mypanel/data/authenticator.json');
  assert.equal(attr.mode & 0o777, 0o600);
  assert.ok(attr.uid > 0);
  console.log('PASS Linux TOTP enrollment and dedicated owner-only state');
}
run().catch((e) => {
  console.error('FAIL Linux factor test', e.name, e.stack?.match(/factor-live.mjs:\d+/)?.[0]);
  process.exitCode = 1;
});
