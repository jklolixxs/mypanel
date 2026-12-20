import fs from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { ROOT, sockets, mkdir, ensure, Notice, message, logLine } from './base.mjs';
// This program is never bound to a TCP address. Only explicit installer opt-ins create its unit.
export function worker(handler, kind, file) {
  let active = 0,
    changing = false;
  const read = new Set([
    'ping',
    'inventory',
    'resource',
    'overview',
    'containers',
    'images',
    'networks',
    'volumes',
    'registries',
    'config',
    'db.list',
    'db.sync',
    'db.catalog',
    'db.backups',
    'db.users',
    'db.inspect',
    'compose.list',
    'compose.read',
    'resolver.list',
    'system.info',
    'system.disks',
    'system.ports',
    'system.connections',
    'system.routes',
    'service.list',
    'service.logs',
    'ssh.status',
    'ssh.logs',
    'process.detail',
    'vm.overview',
    'vm.list',
    'vm.images',
    'vm.templates',
    'vm.pools',
    'vm.networks',
    'logs',
    'firewall.status',
  ]);
  return createServer(
    { headersTimeout: 4500, requestTimeout: 12000, maxHeaderSize: 2048, keepAliveTimeout: 1000 },
    async (req, res) => {
      const send = (code, data) => {
        if (res.destroyed) return;
        res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(data));
      };
      if (
        req.method !== 'POST' ||
        req.url !== '/run' ||
        req.headers['content-type'] !== 'application/json' ||
        !(Number(req.headers['content-length']) > 0 && Number(req.headers['content-length']) <= 5900000)
      )
        return send(400, { error: '请求无效。' });
      if (active >= 6) return send(429, { error: '管理服务繁忙，请稍后重试。' });
      active++;
      let op,
        locked = false;
      try {
        const parts = [];
        for await (const v of req) parts.push(v);
        const body = JSON.parse(Buffer.concat(parts));
        ensure(
          body &&
            typeof body.op === 'string' &&
            /^[a-zA-Z]{1,18}(?:\.[a-zA-Z]{1,26})?$/.test(body.op) &&
            body.input &&
            Object.getPrototypeOf(body.input) === Object.prototype,
          '请求格式错误。'
        );
        op = body.op;
        const lightweight =
          op === 'bundle' ||
          op === 'db.download' ||
          op === 'ssh.fingerprints' ||
          op === 'system.diskHealth' ||
          (op === 'activity' && ['stats', 'detail', 'logs'].includes(body.input.action)) ||
          (op === 'runtime' && body.input.action === 'read') ||
          (op === 'db.browse' && ['get', 'page', 'columns', 'detail'].includes(body.input.action));
        if (!read.has(op) && !lightweight && !(kind === 'edge' && ['status', 'config'].includes(op))) {
          ensure(!changing, '有另一项管理操作正在执行，请稍后重试。', 409);
          changing = true;
          locked = true;
        }
        const result = await handler.handle(op, body.input);
        if (locked && kind !== 'edge') logLine(file, { at: Date.now(), kind, op, ok: true });
        send(200, { result });
      } catch (e) {
        if (op && locked && kind !== 'edge') {
          try {
            logLine(file, { at: Date.now(), kind, op, ok: false });
          } catch {}
        }
        send(e instanceof Notice ? e.status : 500, { error: message(e) });
      } finally {
        active--;
        if (locked) changing = false;
      }
    }
  );
}
export async function launch(kind) {
  ensure(
    process.platform === 'linux' && process.getuid() === 0 && ['host', 'docker'].includes(kind),
    '管理服务参数不正确。'
  );
  const dir = mkdir(join(ROOT, 'private', kind));
  const socket = sockets[kind],
    gid = fs.statSync(join(ROOT, 'etc', 'panel.json')).gid;
  const handler =
    kind === 'docker'
      ? new (await import('./docker.mjs')).Docker(dir)
      : new (await import('./host.mjs')).Host(
          dir,
          JSON.parse(fs.readFileSync(join(ROOT, 'etc', 'panel.json'))).port
        );
  if (fs.lstatSync(socket, { throwIfNoEntry: false })?.isSocket()) fs.unlinkSync(socket);
  const s = worker(handler, kind, join(dir, 'actions.ndjson'));
  s.maxConnections = 12;
  s.setTimeout(300000);
  s.listen(socket, () => {
    fs.chownSync(socket, 0, gid);
    fs.chmodSync(socket, 0o660);
  });
  process.once('SIGTERM', () => {
    s.close(async () => {
      try {
        await handler.close?.();
      } catch {
        try {
          logLine(join(dir, 'actions.ndjson'), { at: Date.now(), kind, op: 'shutdown.restore', ok: false });
        } catch {}
      }
      process.exit();
    });
    s.closeIdleConnections();
  });
}
