import fs from 'node:fs';
import { once } from 'node:events';
import { worker } from './worker.mjs';
import { Edge } from './edge.mjs';
import { ensure, number, sockets } from './base.mjs';

export async function launchEdge() {
  const dir = '/var/lib/mypanel-edge';
  ensure(
    process.platform === 'linux' &&
      process.getuid() > 0 &&
      fs.statSync(dir).uid === process.getuid() &&
      !(fs.statSync(dir).mode & 0o077) &&
      fs.statSync('/run/mypanel-edge').uid === process.getuid(),
    '联动服务账号或目录权限错误。',
  );
  const activation = process.env.MYPANEL_EDGE_ACTIVATION;
  ensure(/^[a-f0-9]{24}$/.test(activation), '联动授权标记无效。');
  const hostHash = process.env.MYPANEL_PANEL_HOST;
  ensure(/^[a-f0-9]{64}$/.test(hostHash), '管理地址保留信息无效。');
  const service = new Edge(dir, undefined, activation, {
    hostHash,
    port: number(process.env.MYPANEL_PANEL_PORT, 20000, 29999),
  });
  const file = sockets.edge;
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSocket()) fs.unlinkSync(file);
  const api = worker(service, 'edge');
  api.maxConnections = 10;
  api.setTimeout(140000);
  api.listen(file);
  await once(api, 'listening');
  fs.chmodSync(file, 0o660);
  process.once('SIGTERM', () => {
    api.close(async () => {
      await service.close();
      process.exit(0);
    });
    api.closeIdleConnections();
  });
  await service.initialize();
}
