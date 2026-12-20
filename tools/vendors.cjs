/* Run with the locked dependencies in tools/package-lock.json. Only selected client utilities are shipped. */
const fs = require('node:fs'),
  path = require('node:path'),
  { createRequire } = require('node:module');
const root = path.resolve(__dirname, '..'),
  deps = path.resolve(process.argv[2] || __dirname),
  local = createRequire(path.join(deps, 'package.json'));
const es = local('esbuild'),
  read = (p) => fs.readFileSync(p, 'utf8'),
  mod = (p) => path.join(deps, 'node_modules', p);
const write = (p, t) => {
  const f = path.join(root, p);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, t.trimEnd() + '\n');
};
const version = (name) => JSON.parse(read(mod(name + '/package.json'))).version;
let licenses = '';
const depsIndex = JSON.parse(read(path.join(__dirname, 'package-lock.json'))).packages;
const exclude = /^(?:@types\/|@esbuild\/|esbuild$|prettier$|nan$|undici-types$|buildcheck$|cpu-features$)/;
for (const key of Object.keys(depsIndex).sort()) {
  if (!key.startsWith('node_modules/')) continue;
  const name = key.slice(13);
  if (exclude.test(name)) continue;
  const license = fs.readdirSync(mod(name)).find((s) => /^licen[sc]e([.-].*)?$/i.test(s));
  let value;
  if (license) value = read(mod(name + '/' + license));
  else if (['pgpass', 'pg-types'].includes(name))
    value = read(mod(name + '/README.md'))
      .split(/(?=Copyright \(c\) 20)/)
      .at(-1);
  else if (name === 'qrcode-generator') value = read(path.join(__dirname, 'QR-LICENSE.txt'));
  else if (name === '@redis/client') value = read(path.join(__dirname, 'REDIS-LICENSE.txt'));
  else throw Error(name);
  if (version(name) !== depsIndex[key].version) throw Error('Unpinned version ' + name);
  licenses +=
    name +
    ' ' +
    version(name) +
    '\nhttps://www.npmjs.com/package/' +
    name +
    '/v/' +
    version(name) +
    '\n\n' +
    value +
    '\n\n';
}
write('vendor/NOTICE.txt', licenses);
function bundle(dest, contents, browser = false) {
  const options = {
    stdin: { contents, resolveDir: deps, loader: 'js' },
    absWorkingDir: deps,
    bundle: true,
    write: false,
    minify: true,
    legalComments: 'inline',
    platform: browser ? 'browser' : 'node',
    target: browser ? 'es2021' : 'node22',
    format: browser ? 'esm' : 'cjs',
    external: [
      'cpu-features',
      '*.node',
      'pg-native',
      'kerberos',
      '@mongodb-js/zstd',
      'snappy',
      'socks',
      'mongodb-client-encryption',
      '@aws-sdk/credential-providers',
      'gcp-metadata',
      '@mongodb-js/oidc-plugin',
      'pg-cloudflare',
      '@azure/identity',
      '@mongodb-js/atlas-service-api',
    ],
  };
  const built = es.buildSync(options);
  let source = built.outputFiles[0].text;
  if (dest === 'ui/term.js') {
    const calls = source.match(/[\w.]+\.createElement\("style"\)/g) || [];
    if (calls.length !== 3) throw Error('Review xterm style creation');
    source = source.replace(
      /[\w.]+\.createElement\("style"\)/g,
      (x) => 'Object.assign(' + x + ',{nonce:document.querySelector("script[nonce]").nonce})',
    );
  }
  write(dest, source);
}
bundle(
  'vendor/otp.cjs',
  "module.exports={TOTP:require('otpauth').TOTP, Secret:require('otpauth').Secret, qr:require('qrcode-generator')}",
);
bundle('vendor/ssh.cjs', "module.exports=require('ssh2/lib/client.js')");
bundle('vendor/mysql.cjs', "module.exports=require('mysql2/promise')");
bundle('vendor/pg.cjs', "module.exports=require('pg').Client");
bundle('vendor/mongo.cjs', "module.exports=require('mongodb').MongoClient");
bundle('vendor/redis.cjs', "module.exports=require('@redis/client').createClient");
bundle(
  'vendor/zip.cjs',
  "module.exports={reader:require('yauzl'),writer:require('yazl'),crc:require('buffer-crc32').unsigned}",
);
bundle('vendor/yaml.cjs', "module.exports=require('yaml').parse");
bundle(
  'ui/term.js',
  "export {Terminal} from '@xterm/xterm';export {FitAddon} from '@xterm/addon-fit';",
  true,
);
write('ui/term.css', read(mod('@xterm/xterm/css/xterm.css')));
const names =
  'layout-dashboard blocks globe-2 globe network files server terminal square-terminal panel-left database container monitor server-cog laptop clock-3 wrench chart-no-axes-combined scroll-text settings chevron-down chevron-right chevron-left chevrons-up-down refresh-cw plus minus x check circle-check circle-alert info activity cpu memory-stick hard-drive gauge arrow-up-right arrow-down-left arrow-down-right arrow-up-left arrow-up arrow-down power ellipsis search copy eye eye-off share-2 shield-check shield-alert key-round lock-keyhole user-round log-out sun moon menu bell clipboard-list folder folder-open folder-plus file file-text file-plus image file-code cloud cloud-download cloud-upload save trash-2 pencil play square pause rotate-ccw download upload external-link history boxes layers-3 box globe-lock package-open code-xml list-filter list tree-pine cylinder book-open hard-drive-download circle-stop calendar-clock waypoints cable sliders-horizontal maximize-2 git-branch archive-restore inbox folder-archive folder-sync link unlink database-backup bookmark sticky-note mail triangle-alert chart-spline ethernet-port timer alarm-clock-check hard-drive-upload panels-top-left laptop-minimal infinity badge-check replace columns-3 square-arrow-out-up-right arrow-right arrow-left file-lock box-select monitor-check scan-line bug shield building-2 file-stack folder-cog file-down file-up chevrons-left chevrons-right star app-window hamburger archive usb dot lock download-cloud radio'.split(
    ' ',
  );
const icons = {};
for (const n of names) {
  const f = mod('lucide-static/icons/' + n + '.svg');
  if (!fs.existsSync(f)) throw Error('Missing required icon ' + n);
  icons[n] = read(f)
    .split(/<svg[^>]*>/)
    .pop()
    .split('</svg>')[0]
    .replace(/\s+/g, ' ')
    .trim();
}
const shapes = local('simple-icons');
const apps = {
  nginx: 'Nginx',
  httpd: 'Apache',
  caddy: 'Caddy',
  adminer: 'Adminer',
  gitea: 'Gitea',
  uptime: 'Uptimekuma',
  prometheus: 'Prometheus',
  grafana: 'Grafana',
  vaultwarden: 'Vaultwarden',
  postgres: 'Postgresql',
  mysql: 'Mysql',
  redis: 'Redis',
  mongo: 'Mongodb',
  python: 'Python',
  node: 'Nodedotjs',
  php: 'Php',
  wordpress: 'Wordpress',
  nextcloud: 'Nextcloud',
};
for (const [key, suffix] of Object.entries(apps)) {
  const data = shapes['si' + suffix].path;
  if (!/^[a-zA-Z0-9,.\- +]+$/.test(data)) throw Error('Invalid SVG path for ' + key);
  icons['app-' + key] = '<path fill="currentColor" stroke="none" d="' + data + '"/>';
}
write(
  'ui/icons.js',
  '// Lucide (ISC & MIT), Simple Icons (CC0). See vendor/NOTICE.txt.\nexport default ' +
    JSON.stringify(icons) +
    ';',
);
