// Cross-platform HTTPS/UI fixtures only. Real daemons are covered by edge-linux and edge-systemd.
import { join } from 'node:path';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { Manager } from '../lib/manage.mjs';
import { id, ensure, Notice } from '../lib/base.mjs';
import { profile, summary } from '../lib/edge-profile.mjs';
import { initialRevision } from '../lib/edge.mjs';
import { panel } from '../panel.mjs';
import { makeServer } from '../transport.mjs';
import { rig } from './rig.mjs';

export function sample(certId, originSite = '') {
  return {
    domain: 'portal.test',
    bind: 'local',
    webPort: 32443,
    xhttpPort: 32081,
    certId,
    originSite,
    loglevel: 'warning',
    visionId: randomUUID(),
    xhttpId: randomUUID(),
    shortId: randomBytes(8).toString('hex'),
    path: '/test-' + id(),
  };
}

export async function fixture() {
  const r = rig();
  try {
    const { c, password } = await r.run();
    await r.system.stop();
    let now = Date.now(),
      revision = initialRevision,
      active,
      previous,
      saved,
      desired = false,
      pid = 2000;
    const collected = [];
    const events = [];
    const stub = async (kind, op, args) => {
      ensure(kind === 'edge', 'unexpected worker', 503);
      collected.push(op);
      if (op === 'status') {
        const info = { installed: true, running: desired, since: desired ? now : null };
        return {
          revision,
          state: !active ? 'empty' : desired ? 'running' : 'stopped',
          desired,
          previous: previous?.version || '',
          version: active?.version || '',
          processes: {
            web: { ...info, pid: desired ? 1200 : null },
            xray: { ...info, pid: desired ? pid : null },
          },
        };
      }
      if (op === 'config') return { revision, desired, active: active || null, previous: previous || null };
      if (op === 'logs') return { rows: events };
      ensure(args.revision === revision, '请刷新', 409);
      if (['validate', 'apply'].includes(op)) {
        const p = profile(args.config, saved, c);
        if (op === 'validate')
          return { valid: true, revision, checks: ['profile', 'certificate', 'xray', 'openresty', 'ports'] };
        saved = p;
        previous = active;
        active = {
          version: id(),
          created: now,
          config: summary(p),
          originPort: args.originPort,
          until: now + 86400000 * 100,
          fingerprint: c.x509.fingerprint256,
        };
      } else if (op === 'rollback') [active, previous] = [previous, active];
      else if (['restart', 'start', 'stop'].includes(op)) {
        desired = op !== 'stop';
        pid++;
      } else throw new Notice('意外操作', 400);
      revision = id();
      events.unshift({
        at: now,
        source: 'edge',
        kind: op,
        ok: true,
        label: {
          apply: '配置已提交。',
          start: '联动已启动。',
          stop: '联动已停止。',
          rollback: '已回滚到上一份配置。',
          restart: '进程已重启。',
        }[op],
      });
      now += 1500;
      return { revision, version: active.version, desired };
    };
    c.edge = true;
    const manager = new Manager(c, { dir: join(r.root, 'data'), call: stub });
    manager.edge.now = () => now;
    manager.web.ready = async () => true;
    manager.web.send = async () => {};
    const certificate = await manager.web.handle('certs', 'generate', {
      name: '本机测试',
      domain: 'portal.test',
    });
    const server = (r.system.server = makeServer(c, panel(c, { manager, now: () => now })));
    server.listen(c.port, '127.0.0.1');
    await once(server, 'listening');
    return { r, manager, c, password, certificate, collected, advance: (ms) => (now += ms) };
  } catch (e) {
    await r.cleanup();
    throw e;
  }
}
