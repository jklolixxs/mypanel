import { X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { hostName } from '../security.mjs';
import { text, ensure, one, record, number, match, Notice } from './base.mjs';
const timeout = 10000;
const schema = (s) => match(s, /^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/, '仅支持标准库名。');
const list = (items) => items.slice(0, 1000).map((name) => ({ name }));
async function mysql(r, p, secure, register) {
  const { default: driver } = await import('../vendor/mysql.cjs');
  const c = await driver.createConnection({
    host: r.host,
    port: r.port,
    user: r.username,
    password: p.password,
    connectTimeout: timeout,
    multipleStatements: false,
    ssl: { ...secure, verifyIdentity: true },
    supportBigNumbers: true,
    bigNumberStrings: true,
  });
  register(() => c.destroy());
  const query = async (sql, args) => (await c.query({ sql, values: args, timeout }))[0];
  const version = (await query('SELECT VERSION() AS version'))[0].version;
  if (p.database) {
    const tables = await query(
      'SELECT TABLE_NAME AS name, TABLE_TYPE AS type, TABLE_ROWS AS count FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME LIMIT 1000',
      [schema(p.database)]
    );
    return { version, rows: tables };
  }
  return {
    version,
    rows: await query(
      'SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME LIMIT 1000'
    ),
  };
}
async function postgres(r, p, ssl, register) {
  const { default: Client } = await import('../vendor/pg.cjs');
  const c = new Client({
    host: r.host,
    port: r.port,
    user: r.username,
    password: p.password,
    database: schema(p.database || r.base || 'postgres'),
    ssl,
    connectionTimeoutMillis: timeout,
    query_timeout: timeout,
    statement_timeout: timeout,
    application_name: 'mypanel',
  });
  c.on('error', () => {});
  register(() => c.end());
  await c.connect();
  const version = (await c.query('SHOW server_version')).rows[0].server_version;
  const query = p.database
    ? "SELECT table_schema || '.' || table_name AS name, table_type AS type FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY name LIMIT 1000"
    : "SELECT datname AS name FROM pg_database WHERE NOT datistemplate AND has_database_privilege(datname, 'CONNECT') ORDER BY datname LIMIT 1000";
  return { version, rows: (await c.query(query)).rows };
}
async function redis(r, p, secure, register) {
  const { default: client } = await import('../vendor/redis.cjs');
  const c = client({
    username: r.username,
    password: p.password,
    database: p.database ? number(p.database, 0, 15) : 0,
    disableOfflineQueue: true,
    socket: {
      host: r.host,
      port: r.port,
      tls: true,
      ...secure,
      connectTimeout: timeout,
      reconnectStrategy: false,
      timeout,
    },
  });
  register(() => {
    if (c.isOpen) c.destroy();
  });
  c.on('error', () => {});
  await c.connect();
  const version = (await c.sendCommand(['INFO', 'server'])).match(/^redis_version:([^\r\n]+)/m)?.[1];
  if (p.database) {
    const info = await c.sendCommand(['DBSIZE']);
    return { version, rows: [{ name: 'DB ' + p.database, count: info, type: '逻辑库' }] };
  }
  const info = await c.sendCommand(['INFO', 'keyspace']);
  return {
    version,
    rows: [...info.matchAll(/^db([0-9]+):keys=([0-9]+)/gm)].map(([, name, count]) => ({
      name,
      count: +count,
    })),
  };
}
async function mongo(r, p, secure, register) {
  const { default: MongoClient } = await import('../vendor/mongo.cjs');
  const c = new MongoClient('mongodb://' + r.host + ':' + r.port + '/', {
    directConnection: true,
    tls: true,
    servername: r.host,
    rejectUnauthorized: true,
    ...(secure.ca ? { ca: secure.ca } : {}),
    maxPoolSize: 1,
    serverSelectionTimeoutMS: timeout,
    retryReads: false,
    retryWrites: false,
    connectTimeoutMS: timeout,
    socketTimeoutMS: timeout,
    auth: { username: r.username, password: p.password },
    authSource: schema(r.base || 'admin'),
  });
  register(() => c.close(true));
  await c.connect();
  const admin = c.db('admin').admin();
  const version = (await admin.serverInfo()).version;
  if (p.database) {
    const docs = await c
      .db(schema(p.database))
      .listCollections({}, { nameOnly: true, authorizedCollections: true })
      .toArray();
    return { version, rows: docs.slice(0, 1000).map(({ name, type }) => ({ name, type })) };
  }
  return {
    version,
    rows: list(
      (await admin.listDatabases({ nameOnly: true, authorizedDatabases: true })).databases.map((x) => x.name)
    ),
  };
}
const adapters = { mysql, postgres, mongo, redis };
export async function remoteQuery(store, p) {
  const row = record(store.get('links'), p.id);
  const adapter = adapters[one(row.engine, Object.keys(adapters))];
  let host;
  try {
    host = hostName(row.host);
  } catch {
    throw new Notice('远程数据库主机名格式无效。');
  }
  ensure(!isIP(host), '请使用与服务器证书匹配的 DNS 主机名。');
  number(row.port);
  text(p.password, 512, '数据库密码');
  const secure = { rejectUnauthorized: true, servername: host, minVersion: 'TLSv1.2' };
  if (p.ca) {
    const ca = text(p.ca, 64000, 'CA 证书');
    ensure(
      !ca.includes('PRIVATE KEY') && ca.trim().startsWith('-----BEGIN CERTIFICATE-----'),
      '请只提交 PEM 格式的 CA 公钥证书。'
    );
    try {
      new X509Certificate(ca);
    } catch {
      throw new Notice('无法读取 CA 证书。');
    }
    secure.ca = ca;
  }
  let cleanup,
    timer,
    expired = false;
  try {
    const job = adapter(row, p, secure, (fn) => {
      cleanup = fn;
      if (expired) {
        Promise.resolve()
          .then(fn)
          .catch(() => {});
        throw new Error();
      }
    });
    return await Promise.race([
      job,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Notice('远程数据库请求超时。', 504)), 24000);
      }),
    ]);
  } catch (e) {
    if (e instanceof Notice) throw e;
    if (/certificate|unable to verify|tls|ssl|altnames|self[- ]signed/i.test(e.message))
      throw new Notice('TLS 验证未通过，请核对数据库证书、名称和 CA。', 422);
    throw new Notice('远程数据库未能完成请求，请检查地址、TLS、账号权限和访问范围。', 422);
  } finally {
    clearTimeout(timer);
    expired = true;
    await Promise.resolve()
      .then(() => cleanup?.())
      .catch(() => {});
  }
}
