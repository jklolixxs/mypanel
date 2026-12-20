import { rig, check, fail } from './rig.mjs';
import { client } from './client.mjs';
import { panel } from '../panel.mjs';
import { Manager } from '../lib/manage.mjs';
import { makeServer } from '../transport.mjs';
import { parse } from '../lifecycle.mjs';
import OTPAuth from '../vendor/otp.cjs';
import { once } from 'node:events';
import { join } from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';

async function run() {
  const box = rig();
  try {
    const { c, password } = await box.run();
    const dir = join(box.root, 'data'),
      file = join(dir, 'authenticator.json');
    let now = Date.now() - 900000;
    const start = async () => {
      await box.system.stop();
      const manager = new Manager(c, { dir });
      const server = makeServer(c, panel(c, { manager, now: () => now }));
      box.system.server = server;
      server.listen(c.port, '127.0.0.1');
      await once(server, 'listening');
    };
    await start();
    const call = client(c);
    const login = () => call('api/login', { body: { user: c.auth.user, password } });
    const headers = (r) => ({
      Cookie: r.headers['set-cookie'][0].split(';')[0],
      'X-CSRF-Token': JSON.parse(r.bytes).csrf,
    });
    const first = headers(await login()),
      second = headers(await login());
    const post = (action, args = {}, h = first) =>
      call('api/factor', { headers: h, body: { action, ...args } });
    const before = await post('begin', { password });
    const temp = JSON.parse(before.bytes);
    check(
      temp.matrix.length >= 32 &&
        temp.matrix.every((x) => x.length === temp.matrix.length) &&
        !fs.existsSync(file),
      'local TOTP enrollment, QR, no state before acceptance',
    );
    assert.equal((await post('cancel', { ref: temp.ref })).code, 204);
    assert.equal((await post('activate', { ref: temp.ref })).code, 409);
    const expiry = JSON.parse((await post('begin', { password })).bytes);
    now += 300100;
    check(
      (await post('activate', { ref: expiry.ref })).code === 409,
      'cancelled or expired enrollment cannot activate',
    );
    const setup = JSON.parse((await post('begin', { password })).bytes),
      ref = setup.ref;
    const verifier = new OTPAuth.TOTP({ secret: setup.secret });
    const generate = () => verifier.generate({ timestamp: now });
    assert.equal((await post('activate', { ref, code: generate() }, second)).code, 409);
    assert.equal((await post('activate', { ref, code: 'abc' })).code, 403);
    assert.equal((await post('activate', { ref, code: generate() })).code, 200);
    check(
      fs.existsSync(file) &&
        (process.platform !== 'linux' || (fs.statSync(file).mode & 0o777) === 0o600) &&
        (await call('api/session', { headers: second })).code === 401,
      'activation bound to originating session, private file and other sessions revoked',
    );
    const challenge = async () => {
      const r = await login();
      assert.equal(r.code, 202);
      assert.ok(!r.headers['set-cookie'] && !r.bytes.includes(setup.secret));
      return JSON.parse(r.bytes).challenge;
    };
    const finish = (challenge, code) => call('api/login', { body: { challenge, code } });
    const pending = await challenge();
    check((await finish(pending, generate())).code === 401, 'consumed code does not open a new session');
    now += 93000;
    assert.equal((await finish(pending, generate())).code, 401);
    const key = await challenge();
    const h = headers(await finish(key, generate()));
    check((await finish(key, generate())).code === 401, 'one-time login challenge and expiry');
    await start();
    const fresh = await challenge();
    assert.equal((await finish(fresh, generate())).code, 401);
    now += 30000;
    const next = headers(await finish(fresh, generate()));
    assert.notEqual(h['Cookie'], next['Cookie']);
    check(true, 'restart preserves enrollment and consumed time step');
    now += 310000;
    const verify = (code) => call('api/verify', { headers: next, body: { password, code } });
    assert.equal((await verify()).code, 403);
    assert.equal((await verify(generate())).code, 200);
    assert.equal((await post('disable', { password, code: generate() }, next)).code, 403);
    now += 30000;
    assert.equal((await post('disable', { password, code: generate() }, next)).code, 200);
    check(
      !fs.existsSync(file) && (await login()).code === 200,
      'fresh code required for confirmation and disabling',
    );
    const journal = fs.readFileSync(join(dir, 'events.ndjson'), 'utf8');
    check(
      [password, setup.ref, setup.secret, key, fresh, '"' + generate() + '"'].every(
        (k) => !journal.includes(k),
      ),
      'factor audit events omit enrollment and authentication values',
    );
    fs.writeFileSync(file, '{}');
    check((await login()).code === 503, 'unreadable factor state stops login');
    assert.throws(() => parse(['reset', '--clear-otp']));
    await assert.rejects(() => box.life.run(parse(['reset', '--clear-totp']), false));
    box.system.clearTotp = () => fs.unlinkSync(file);
    const after = await box.run('reset', '--clear-totp');
    check(
      after.cleared &&
        after.c.auth.user !== c.auth.user &&
        password !== after.password &&
        !fs.existsSync(file),
      'trusted terminal recovery rotates password and account and clears TOTP',
    );
  } finally {
    await box.cleanup();
  }
}
run().catch(fail);
