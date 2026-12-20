import { launch } from './lib/worker.mjs';
function fatal() {
  console.error('mypanel management worker failed');
  process.exit(1);
}
process.umask(0o077);
process.on('uncaughtException', fatal);
process.on('unhandledRejection', fatal);
launch(process.argv[2]).catch(fatal);
