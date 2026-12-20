// WordPress uses its own installer API. Site administrator credentials enter the
// installation process via stdin only, never the daemon's command or environment.
import fs from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { hostName } from '../security.mjs';
import { text, number, slug, ensure, Notice, id, match, mkdir, atomic, message } from './base.mjs';
import { restart } from './compose.mjs';
const setupCode = String.raw`
error_reporting(0);
ini_set("display_errors","0");
ini_set("log_errors","0");
ob_start();
$data=json_decode(stream_get_contents(STDIN),true,32,JSON_THROW_ON_ERROR);
define('WP_INSTALLING',true);
define('WP_HTTP_BLOCK_EXTERNAL',true);
define('DISABLE_WP_CRON',true);
define('WP_SITEURL',$data['url']);
$_SERVER['HTTP_HOST']=parse_url($data['url'],PHP_URL_HOST);
if(parse_url($data['url'],PHP_URL_PORT))$_SERVER['HTTP_HOST'].=':'.parse_url($data['url'],PHP_URL_PORT);
$_SERVER['SERVER_NAME']=parse_url($data['url'],PHP_URL_HOST);
$_SERVER['SERVER_PORT']=parse_url($data['url'],PHP_URL_PORT)?:((parse_url($data['url'],PHP_URL_SCHEME)==='https')?443:80);
$_SERVER['REQUEST_URI']='/wp-admin/install.php';
$_SERVER['PHP_SELF']='/wp-admin/install.php';
$_SERVER['SERVER_PROTOCOL']='HTTP/1.1';
if(parse_url($data['url'],PHP_URL_SCHEME)==='https')$_SERVER['HTTPS']='on';
require_once '/var/www/html/wp-load.php';
require_once ABSPATH.'wp-admin/includes/upgrade.php';
add_filter('pre_wp_mail','__return_true');
if(is_blog_installed())exit(5);
$result=wp_install($data['title'],$data['admin'],$data['email'],false,'',$data['password']);
if(empty($result['user_id']))exit(6);
update_option('home',$data['url']);
if(!is_blog_installed())exit(7);
ob_end_clean();
echo 'installed';
`;
function input(p) {
  let url;
  try {
    url = new URL(text(p.url, 300, '网站地址'));
    hostName(url.hostname);
    ensure(
      ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        url.pathname === '/',
      '域名不正确。'
    );
  } catch {
    throw new Notice('请填写最终访问地址，例如 https://blog.example.com，可包含端口。');
  }
  const password = text(p.adminPassword, 120, '管理员密码');
  ensure(
    password.length >= 16 && password === password.trim() && !/[\r\n]/.test(password),
    '管理员密码需为 16–120 位，不允许换行或首尾空格。'
  );
  return {
    url: url.origin,
    title: text(p.title, 100, '站点标题'),
    admin: match(p.admin, /^[a-zA-Z][a-zA-Z0-9._-]{2,46}$/, 'WordPress 管理员名称应以字母开头，3–47 位。'),
    email: match(
      p.email,
      /^[a-zA-Z0-9._+-]{1,64}@[a-zA-Z0-9.-]{1,175}\.[a-zA-Z]{2,20}$/,
      '管理员邮箱格式无效。'
    ),
    password,
  };
}
export async function installWordPress(d, app, p) {
  const config = input(p),
    name = slug(p.name),
    port = number(p.port, 1024, 65535);
  const front = new URL(config.url);
  ensure(
    Number(front.port || (front.protocol === 'https:' ? 443 : 80)) !== port,
    '本机应用端口与网站监听端口需要分开。'
  );
  const database = match(
    p.database,
    /^[a-z][a-z0-9]{2,29}$/,
    '请填写小写字母开头、长度 3–30 的新数据库名，只允许小写字母和数字。'
  );
  const instance = d.db.databases().find((v) => v.engine === 'mysql' && v.id === p.mysql);
  ensure(instance, '请先安装托管的 MySQL 实例。');
  const username = 'wp' + randomBytes(9).toString('hex'),
    password = randomBytes(27).toString('hex');
  const volume = 'mp-' + name + '-data',
    network = 'mp-' + name + '-wp',
    token = id();
  const policy = restart(p.restart);
  const limits = [];
  if (p.memory) limits.push('--memory', number(p.memory, 128, 1048576, '内存') + 'm');
  if (p.cpus) {
    ensure(Number(p.cpus) >= 0.05 && Number(p.cpus) <= 64, 'CPU 限额无效。');
    limits.push('--cpus', String(Number(p.cpus)));
  }
  const [containers, volumes, networks] = await Promise.all([
    d.containers(),
    d.list(['volume', 'ls']),
    d.list(['network', 'ls']),
  ]);
  ensure(
    containers.some((x) => x.id === instance.container && x.state === 'running'),
    '请先启动所选的 MySQL 实例。'
  );
  ensure(
    !containers.some((x) => x.name === name) &&
      !volumes.some((v) => v.Name === volume) &&
      !networks.some((v) => v.Name === network),
    '应用名称、数据卷或网络已存在，请更换名称。'
  );
  ensure(!(await d.db.list(instance)).includes(database), '该数据库已存在，请填写新的库名。');
  await d.imageReady(app.image);
  const dir = mkdir(join(d.root, 'applications', token));
  const credentials = join(dir, 'database');
  atomic(credentials, password + '\n');
  fs.chmodSync(credentials, 0o444);
  fs.chmodSync(dir, 0o755);
  const ref = {
    id: token,
    app: app.key,
    name,
    url: config.url,
    volume,
    network,
    database,
    username,
    mysql: instance.id,
    port,
  };
  let linked = false,
    created = false,
    hasDb = false,
    hasUser = false,
    container;
  const ignore = (promise) => promise.catch(() => {});
  try {
    await d.cmd(['network', 'create', '--driver', 'bridge', '--label', 'io.mypanel.role=wordpress', network]);
    created = true;
    await d.cmd(['network', 'connect', '--alias', 'db', network, instance.container]);
    linked = true;
    await d.db.create(instance, { name: database });
    hasDb = true;
    await d.db.user(instance, 'userAdd', { user: username, name: database, password });
    hasUser = true;
    const args = [
      'run',
      '--detach',
      '--name',
      name,
      '--label',
      'io.mypanel.role=app',
      '--label',
      'io.mypanel.app=wordpress',
      '--label',
      'io.mypanel.created=' + token,
      '--network',
      network,
      '--restart',
      policy,
      '--security-opt=no-new-privileges',
      '--pids-limit',
      '384',
      '--log-opt',
      'max-size=10m',
      '--log-opt',
      'max-file=3',
      '--mount',
      'type=volume,src=' + volume + ',dst=/var/www/html',
      '--mount',
      'type=bind,src=' + dir + ',dst=/run/mypanel,readonly',
      '--publish',
      '127.0.0.1:' + port + ':80',
      '--env',
      'WORDPRESS_DB_HOST=db:3306',
      '--env',
      'WORDPRESS_DB_NAME=' + database,
      '--env',
      'WORDPRESS_DB_USER=' + username,
      '--env',
      'WORDPRESS_DB_PASSWORD_FILE=/run/mypanel/database',
    ];
    container = match(
      await d.cmd([...args, ...limits, app.image], { timeout: 50000 }),
      /^[0-9a-f]{64}$/,
      '未能获取容器 ID。'
    );
    ref.container = container;
  } catch (e) {
    const own = await d
      .cmd(['ps', '-aq', '--no-trunc', '--filter', 'label=io.mypanel.created=' + token])
      .catch(() => null);
    if (own && /^[0-9a-f]{64}$/.test(own)) await ignore(d.cmd(['rm', '-f', own]));
    if (hasUser) await ignore(d.db.user(instance, 'userRemove', { user: username }));
    // Do not drop databases or volumes automatically. A failed install can leave empty resources.
    if (linked) await ignore(d.cmd(['network', 'disconnect', network, instance.container]));
    if (created) await ignore(d.cmd(['network', 'rm', network]));
    if (own !== null) fs.rmSync(dir, { force: true, recursive: true });
    throw new Notice(message(e) + (hasDb ? ' 请在数据库和存储卷页面核对本次创建的资源。' : ''), 422);
  }
  d.db.metadata(instance, database, 'WordPress · ' + name, true);
  d.store.set('applications', [ref, ...d.store.get('applications')]);
  return setupWordPress(d, ref, config);
}
export async function setupWordPress(d, ref, config) {
  ensure(ref && !ref.ready, '应用已经完成初始化或记录不存在。');
  const cid = ref.container;
  let ready = false;
  try {
    const deadline = Date.now() + 125000;
    do {
      try {
        const state = await d.cmd(
          [
            'exec',
            '--user',
            'www-data',
            cid,
            'php',
            '-r',
            'if(!is_file("/var/www/html/wp-config.php"))exit(1); $p=trim(file_get_contents("/run/mypanel/database")); $c=new mysqli("db",getenv("WORDPRESS_DB_USER"),$p,getenv("WORDPRESS_DB_NAME")); if($c->connect_errno)exit(2);echo "ready";',
          ],
          { timeout: 15000 }
        );
        if (state === 'ready') {
          ready = true;
          break;
        }
      } catch {}
      await wait(1800);
    } while (Date.now() < deadline);
    ensure(ready, '等待 WordPress 目录和数据库连接超时。');
    const output = await d.cmd(['exec', '--user', 'www-data', '-i', cid, 'php', '-r', setupCode], {
      timeout: 85000,
      input: JSON.stringify(config),
      failure: (_, code) => (code === 5 ? 'WordPress 已完成初始化，未覆盖现有站点。' : '初始化未完成。'),
    });
    ensure(output === 'installed', '未收到初始化确认。');
    const apps = d.store.get('applications');
    d.store.set(
      'applications',
      apps.map((x) => (x.id === ref.id ? { ...x, ready: true } : x))
    );
    return { id: cid, name: ref.name, url: ref.url };
  } catch (e) {
    throw new Notice(
      '应用已创建，' + message(e) + ' 请先检查应用日志和数据库，确认初始化结束后再绑定网站。',
      422
    );
  }
}
export async function retryWordPress(d, p) {
  const app = d.store.get('applications').find((x) => x.container === p.id && x.app === 'wordpress');
  ensure(app && !app.ready, '没有待初始化的应用。');
  return setupWordPress(d, app, input({ ...p, url: app.url }));
}
