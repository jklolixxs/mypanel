import * as fs from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { rig, check, rejects, fail } from './rig.mjs';
import { healthy, parse, source, manifest, manifestFiles, verify } from '../lifecycle.mjs';
import { matches, freePort, readConfig, token } from '../security.mjs';

async function run() {
  verify();
  const r = rig();
  const { system, life, root } = r;
  const occupied = createServer((s) => s.destroy());
  try {
    await rejects(() => r.run('purge'), 'purge requires explicit confirmation');
    await rejects(() => r.run('--host', 'bad,host'), 'host validation');
    await rejects(() => life.run(parse(['reset']), false), 'reset needs terminal');
    await r.run('--dry-run');
    check(!fs.existsSync(root), 'dry-run leaves root absent');
    const port = await freePort();
    occupied.listen(port, '0.0.0.0');
    await once(occupied, 'listening');
    let draws = 0;
    const other = await freePort(() => (draws++ === 0 ? port : port === 29999 ? 20000 : port + 1));
    check(port !== other && draws === 2, 'occupied port retries');
    await rejects(() => freePort(() => port), 'bounded bind failure');
    occupied.close();
    system.failOnce = true;
    await rejects(() => r.run(), 'failed initial health check');
    check(!fs.existsSync(root) && !system.created, 'failed setup cleans files and account');
    const { c, password } = await r.run('--host', 'panel.example.org');
    check(
      !!c.x509.checkHost(c.host) && !!c.x509.checkIP('127.0.0.1') && (await healthy(c, 1)),
      'clean staged install and verified HTTPS'
    );
    check(
      password &&
        (await matches(c.auth, c.auth.user, password)) &&
        !fs.readFileSync(join(life.etc, 'panel.json'), 'utf8').includes(password),
      'password hashed'
    );
    verify(life.app);
    check(fs.existsSync(join(life.app, 'install')), 'installed controller manifest');
    const rerun = await r.run();
    check(
      system.created === 1 &&
        !rerun.password &&
        rerun.active &&
        rerun.c.auth.digest === c.auth.digest &&
        rerun.c.port === c.port &&
        rerun.c.entry === c.entry &&
        rerun.c.cert.equals(c.cert),
      'idempotent rerun'
    );
    await system.stop();
    await system.activate(life.app, { active: true, enabled: true });
    check(await healthy(c, 1), 'restart');
    const interrupt = new AbortController();
    const originalStop = system.stop;
    system.stop = async function () {
      await originalStop.call(this);
      interrupt.abort();
    };
    await rejects(() => life.run(parse(['reset']), true, interrupt.signal), 'interrupt during switch');
    system.stop = originalStop;
    check(
      (await r.run('status')).active &&
        readConfig(life.etc).auth.digest === c.auth.digest &&
        !fs.existsSync(life.tx),
      'interrupted switch restored service and secrets'
    );
    await r.run('backup');
    const changed = await r.run('reset');
    check(
      changed.c.auth.user !== c.auth.user &&
        changed.password !== password &&
        !(await matches(changed.c.auth, c.auth.user, password)),
      'credential rotation'
    );
    const renewed = await r.run('renew', '--host', '192.0.2.17');
    check(!renewed.c.cert.equals(c.cert) && renewed.c.x509.checkIP('192.0.2.17'), 'renew and replace SAN');
    const restored = await r.run('restore');
    check(restored.c.cert.equals(c.cert) && restored.c.auth.digest === c.auth.digest, 'restore backup');
    system.failOnce = true;
    await rejects(() => r.run('reset'), 'reset failure');
    check(
      (await r.run('status')).active && readConfig(life.etc).auth.digest === c.auth.digest,
      'rollback after failed restart'
    );
    const pack = join(r.temp, 'new');
    fs.mkdirSync(pack);
    for (const file of manifestFiles) {
      fs.mkdirSync(join(pack, file, '..'), { recursive: true });
      fs.copyFileSync(join(source, file), join(pack, file));
    }
    const original = fs.readFileSync(join(life.app, 'server.mjs'), 'utf8');
    fs.appendFileSync(join(pack, 'server.mjs'), '\n// ' + token(8) + '\n');
    fs.copyFileSync(join(source, 'SHA256SUMS'), join(pack, 'SHA256SUMS'));
    life.pack = pack;
    await rejects(() => r.run('upgrade'), 'changed package rejected');
    fs.writeFileSync(join(pack, 'SHA256SUMS'), manifest(pack));
    await r.run('upgrade');
    check(fs.readFileSync(join(life.app, 'server.mjs'), 'utf8') !== original, 'upgrade switches release');
    const saved = fs.readFileSync(join(life.prev, 'server.mjs'));
    fs.appendFileSync(join(life.prev, 'server.mjs'), '// invalid');
    await rejects(() => r.run('rollback'), 'previous integrity checked before rollback');
    fs.writeFileSync(join(life.prev, 'server.mjs'), saved);
    await r.run('rollback');
    check(
      fs.readFileSync(join(life.app, 'server.mjs'), 'utf8') === original &&
        readConfig(life.etc).auth.digest === c.auth.digest,
      'rollback preserves credentials'
    );
    // Simulate an abrupt stop during a configuration switch.
    await system.stop();
    fs.mkdirSync(life.tx);
    fs.writeFileSync(
      join(life.tx, 'pending'),
      JSON.stringify({
        installed: true,
        service: true,
        keys: ['etc'],
        present: ['etc'],
        state: { active: true, enabled: true },
      })
    );
    fs.renameSync(life.etc, join(life.tx, 'etc.old'));
    check((await r.run('status')).active && !fs.existsSync(life.tx), 'interrupted transaction recovery');
    await rejects(() => r.run('purge', '--confirm-delete-mypanel'), 'cannot purge running service');
    await r.run('uninstall');
    check(!system.state().active && !fs.existsSync(life.app) && fs.existsSync(life.etc), 'retain uninstall');
    check((await r.run()).c.auth.digest === c.auth.digest, 'reinstall preserves configuration');
    await r.run('uninstall');
    await r.run('purge', '--confirm-delete-mypanel');
    check(!fs.existsSync(root) && !system.created, 'confirmed purge');
    const hidden = await life.run(parse([]), false);
    check(!hidden.password && !hidden.message.includes(hidden.c.entry), 'noninteractive redaction');
  } finally {
    if (occupied.listening) occupied.close();
    await r.cleanup();
  }
}
run().catch(fail);
