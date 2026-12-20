import { userInfo } from 'node:os';
import { existsSync } from 'node:fs';
import { launchPanelProxy } from './lib/panel-proxy.mjs';
import { readConfig } from './security.mjs';
import { makeServer } from './transport.mjs';

function fatal() {
  console.error('mypanel: service unavailable, check account, files and bind permissions');
  process.exit(1);
}
process.on('uncaughtException', fatal);
process.on('unhandledRejection', fatal);
if (process.platform !== 'linux' || !process.getuid() || userInfo().username !== 'mypanel') fatal();
const config = readConfig('/opt/mypanel/etc');
config.edge = existsSync('/etc/systemd/system/mypanel-edge.service');
let server,
  stopping = false,
  gateway;
function direct() {
  if (stopping) return;
  config.proxied = false;
  server = makeServer(config);
  server.once('error', fatal);
  const ipv6Only = config.listen === 'ipv6';
  server.listen({ port: config.port, host: ipv6Only ? '::' : '0.0.0.0', ipv6Only }, () =>
    console.log('mypanel: HTTPS ready'),
  );
}
function fallback() {
  if (stopping) return;
  console.error('mypanel: administrative gateway unavailable, restoring built-in HTTPS');
  server.close(direct);
  server.closeAllConnections();
}
process.once('SIGTERM', () => {
  stopping = true;
  gateway?.kill('SIGTERM');
  server?.close(() => process.exit(0));
  server?.closeAllConnections();
  setTimeout(() => process.exit(0), 2000).unref();
});
if (config.edge) {
  config.proxied = true;
  server = makeServer(config);
  try {
    gateway = await launchPanelProxy(server, config);
    gateway.once('exit', fallback);
    gateway.on('error', fatal);
    server.once('error', fatal);
  } catch {
    fallback();
  }
} else direct();
