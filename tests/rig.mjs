import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { Lifecycle, parse } from '../lifecycle.mjs';
import { readConfig } from '../security.mjs';

// Replace user management and systemd ONLY here. Load the copied program, use real TLS.
export async function launch(app, c) {
  const { makeServer } = await import(pathToFileURL(join(app, 'transport.mjs')));
  const server = makeServer(c);
  server.listen(c.port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
export async function close(server) {
  if (!server?.listening) return;
  const done = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await done;
}
export function rig(pack) {
  const temp = mkdtempSync(join(tmpdir(), 'mypanel-qa-'));
  const root = join(temp, 'mypanel');
  const system = {
    attempts: 1,
    created: 0,
    enabled: false,
    server: null,
    checkRoot() {},
    preflight() {},
    secure() {},
    createUser() {
      this.created++;
    },
    removeUser() {
      this.created = 0;
    },
    state() {
      return { active: !!this.server?.listening, enabled: this.enabled };
    },
    async stop() {
      await close(this.server);
      this.server = null;
    },
    async remove() {
      await this.stop();
      this.enabled = false;
    },
    async activate(app, state) {
      this.enabled = state.enabled;
      if (!state.active) return;
      if (this.failOnce) {
        this.failOnce = false;
        return;
      }
      this.server = await launch(app, readConfig(join(root, 'etc')));
    },
  };
  const life = new Lifecycle(root, system, pack);
  return {
    temp,
    root,
    system,
    life,
    run: (...args) => life.run(parse(args), true),
    async cleanup() {
      await system.stop();
      rmSync(temp, { force: true, recursive: true, maxRetries: 3 });
    },
  };
}
export function check(ok, label) {
  if (!ok) throw new Error(label);
  console.log('PASS ' + label);
}
export async function rejects(fn, label) {
  let failed = false;
  try {
    await fn();
  } catch {
    failed = true;
  }
  check(failed, label);
}
export function fail(e) {
  console.error('FAIL ' + (e.stack?.split('\n').slice(1, 4).join('\n') || 'runtime'));
  process.exitCode = 1;
}
