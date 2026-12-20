import { userInfo } from 'node:os';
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
const server = makeServer(config);
server.once('error', fatal);
server.listen(config.port, '0.0.0.0', () => console.log('mypanel: HTTPS ready'));
process.once('SIGTERM', () => {
  server.close(() => process.exit(0));
  server.closeAllConnections();
  setTimeout(() => process.exit(0), 2000).unref();
});
