import fs from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  text,
  ensure,
  one,
  slug,
  id,
  key,
  record,
  number,
  match,
  atomic,
  mkdir,
  Notice,
  digest,
} from './base.mjs';

import { partOf, saveBundle } from './bundles.mjs';
export const engines = {
  mysql: {
    name: 'MySQL',
    image: 'mysql:8.4',
    port: 3306,
    data: '/var/lib/mysql',
    user: 'root',
    env: ['MYSQL_ROOT_PASSWORD_FILE=/run/mypanel/password'],
  },
  postgres: {
    name: 'PostgreSQL',
    image: 'postgres:16-alpine',
    port: 5432,
    data: '/var/lib/postgresql/data',
    user: 'postgres',
    env: ['POSTGRES_PASSWORD_FILE=/run/mypanel/password'],
  },
  redis: {
    name: 'Redis',
    image: 'redis:7-alpine',
    port: 6379,
    data: '/data',
    user: 'default',
    env: [],
    cmd: ['redis-server', '/run/mypanel/redis.conf'],
  },
  mongo: {
    name: 'MongoDB',
    image: 'mongo:7',
    port: 27017,
    data: '/data/db',
    user: 'root',
    env: ['MONGO_INITDB_ROOT_USERNAME=root', 'MONGO_INITDB_ROOT_PASSWORD_FILE=/run/mypanel/password'],
  },
};
const ident = (s) =>
  match(
    s,
    /^[a-z][a-z0-9_]{0,38}$/,
    '库名和用户名需以小写字母开头，仅限小写字母、数字、下划线，最长 39 位。',
  );
const exclude = [
  'root',
  'admin',
  'postgres',
  'mysql',
  'local',
  'config',
  'information_schema',
  'performance_schema',
  'sys',
  'template0',
  'template1',
  'default',
  'public',
  'system',
  'rdsadmin',
];
const nameOf = (s) => {
  const n = ident(s);
  ensure(!exclude.includes(n) && !n.startsWith('pg_'), '请避开系统保留名称。');
  return n;
};
const password = (s) =>
  match(s, /^[a-zA-Z0-9_@!%+.-]{16,90}$/, '密码为 16–90 位，可用大小写字母、数字和 _ @ ! % + . - 。');
const rows = (s) => (s ? s.split('\n').filter(Boolean) : []);
const engineOf = (k) => engines[one(k, Object.keys(engines), '数据库类型')];
const sqlName = (s) => '"' + ident(s) + '"';
const tickName = (s) => '`' + ident(s) + '`';
const mongoAuth =
  "const fs=require('fs');const a=JSON.parse(fs.readFileSync(0,'utf8'));const admin=db.getSiblingDB('admin');admin.auth('root',fs.readFileSync('/run/mypanel/password','utf8').trim());";
const REDIS_EXEC =
  'export REDISCLI_AUTH="$(cat /run/mypanel/password)"; exec redis-cli --no-auth-warning --json -n "$1"';
const quoteRedis = (value) => JSON.stringify(String(value)).replace(/\\u0000/g, '\\x00');
const dbFailure = (err) =>
  /duplicate (?:entry|key)|unique constraint/i.test(err)
    ? '已有相同的唯一键值，请核对记录。'
    : /already exists|duplicate|Operation CREATE USER failed/i.test(err)
      ? '目标数据库、对象或用户已存在。'
      : /data too long|out of range|constraint fail|violates .* constraint|invalid input syntax|cannot be null/i.test(
            err,
          )
        ? '记录不符合字段类型或约束，请核对后重试。'
        : /does not exist|Unknown database|not found/i.test(err)
          ? '数据库、用户或对象不存在。'
          : /is being accessed|dependent|owns|objects depend/i.test(err)
            ? '资源仍在使用中，请先释放连接或转移对象。'
            : /Authentication failed|access denied|password authentication failed/i.test(err)
              ? '实例认证失败，请核对凭据和数据库状态。'
              : '数据库未就绪或命令失败。请检查实例状态和容器日志，首次启动可能需要几分钟。';
const MAX_BYTES = 64 * 1024 * 1024;
// Check that the index is readable before changing the database. Read it
// again after the asynchronous command so later entries are retained.
function checkDbIndex(store, name) {
  const entries = store.get(name);
  ensure(
    Array.isArray(entries) && entries.every((v) => v && typeof v === 'object' && !Array.isArray(v)),
    '数据库记录无法读取。请检查数据文件和备份。',
    503,
  );
}
function readBackup(path, b) {
  ensure(b.size > 0 && b.size <= MAX_BYTES && fs.statSync(path).size === b.size, '备份文件已改变。');
  const data = fs.readFileSync(path);
  ensure(digest(data) === b.sha, '备份摘要不匹配，已停止。');
  return data;
}
function redisRecords(data) {
  const invalid = 'Redis 备份格式错误。';
  let records;
  try {
    records = JSON.parse(data.toString());
  } catch {
    throw new Notice(invalid);
  }
  ensure(Array.isArray(records) && records.length < 20000, invalid);
  const keys = new Set();
  const hex = (s) => typeof s === 'string' && s.length % 2 === 0 && !/[^a-f0-9]/.test(s);
  for (const entry of records) {
    ensure(Array.isArray(entry) && entry.length === 3, invalid);
    const [key, ttl, value] = entry;
    ensure(hex(key) && !keys.has(key), invalid);
    ensure(Number.isSafeInteger(ttl) && ttl >= -1, invalid);
    ensure(hex(value) && value.length > 0 && value.length <= 2 * 1048576, invalid);
    keys.add(key);
  }
  return records;
}

// Table editor operations never accept SQL, type expressions, defaults or predicates.
const fieldTypes = {
  varchar: 'VARCHAR(255)',
  text: 'TEXT',
  integer: 'INTEGER',
  decimal: 'DECIMAL(18,2)',
  boolean: 'BOOLEAN',
  date: 'DATE',
};
const columnLimit = 128,
  fieldLimit = 24;
const fieldIdent = (s) =>
  match(
    s,
    /^[a-z][a-z0-9_]{0,38}$/,
    '表名和字段名需以小写字母开头，仅限小写字母、数字、下划线，最长 39 位。',
  );
const columnRef = (mysql, s) => {
  // Existing applications can have mixed-case columns such as WordPress ID.
  match(s, /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/, '表中有暂不支持的列名，请使用数据库客户端。');
  return mysql ? '`' + s + '`' : '"' + s + '"';
};
const tableRef = (mysql, s) => (mysql ? tickName(s) : 'public.' + sqlName(s));
function createStatement(mysql, table, fields) {
  ensure(
    Array.isArray(fields) && fields.length > 0 && fields.length <= fieldLimit,
    '请提供 1–24 个业务字段。',
  );
  const used = new Set(['id']);
  const idType = mysql ? 'BIGINT NOT NULL AUTO_INCREMENT' : 'BIGINT GENERATED ALWAYS AS IDENTITY';
  const definitions = [columnRef(mysql, 'id') + ' ' + idType + ' PRIMARY KEY'];
  for (const field of fields) {
    const key = fieldIdent(field?.name);
    ensure(!used.has(key), '字段重复或占用了自动生成的 id。');
    ensure(field.nullable === undefined || typeof field.nullable === 'boolean', '请指定字段是否允许空值。');
    used.add(key);
    const type = fieldTypes[one(field.type, Object.keys(fieldTypes), '字段类型')];
    definitions.push(columnRef(mysql, key) + ' ' + type + (field.nullable ? ' NULL' : ' NOT NULL'));
  }
  return (
    'CREATE TABLE ' +
    tableRef(mysql, table) +
    ' (' +
    definitions.join(', ') +
    ')' +
    (mysql ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '') +
    ';'
  );
}
function editorFor(type) {
  const short = type.match(/^(?:character varying|varchar)\(([1-9][0-9]{0,5})\)$/);
  if (short) return { input: 'varchar', maxLength: Math.min(+short[1], 16384) };
  if (type === 'text') return { input: 'text', maxLength: 16384 };
  if (['int', 'integer'].includes(type)) return { input: 'integer' };
  if (['decimal(18,2)', 'numeric(18,2)'].includes(type)) return { input: 'decimal' };
  if (['tinyint(1)', 'boolean'].includes(type)) return { input: 'boolean' };
  if (type === 'date') return { input: 'date' };
  return {};
}
function parseTableRows(raw) {
  try {
    return rows(raw).map((line) => JSON.parse(line));
  } catch {
    throw new Notice('无法解析数据，请核对表结构或字符编码。', 422);
  }
}
// Compare decimal digits and scale before re-encoding a document for mongosh.
// Equivalent spellings such as 19.90 and 1.99e1 must still be accepted.
function decimalParts(source) {
  const [mantissa, exponent = '0'] = source.split(/[eE]/);
  const [whole, fraction = ''] = mantissa.split('.');
  const digits = (whole + fraction).replace(/^-?0*/, '');
  if (!digits) return '0';
  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  const scale = Number(exponent) - fraction.length + (digits.length - end);
  return (source.startsWith('-') ? '-' : '') + digits.slice(0, end) + 'e' + scale;
}
function fieldExpression(mysql, field, value) {
  if (value === null) {
    ensure(field.nullable, '该字段不允许 NULL。');
    return 'NULL';
  }
  const type = field.input;
  if (type === 'integer' || type === 'decimal') {
    ensure(typeof value === 'string' || typeof value === 'number', '请填写有效数字。');
    value = String(value);
    if (type === 'integer')
      ensure(
        /^-?\d{1,10}$/.test(value) && +value >= -2147483648 && +value <= 2147483647,
        '整数范围为 -2147483648 至 2147483647。',
      );
    else ensure(/^-?\d{1,16}(?:\.\d{1,2})?$/.test(value), '十进制数最多 16 位整数、2 位小数。');
  } else if (type === 'boolean') {
    one(value, [true, false, 'true', 'false'], '布尔值');
    value = value === true || value === 'true' ? '1' : '0';
  } else if (type === 'date') {
    match(value, /^[1-9]\d{3}-\d\d-\d\d$/, '请按 YYYY-MM-DD 填写日期。');
    const date = new Date(value + 'T00:00:00Z');
    ensure(!isNaN(date) && date.toISOString().slice(0, 10) === value, '日期无效。');
  } else {
    text(value, 16384, '字段值', true);
    ensure(
      [...value].length <= field.maxLength && !/[\uD800-\uDFFF]/u.test(value),
      '字段值过长或字符编码无效。',
    );
  }
  // Keep values on stdin and independent of client escaping rules and SQL modes.
  const hex = Buffer.from(value, 'utf8').toString('hex');
  if (mysql) return "CONVERT(X'" + hex + "' USING utf8mb4)";
  return (
    "convert_from(decode('" + hex + "','hex'),'UTF8')::" + (type === 'varchar' ? 'TEXT' : fieldTypes[type])
  );
}
function insertStatement(mysql, table, schema, values) {
  ensure(schema.canInsert, '此表只支持浏览，请使用数据库客户端写入。');
  ensure(values && Object.getPrototypeOf(values) === Object.prototype, '请填写一条记录。');
  const keys = Object.keys(values);
  ensure(
    keys.length && keys.length <= fieldLimit && Buffer.byteLength(JSON.stringify(values)) <= 65536,
    '一条记录限 1–24 个字段，最大 64 KiB。',
  );
  const fields = schema.columns.filter((c) => c.input);
  ensure(
    keys.every((k) => fields.some((c) => c.name === k)),
    '包含未知字段、自动生成列或暂不支持的字段。',
  );
  const names = [],
    expressions = [];
  for (const field of fields) {
    if (!Object.hasOwn(values, field.name)) {
      ensure(field.nullable || field.hasDefault, '请填写全部必填字段。');
      continue;
    }
    names.push(columnRef(mysql, field.name));
    expressions.push(fieldExpression(mysql, field, values[field.name]));
  }
  return (
    'INSERT INTO ' +
    tableRef(mysql, table) +
    ' (' +
    names.join(', ') +
    ') VALUES (' +
    expressions.join(', ') +
    ');'
  );
}
function makePage(records, limit, offset, info) {
  const more = records.length > limit;
  return { ...info, rows: records.slice(0, limit), offset, limit, more };
}

const rowConflict = '记录已更改、已删除或表结构已变化。请取消并刷新表格，核对后再操作。';
function primaryValue(field, value) {
  match(value, /^(?:0|-?[1-9]\d{0,19})$/, '主键值不是有效整数。');
  const bits = field.type.startsWith('bigint') ? 64 : 32;
  const num = BigInt(value);
  const bounded = field.type.endsWith(' unsigned') ? BigInt.asUintN(bits, num) : BigInt.asIntN(bits, num);
  ensure(num === bounded, '主键值超出范围。');
  return value;
}
function primaryPredicate(mysql, field, value) {
  const hex = Buffer.from(primaryValue(field, value)).toString('hex');
  const cast = mysql
    ? "CAST(CONVERT(X'" +
      hex +
      "' USING utf8mb4) AS " +
      (field.type.endsWith(' unsigned') ? 'UNSIGNED' : 'SIGNED') +
      ')'
    : "convert_from(decode('" + hex + "','hex'),'UTF8')::bigint";
  return columnRef(mysql, field.name) + '=' + cast;
}
function sqlValue(mysql, field) {
  const key = columnRef(mysql, field.name);
  if (!mysql) return key + '::text';
  if (/^(?:binary|varbinary|(?:tiny|medium|long)?blob|bit)\b/.test(field.type)) return 'HEX(' + key + ')';
  return 'CAST(' + key + ' AS CHAR CHARACTER SET utf8mb4)';
}
function displayedValue(mysql, field, value) {
  if (value === null) return null;
  if (field.input === 'boolean') {
    const yes = value === true || value === 'true';
    return mysql ? (yes ? '1' : '0') : String(yes);
  }
  if (field.input === 'integer') return String(BigInt(value));
  if (field.input === 'decimal') {
    const [whole, part = ''] = String(value).replace(/^-/, '').split('.');
    const sign = String(value).startsWith('-') && /[1-9]/.test(whole + part) ? '-' : '';
    return sign + String(BigInt(whole)) + '.' + part.padEnd(2, '0');
  }
  return value;
}
// Version the exact snapshot the user saw. Keep the primary key as a string,
// including when its value is outside JavaScript's safe integer range.
function recordVersion(row, name, table, schema, original) {
  ensure(original && Object.getPrototypeOf(original) === Object.prototype, '缺少原记录。');
  ensure(
    Object.keys(original).length === schema.columns.length &&
      Buffer.byteLength(JSON.stringify(original)) <= 65536,
    '原记录不完整或超过 64 KiB。',
  );
  const mysql = row.engine === 'mysql';
  const values = schema.columns.map((field) => {
    const value = original[field.name];
    ensure(
      Object.hasOwn(original, field.name) && (value === null || typeof value === 'string'),
      '原记录不完整。',
    );
    if (field.primary) return primaryValue(field, value);
    let input = value;
    if (mysql && field.input === 'boolean' && value !== null) {
      one(value, ['0', '1'], '布尔值');
      input = value === '1';
    }
    fieldExpression(mysql, field, input);
    ensure(displayedValue(mysql, field, input) === value, '字段值不支持表单编辑。');
    return value;
  });
  return digest(JSON.stringify([row.container, name, table, schema.columns, values]));
}
function mutationStatement(row, name, table, schema, action, p) {
  ensure(schema.canEdit, '此表没有受支持的单列整数主键，或包含无法安全修改的列及关联。');
  const { original, values } = p;
  const mysql = row.engine === 'mysql',
    primary = schema.columns.find((c) => c.primary);
  const version = match(p.version, /^[a-f0-9]{64}$/, '缺少原记录版本，请刷新表格。');
  ensure(recordVersion(row, name, table, schema, original) === version, rowConflict, 409);
  const id = original[primary.name];
  const tableName = tableRef(mysql, table);
  // Check all old values in the write itself. Byte comparisons preserve case,
  // trailing spaces, CRLF and NULL even under case-insensitive collations.
  const predicates = [primaryPredicate(mysql, primary, id)];
  for (const field of schema.columns) {
    if (field.primary) continue;
    const old = original[field.name];
    if (old === null) {
      predicates.push(columnRef(mysql, field.name) + ' IS NULL');
      continue;
    }
    const expr = sqlValue(mysql, field);
    const hex = Buffer.from(old).toString('hex');
    predicates.push(
      mysql
        ? 'CAST(' + expr + " AS BINARY)=X'" + hex + "'"
        : 'convert_to(' + expr + ",'UTF8')=decode('" + hex + "','hex')",
    );
  }
  const target = mysql ? tableName : 'ONLY ' + tableName;
  let statement;
  if (action === 'deleteRow') {
    ensure(p.confirm === id, '请输入当前记录的完整主键值确认删除。');
    statement = 'DELETE FROM ' + target;
  } else {
    ensure(values && Object.getPrototypeOf(values) === Object.prototype, '请指定要修改的字段。');
    const keys = Object.keys(values);
    ensure(
      keys.length > 0 && keys.length <= fieldLimit && Buffer.byteLength(JSON.stringify(values)) <= 65536,
      '请修改 1–24 个字段，最大 64 KiB。',
    );
    const changes = [],
      updated = { ...original };
    for (const k of keys) {
      const field = schema.columns.find((c) => c.name === k);
      ensure(field?.input && !field.primary && !field.generated, '不允许修改主键、自动生成列或未知列。');
      const expression = fieldExpression(mysql, field, values[k]);
      updated[k] = displayedValue(mysql, field, values[k]);
      if (updated[k] !== original[k]) {
        changes.push(columnRef(mysql, k) + '=' + expression);
      }
    }
    ensure(changes.length, '没有要保存的修改。');
    ensure(Buffer.byteLength(JSON.stringify(updated)) <= 65536, '修改后的记录超过 64 KiB。');
    statement = 'UPDATE ' + target + ' SET ' + changes.join(', ');
  }
  const where = ' WHERE ' + predicates.join(' AND ');
  if (mysql) return statement + where + ' LIMIT 1;\nSELECT ROW_COUNT();';
  // A scalar subquery also fails closed if the key becomes non-unique
  // between the metadata lookup and statement execution.
  const guard = ' AND ctid=(SELECT ctid FROM ' + target + ' WHERE ' + predicates[0] + ')';
  return 'WITH changed AS (' + statement + where + guard + ' RETURNING 1) SELECT count(*) FROM changed;';
}

export class Databases {
  constructor(engine) {
    this.engine = engine;
    this.store = engine.store;
    this.initialized = new Set();
    this.dir = mkdir(join(engine.root, 'databases'));
    this.backups = mkdir(join(engine.root, 'backups'));
  }
  databases() {
    return this.store.get('databases');
  }
  backupList() {
    return this.store.get('backups');
  }
  async install(p) {
    const name = slug(p.name),
      spec = engineOf(p.engine),
      port = number(p.port, 1024, 65535);
    const list = this.databases();
    ensure(!list.some((x) => x.name === name || x.port === port), '实例名称或端口已经使用。');
    const pass = password(p.password);
    const ref = {
      id: id(),
      name,
      port,
      engine: p.engine,
      user: spec.user,
      image: spec.image,
      created: Date.now(),
    };
    ref.volume = 'mp-db-' + name + '-' + ref.id.slice(0, 6);
    const dir = mkdir(join(this.dir, ref.id));
    const files = { password: pass + '\n' };
    if (p.engine === 'mysql') files['client.cnf'] = '[client]\nuser=root\npassword="' + pass + '"\n';
    if (p.engine === 'mongo') files['mongo.yml'] = 'password: "' + pass + '"\n';
    if (p.engine === 'redis')
      files['redis.conf'] =
        'bind 0.0.0.0\nprotected-mode yes\nappendonly yes\ndir /data\nrequirepass ' + pass + '\n';
    try {
      for (const [k, v] of Object.entries(files)) {
        const path = join(dir, k);
        atomic(path, v);
        fs.chmodSync(path, 0o444);
      }
      fs.chmodSync(dir, 0o755);
      await this.engine.imageReady(spec.image);
      const args = [
        'run',
        '--detach',
        '--name',
        name,
        '--label',
        'io.mypanel.role=db',
        '--label',
        'io.mypanel.app=' + p.engine,
        '--label',
        'io.mypanel.db=' + ref.id,
        '--restart',
        'unless-stopped',
        '--security-opt=no-new-privileges',
        '--pids-limit',
        '512',
        '--log-opt',
        'max-size=10m',
        '--log-opt',
        'max-file=3',
        '--mount',
        'type=volume,src=' + ref.volume + ',dst=' + spec.data,
        '--mount',
        'type=bind,src=' + dir + ',dst=/run/mypanel,readonly',
        '--publish',
        '127.0.0.1:' + port + ':' + spec.port,
      ];
      if (p.memory) args.push('--memory', number(p.memory, 128, 131072, '内存') + 'm');
      for (const line of spec.env) args.push('-e', line);
      const out = await this.engine.cmd([...args, spec.image, ...(spec.cmd || [])], { timeout: 55000 });
      ref.container = match(out.trim(), /^[a-f0-9]{64}$/, '没有收到容器编号。');
      this.store.set('databases', [ref, ...list]);
    } catch (e) {
      // Remove only this attempt's uniquely labelled container, never an existing resource or volume.
      const own = await this.engine
        .cmd(['ps', '-aq', '--no-trunc', '--filter', 'label=io.mypanel.db=' + ref.id])
        .catch(() => null);
      if (own && /^[a-f0-9]{64}$/.test(own)) await this.engine.cmd(['rm', '-f', own]).catch(() => {});
      if (own !== null) fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    return ref;
  }
  exec(row, args, input, opts = {}) {
    const cid = match(row.container, /^[a-f0-9]{64}$/, '容器编号错误。');
    return this.engine.cmd(['exec', '-i', cid, ...args], {
      input,
      timeout: 35000,
      cap: 4194304,
      failure: dbFailure,
      ...opts,
    });
  }
  async sql(row, statement, db, editor = false) {
    const args =
      row.engine === 'mysql'
        ? [
            'mysql',
            '--defaults-extra-file=/run/mypanel/client.cnf',
            '--batch',
            '--skip-column-names',
            ...(editor ? ['--raw', '--default-character-set=utf8mb4'] : []),
            ...(db ? [ident(db)] : []),
          ]
        : ['psql', '-XqAt', '--set', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db ? ident(db) : 'postgres'];
    if (editor)
      statement =
        (row.engine === 'mysql'
          ? 'SET SESSION max_execution_time=12000; SET SESSION lock_wait_timeout=5; SET SESSION innodb_lock_wait_timeout=5;\n'
          : "SET search_path=pg_catalog; SET statement_timeout='12s'; SET lock_timeout='5s'; SET datestyle='ISO, YMD';\n") +
        statement;
    return this.exec(row, args, statement.trim() + '\n');
  }
  async mongo(row, script, input = {}) {
    const reply = await this.exec(
      row,
      [
        'mongosh',
        '--quiet',
        '--norc',
        '--eval',
        mongoAuth + 'print(JSON.stringify((()=>{' + script + '})() ?? true))',
      ],
      JSON.stringify(input),
    );
    try {
      return JSON.parse(reply.split('\n').at(-1));
    } catch {
      throw new Notice('MongoDB 没有返回有效数据。', 422);
    }
  }
  async redis(row, db, args, opts = {}) {
    const input = args.map(quoteRedis).join(' ') + '\n';
    const result = await this.exec(
      row,
      ['sh', '-c', REDIS_EXEC, 'mypanel', String(number(db, 0, 15, '逻辑库'))],
      input,
      opts,
    );
    if (args[0] === 'INFO' && result.startsWith('# ')) return result;
    try {
      const response = JSON.parse(result);
      if (response?.error) throw Error();
      return response;
    } catch {
      throw new Notice('Redis 操作未完成，请检查键类型和认证状态。', 422);
    }
  }
  async list(row) {
    if (!this.initialized.has(row.id)) {
      const processName = await this.exec(row, ['cat', '/proc/1/comm']);
      ensure(
        processName ===
          { mysql: 'mysqld', postgres: 'postgres', redis: 'redis-server', mongo: 'mongod' }[row.engine],
        '数据库正在启动或初始化，请稍后刷新。',
        503,
      );
      this.initialized.add(row.id);
    }
    if (row.engine === 'mysql')
      return rows(await this.sql(row, 'SHOW DATABASES;')).filter((x) => !exclude.includes(x));
    if (row.engine === 'postgres')
      return rows(
        await this.sql(
          row,
          "SELECT datname FROM pg_database WHERE datistemplate=false AND datname <> 'postgres' ORDER BY datname;",
        ),
      );
    if (row.engine === 'mongo')
      return (
        await this.mongo(
          row,
          'return admin.runCommand({listDatabases:1,nameOnly:true}).databases.map(x=>x.name)',
        )
      ).filter((x) => !exclude.includes(x));
    const info = await this.redis(row, 0, ['INFO', 'keyspace']);
    return Array.from({ length: 16 }, (_, i) => ({
      name: String(i),
      count: Number(info.match(new RegExp('db' + i + ':keys=(\\d+)'))?.[1] || 0),
    }));
  }
  async create(row, p) {
    const name = nameOf(p.name);
    if (row.engine === 'mysql')
      await this.sql(row, 'CREATE DATABASE ' + tickName(name) + ' CHARACTER SET utf8mb4;');
    if (row.engine === 'postgres') await this.sql(row, 'CREATE DATABASE ' + sqlName(name) + ';');
    if (row.engine === 'mongo')
      await this.mongo(
        row,
        "const d=db.getSiblingDB(a.name); if(d.getCollectionNames().length) throw Error('already exists');d.createCollection('records');return true;",
        { name },
      );
    ensure(row.engine !== 'redis', 'Redis 使用已有的逻辑库。');
    return { name };
  }
  async drop(row, p) {
    const name = nameOf(p.name);
    if (row.engine === 'mysql') await this.sql(row, 'DROP DATABASE ' + tickName(name) + ';');
    if (row.engine === 'postgres') await this.sql(row, 'DROP DATABASE ' + sqlName(name) + ';');
    if (row.engine === 'mongo')
      await this.mongo(row, 'return db.getSiblingDB(a.name).dropDatabase().ok', { name });
    ensure(row.engine !== 'redis', 'Redis 不支持删除逻辑库。');
    return {};
  }
  async persistAcl(row) {
    const records = await this.redis(row, 0, ['ACL', 'LIST']);
    ensure(
      Array.isArray(records) &&
        records.some((line) => line.startsWith('user default on ')) &&
        records.every((line) => typeof line === 'string' && !/[\r\n]/.test(line)),
      'Redis ACL 状态异常，无法保存。',
    );
    const dir = join(this.dir, key(row.id));
    const save = (name, body) => {
      const path = join(dir, name);
      atomic(path, body);
      fs.chmodSync(path, 0o444);
    };
    save('users.acl', records.join('\n') + '\n');
    save(
      'redis.conf',
      'bind 0.0.0.0\nprotected-mode yes\nappendonly yes\ndir /data\naclfile /run/mypanel/users.acl\n',
    );
  }
  metadata(row, name, description, create = false) {
    const entries = this.store.get('dbmeta'),
      old = entries.find((e) => e.instance === row.id && e.name === name);
    const item = {
      instance: row.id,
      name,
      created: create ? Date.now() : old?.created || null,
      description: text(description ?? '', 180, '描述', true),
    };
    this.store.set('dbmeta', [item, ...entries.filter((e) => e !== old)]);
    return item;
  }
  async catalog(row) {
    const databases = await this.list(row),
      meta = this.store.get('dbmeta').filter((x) => x.instance === row.id);
    let grants = [],
      version;
    if (row.engine === 'mysql') {
      const result = await this.sql(
        row,
        "SELECT VERSION();\nSELECT DISTINCT TABLE_SCHEMA, SUBSTRING_INDEX(REPLACE(GRANTEE, CHAR(39), ''), '@', 1) FROM information_schema.SCHEMA_PRIVILEGES ORDER BY TABLE_SCHEMA;",
      );
      const [v, ...records] = rows(result);
      version = v;
      grants = records.map((x) => x.split('\t'));
    } else if (row.engine === 'postgres') {
      const result = await this.sql(
        row,
        "SHOW server_version;\nSELECT d.datname || chr(9) || r.rolname FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) AS a JOIN pg_roles r ON r.oid=a.grantee WHERE NOT r.rolsuper AND r.rolcanlogin AND a.privilege_type='CONNECT';",
      );
      const [v, ...records] = rows(result);
      version = v;
      grants = records.map((x) => x.split('\t'));
    } else if (row.engine === 'mongo') {
      const info = await this.mongo(
        row,
        "return {v:db.version(),grants:admin.getUsers().users.filter(u=>u.user!=='root').flatMap(u=>u.roles.map(r=>[r.db,u.user]))}",
      );
      version = info.v;
      grants = info.grants;
    } else {
      const reply = await this.redis(row, 0, ['INFO', 'server']);
      version = reply.match(/^redis_version:([^\r\n]+)/m)?.[1];
    }
    return {
      version,
      rows: databases.map((entry) => {
        const name = typeof entry === 'string' ? entry : entry.name,
          m = meta.find((r) => r.name === name);
        return {
          name,
          count: entry?.count,
          created: m?.created || null,
          description: m?.description || '',
          users: [...new Set(grants.filter(([db]) => db === name).map(([, user]) => user))],
        };
      }),
    };
  }
  async changeUserPassword(row, p) {
    const name = nameOf(p.user),
      pass = password(p.password);
    ensure((await this.user(row, 'users', {})).includes(name), '请从当前用户列表选择账号。');
    if (row.engine === 'mysql')
      await this.sql(row, "ALTER USER '" + name + "'@'%' IDENTIFIED BY '" + pass + "';");
    if (row.engine === 'postgres')
      await this.sql(row, 'ALTER ROLE ' + sqlName(name) + " PASSWORD '" + pass + "';");
    if (row.engine === 'mongo')
      await this.mongo(row, 'admin.changeUserPassword(a.name,a.pass);return true', { name, pass });
    if (row.engine === 'redis') {
      await this.redis(row, 0, ['ACL', 'SETUSER', name, 'resetpass', '>' + pass]);
      await this.persistAcl(row);
    }
    return {};
  }
  async user(row, op, p) {
    const kind = row.engine;
    if (op === 'users') {
      if (kind === 'mysql')
        return rows(
          await this.sql(row, "SELECT user FROM mysql.user WHERE host='%' AND user <> 'root' ORDER BY user;"),
        );
      if (kind === 'postgres')
        return rows(
          await this.sql(
            row,
            'SELECT rolname FROM pg_roles WHERE rolcanlogin AND NOT rolsuper ORDER BY rolname;',
          ),
        );
      if (kind === 'mongo')
        return this.mongo(row, "return admin.getUsers().users.map(u=>u.user).filter(n=>n!=='root')");
      return (await this.redis(row, 0, ['ACL', 'USERS'])).filter((x) => x !== 'default');
    }
    const name = nameOf(p.user);
    if (op === 'userRemove') {
      if (kind === 'mysql') await this.sql(row, "DROP USER '" + name + "'@'%';");
      if (kind === 'postgres') {
        const grants = this.store.get('dbgrants');
        const info = grants.find((x) => x.instance === row.id && x.user === name);
        if (info && (await this.list(row)).includes(info.database)) {
          const db = nameOf(info.database),
            role = sqlName(name);
          await this.sql(
            row,
            'BEGIN;\nREVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ' +
              role +
              ';\nREVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ' +
              role +
              ';\nREVOKE ALL PRIVILEGES ON SCHEMA public FROM ' +
              role +
              ';\nREVOKE CONNECT ON DATABASE ' +
              sqlName(db) +
              ' FROM ' +
              role +
              ';\nDROP ROLE ' +
              role +
              ';\nCOMMIT;',
            db,
          );
        } else await this.sql(row, 'DROP ROLE ' + sqlName(name) + ';');
        this.store.set(
          'dbgrants',
          grants.filter((x) => x !== info),
        );
      }
      if (kind === 'mongo') await this.mongo(row, 'return admin.dropUser(a.name)', { name });
      if (kind === 'redis') {
        await this.redis(row, 0, ['ACL', 'DELUSER', name]);
        await this.persistAcl(row);
      }
      return {};
    }
    const pass = password(p.password),
      database = kind === 'redis' ? null : nameOf(p.name);
    if (database) ensure((await this.list(row)).includes(database), '请选择存在的数据库。');
    if (kind === 'mysql') {
      await this.sql(
        row,
        "CREATE USER '" +
          name +
          "'@'%' IDENTIFIED BY '" +
          pass +
          "';\nGRANT ALL PRIVILEGES ON " +
          tickName(database) +
          ".* TO '" +
          name +
          "'@'%';",
      );
    }
    if (kind === 'postgres') {
      checkDbIndex(this.store, 'dbgrants');
      await this.sql(
        row,
        'BEGIN;\nCREATE ROLE ' +
          sqlName(name) +
          " LOGIN PASSWORD '" +
          pass +
          "';\nGRANT CONNECT ON DATABASE " +
          sqlName(database) +
          ' TO ' +
          sqlName(name) +
          ';\nGRANT USAGE,CREATE ON SCHEMA public TO ' +
          sqlName(name) +
          ';\nGRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ' +
          sqlName(name) +
          ';\nGRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO ' +
          sqlName(name) +
          ';\nCOMMIT;',
        database,
      );
      this.store.set('dbgrants', [{ instance: row.id, user: name, database }, ...this.store.get('dbgrants')]);
    }
    if (kind === 'mongo')
      await this.mongo(
        row,
        "admin.createUser({user:a.name,pwd:a.pass,roles:[{role:'readWrite',db:a.database}]});return true",
        { name, pass, database },
      );
    if (kind === 'redis') {
      ensure(!(await this.redis(row, 0, ['ACL', 'USERS'])).includes(name), '同名用户已存在。');
      await this.redis(row, 0, [
        'ACL',
        'SETUSER',
        name,
        'on',
        '>' + pass,
        '~' + name + ':*',
        '+@read',
        '+@write',
        '-@dangerous',
        '+ping',
      ]);
      await this.persistAcl(row);
    }
    return {};
  }
  async inspect(row, p) {
    const name = row.engine === 'redis' ? String(number(p.name, 0, 15, '逻辑库')) : nameOf(p.name);
    if (row.engine === 'mysql') return rows(await this.sql(row, 'SHOW TABLES;', name));
    if (row.engine === 'postgres')
      return rows(
        await this.sql(
          row,
          "SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name;",
          name,
        ),
      );
    if (row.engine === 'mongo')
      return this.mongo(row, 'return db.getSiblingDB(a.name).getCollectionNames()', { name });
    const cursor = match(String(p.cursor ?? '0'), /^\d{1,20}$/, 'Redis 游标无效。');
    ensure(BigInt(cursor) <= 18446744073709551615n, 'Redis 游标无效。');
    const result = await this.redis(row, name, ['SCAN', cursor, 'COUNT', '100']);
    return { cursor: result[0], keys: result[1] };
  }
  async redisDetail(row, db, key) {
    // Read the metadata and the bounded string preview together, even for expiring keys.
    const script = `local k=KEYS[1]
   local t=redis.call('TYPE',k).ok
   local lengths={string='STRLEN',list='LLEN',set='SCARD',zset='ZCARD',hash='HLEN',stream='XLEN'}
   local n=lengths[t] and redis.call(lengths[t],k) or -1
   local data=''
   if t=='string' then
    data=redis.call('GETRANGE',k,0,65535):gsub('.',function(c) return string.format('%02x',string.byte(c)) end)
   end
   return {t,redis.call('TTL',k),n,data}`;
    const [type, ttl, size, hex] = await this.redis(row, db, [
      'EVAL_RO',
      script.replace(/\s+/g, ' '),
      '1',
      key,
    ]);
    const result = { type, ttl, size };
    if (type === 'string') {
      result.truncated = size > 65536;
      try {
        result.value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
          Buffer.from(hex, 'hex'),
          { stream: result.truncated },
        );
      } catch {
        result.binary = true;
      }
    }
    return result;
  }
  async tableSchema(row, name, table) {
    const mysql = row.engine === 'mysql';
    fieldIdent(table);
    const statement = mysql
      ? `SELECT JSON_ARRAY(c.COLUMN_NAME,c.COLUMN_TYPE,c.IS_NULLABLE='YES',c.COLUMN_DEFAULT IS NOT NULL,
      c.COLUMN_KEY='PRI' AND EXISTS(
        SELECT 1 FROM information_schema.KEY_COLUMN_USAGE k WHERE k.TABLE_SCHEMA=c.TABLE_SCHEMA
          AND k.TABLE_NAME=c.TABLE_NAME AND k.COLUMN_NAME=c.COLUMN_NAME AND k.CONSTRAINT_NAME='PRIMARY'),
      c.EXTRA LIKE '%auto_increment%' OR c.GENERATION_EXPRESSION<>'',t.TABLE_TYPE='BASE TABLE',
      t.ENGINE='InnoDB' AND COALESCE(c.GENERATION_EXPRESSION,'')=''
        AND (c.CHARACTER_SET_NAME IS NULL OR c.CHARACTER_SET_NAME='utf8mb4')
        AND NOT EXISTS(SELECT 1 FROM information_schema.TRIGGERS g
          WHERE g.EVENT_OBJECT_SCHEMA=t.TABLE_SCHEMA AND g.EVENT_OBJECT_TABLE=t.TABLE_NAME)
        AND NOT EXISTS(SELECT 1 FROM information_schema.REFERENTIAL_CONSTRAINTS r
          WHERE r.UNIQUE_CONSTRAINT_SCHEMA=t.TABLE_SCHEMA AND r.REFERENCED_TABLE_NAME=t.TABLE_NAME
            AND (r.DELETE_RULE IN ('CASCADE','SET NULL','SET DEFAULT')
              OR r.UPDATE_RULE IN ('CASCADE','SET NULL','SET DEFAULT'))))
     FROM information_schema.COLUMNS c JOIN information_schema.TABLES t
      ON t.TABLE_SCHEMA=c.TABLE_SCHEMA AND t.TABLE_NAME=c.TABLE_NAME
     WHERE c.TABLE_SCHEMA=DATABASE() AND c.TABLE_NAME='${table}' ORDER BY c.ORDINAL_POSITION`
      : `SELECT json_build_array(a.attname,format_type(a.atttypid,a.atttypmod),NOT a.attnotnull,a.atthasdef,
      EXISTS(SELECT 1 FROM pg_index i WHERE i.indrelid=c.oid AND i.indisprimary AND a.attnum=ANY(i.indkey)),
      a.attidentity<>'' OR a.attgenerated<>'',c.relkind IN ('r','p'),
      c.relkind='r' AND NOT c.relhassubclass AND NOT c.relispartition AND NOT c.relhasrules
        AND a.attgenerated='' AND NOT EXISTS(SELECT 1 FROM pg_trigger g WHERE g.tgrelid=c.oid AND NOT g.tgisinternal)
        AND NOT EXISTS(SELECT 1 FROM pg_constraint k WHERE k.confrelid=c.oid
          AND (k.confdeltype IN ('c','n','d') OR k.confupdtype IN ('c','n','d'))))
     FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
     WHERE n.nspname='public' AND c.relname='${table}' AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`;
    const data = parseTableRows(
      await this.sql(row, statement + ' LIMIT ' + (columnLimit + 1) + ';', name, true),
    );
    ensure(data.length, '表不存在或没有可见列，请刷新列表。', 404);
    ensure(data.length <= columnLimit, '表超过 128 列，请使用数据库客户端。', 413);
    const columns = data.map(([name, type, nullable, hasDefault, primary, generated, base]) => {
      columnRef(mysql, name);
      const editor = base && !generated ? editorFor(type) : {};
      return {
        name,
        type,
        nullable: !!nullable,
        hasDefault: !!hasDefault,
        primary: !!primary,
        generated: !!generated,
        ...editor,
      };
    });
    const count = columns.filter((c) => c.input).length;
    const canInsert =
      count > 0 &&
      count <= fieldLimit &&
      columns.every((c) => c.generated || c.input || c.nullable || c.hasDefault);
    const primary = columns.filter((c) => c.primary);
    const canLocate =
      primary.length === 1 &&
      !primary[0].nullable &&
      (mysql ? /^(?:int|bigint)(?: unsigned)?$/ : /^(?:integer|bigint)$/).test(primary[0].type) &&
      data.every((entry) => entry[6]);
    const canEdit =
      canLocate &&
      columns.length > 1 &&
      columns.length <= fieldLimit + 1 &&
      data.every((entry) => entry[7]) &&
      columns.every((c) => c.primary || (c.input && !c.generated));
    return { columns, canInsert, canEdit, canLocate };
  }
  async tablePage(row, name, table, offset, limit, schema, { primaryKey, order } = {}) {
    const mysql = row.engine === 'mysql',
      columns = schema.columns;
    const locating = primaryKey !== undefined;
    if (locating || order !== undefined) ensure(schema.canLocate, '此表不支持单列整数主键查找和排序。');
    if (locating) ensure(offset === 0, '按主键查找时请从第一页开始。');
    const sort = order === undefined ? 'desc' : one(order, ['asc', 'desc'], '主键排序');
    const direction = sort === 'asc' ? ' ASC' : ' DESC';
    const where = locating
      ? ' WHERE ' +
        primaryPredicate(
          mysql,
          columns.find((c) => c.primary),
          primaryKey,
        )
      : '';
    // Both clients return one JSON array per row. Convert numbers to text in SQL
    // so BIGINT and precise decimal values survive JavaScript and CSV export.
    const cells = columns.map((c) => sqlValue(mysql, c)).join(', ');
    const json = mysql ? 'JSON_ARRAY(' + cells + ')' : 'array_to_json(ARRAY[' + cells + '])';
    const primary = columns.filter((c) => c.primary).map((c) => c.name);
    const orderBy = primary.length
      ? ' ORDER BY ' + primary.map((k) => columnRef(mysql, k) + direction).join(', ')
      : '';
    const query =
      'SELECT ' +
      json +
      ' FROM ' +
      tableRef(mysql, table) +
      where +
      orderBy +
      ' LIMIT ' +
      (locating ? 2 : limit + 1) +
      ' OFFSET ' +
      offset +
      ';';
    const data = parseTableRows(await this.sql(row, query, name, true));
    const records = data.map((values) => {
      ensure(
        Array.isArray(values) && values.length === columns.length,
        '数据与列结构不匹配，请刷新重试。',
        409,
      );
      return Object.fromEntries(columns.map((c, i) => [c.name, values[i]]));
    });
    if (locating)
      ensure(
        !records.length || (records.length === 1 && records[0][primary[0]] === primaryKey),
        '主键无法唯一定位记录，请刷新表结构。',
        409,
      );
    const page = makePage(records, limit, offset, { ...schema, primary, order: sort, primaryKey });
    if (schema.canEdit) {
      page.versions = page.rows.map((record) => {
        try {
          return recordVersion(row, name, table, schema, record);
        } catch (e) {
          if (e instanceof Notice) return null;
          throw e;
        }
      });
    }
    return page;
  }
  async browse(row, p) {
    const kind = row.engine;
    if (kind === 'redis') {
      const action = one(p.action, ['get', 'set', 'delete', 'detail']);
      const k = text(p.key, 250, '键名');
      if (action === 'detail') return this.redisDetail(row, p.name, k);
      return this.redis(
        row,
        p.name,
        action === 'get'
          ? ['GET', k]
          : action === 'delete'
            ? ['DEL', k]
            : [
                'SET',
                k,
                text(p.value, 65536, '值', true),
                ...(p.ttl ? ['EX', String(number(p.ttl, 1, 31536000, '有效期'))] : []),
              ],
      );
    }
    const name = nameOf(p.name),
      table = fieldIdent(p.table);
    const offset = number(p.offset ?? 0, 0, 100000, '偏移量');
    const action = one(
      p.action ?? 'get',
      kind === 'mongo'
        ? ['get', 'page', 'insert']
        : ['get', 'columns', 'page', 'createTable', 'insert', 'updateRow', 'deleteRow'],
      '对象操作',
    );
    const limit = action === 'page' ? number(p.limit ?? 20, 1, 50, '每页行数') : 50;
    if (kind === 'mongo') {
      if (action === 'insert') {
        const value = text(p.value, 65536, 'JSON 文档');
        let doc;
        try {
          doc = JSON.parse(value, (_key, v, context) => {
            if (typeof v === 'number')
              ensure(
                Number.isFinite(v) && decimalParts(context.source) === decimalParts(String(v)),
                'JSON 数值无法无损写入，请改用字符串。',
              );
            return v;
          });
        } catch (e) {
          if (e instanceof Notice) throw e;
          throw new Notice('请填写有效的 JSON 文档。');
        }
        ensure(doc && typeof doc === 'object' && !Array.isArray(doc), '需要单个文档。');
        return this.mongo(row, 'return db.getSiblingDB(a.name).getCollection(a.table).insertOne(a.doc)', {
          name,
          table,
          doc,
        });
      }
      if (action === 'page') {
        ensure(p.primaryKey === undefined && p.order === undefined, '集合不支持整数主键查询。');
        const data = await this.mongo(
          row,
          'return db.getSiblingDB(a.name).getCollection(a.table).find({}).sort({_id:-1}).skip(a.offset).limit(a.limit).maxTimeMS(12000).toArray()',
          { name, table, offset, limit: limit + 1 },
        );
        const keys = new Set();
        for (const doc of data.slice(0, limit))
          for (const key of Object.keys(doc)) {
            keys.add(key);
            ensure(
              keys.size <= columnLimit && key.length <= 256,
              '本页字段过多或字段名过长，请缩小范围或使用数据库客户端。',
              413,
            );
          }
        return makePage(data, limit, offset, {
          columns: [...keys].map((name) => ({ name })),
          primary: ['_id'],
        });
      }
      return this.mongo(
        row,
        'return db.getSiblingDB(a.name).getCollection(a.table).find({}).skip(a.offset).limit(50).toArray()',
        { name, table, offset },
      );
    }
    one(kind, ['mysql', 'postgres'], '数据库类型');
    if (action === 'createTable') {
      await this.sql(row, createStatement(kind === 'mysql', table, p.columns), name, true);
      return { table };
    }
    if (action !== 'get') {
      const schema = await this.tableSchema(row, name, table);
      if (action === 'columns') return schema;
      if (action === 'page') return this.tablePage(row, name, table, offset, limit, schema, p);
      if (action === 'updateRow' || action === 'deleteRow') {
        const statement = mutationStatement(row, name, table, schema, action, p);
        const affected = await this.sql(row, statement, name, true);
        ensure(affected === '1', rowConflict, 409);
        return action === 'deleteRow' ? { deleted: 1 } : { updated: 1 };
      }
      await this.sql(row, insertStatement(kind === 'mysql', table, schema, p.values), name, true);
      return { inserted: 1 };
    }
    if (kind === 'postgres')
      return rows(
        await this.sql(
          row,
          'SELECT row_to_json(t) FROM (SELECT * FROM ' +
            sqlName(table) +
            ' LIMIT 50 OFFSET ' +
            offset +
            ') t;',
          name,
        ),
      ).map((s) => JSON.parse(s));
    const headers = rows(await this.sql(row, 'SHOW COLUMNS FROM ' + tickName(table) + ';', name)).map(
      (x) => x.split('\t')[0],
    );
    return rows(
      await this.sql(row, 'SELECT * FROM ' + tickName(table) + ' LIMIT 50 OFFSET ' + offset + ';', name),
    ).map((line) => Object.fromEntries(line.split('\t').map((v, i) => [headers[i], v])));
  }
  async dump(row, p) {
    const name = row.engine === 'redis' ? String(number(p.name, 0, 15, '逻辑库')) : nameOf(p.name);
    const options = { cap: MAX_BYTES, binary: true, timeout: 180000 };
    if (row.engine === 'mysql')
      return this.exec(
        row,
        [
          'mysqldump',
          '--defaults-extra-file=/run/mypanel/client.cnf',
          '--single-transaction',
          '--quick',
          '--no-tablespaces',
          '--set-gtid-purged=OFF',
          name,
        ],
        null,
        options,
      );
    if (row.engine === 'postgres')
      return this.exec(
        row,
        ['pg_dump', '-U', 'postgres', '--no-owner', '--no-acl', '--format=custom', name],
        null,
        options,
      );
    if (row.engine === 'mongo')
      return this.exec(
        row,
        [
          'mongodump',
          '--config=/run/mypanel/mongo.yml',
          '--username=root',
          '--authenticationDatabase=admin',
          '--db=' + name,
          '--archive',
          '--gzip',
        ],
        null,
        options,
      );
    // Keep binary Redis values and key types intact. The export is a cursor walk, not a blocking KEYS operation.
    const script =
      "local r=redis.call('SCAN',ARGV[1],'COUNT',40);local l={};local function hex(s) return (s:gsub('.',function(c) return string.format('%02x',string.byte(c)) end)) end;for _,k in ipairs(r[2]) do local v=redis.call('DUMP',k);if v then if #v>1048576 then return redis.error_reply('Value too large') end;table.insert(l,{hex(k),redis.call('PTTL',k),hex(v)}) end end;return {r[1],l}";
    const all = new Map();
    let cursor = '0',
      size = 0;
    do {
      // A single batch may contain several 1 MiB values, hex-encoded on the wire.
      const result = await this.redis(row, name, ['EVAL', script, '0', cursor], {
        cap: MAX_BYTES + 1024, // Allow for the cursor and JSON envelope.
      });
      cursor = result[0];
      for (const entry of result[1]) {
        all.set(entry[0], entry);
        size += entry[2].length;
      }
      ensure(size < MAX_BYTES - 2048 && all.size < 20000, 'Redis 导出超出限额。');
    } while (cursor !== '0');
    return Buffer.from(JSON.stringify([...all.values()]));
  }
  async restore(row, b, p) {
    ensure(b.engine === row.engine, '备份类型不匹配。');
    const data = readBackup(join(this.backups, key(b.id)), b);
    const options = { timeout: 185000, cap: 4194304 };
    if (row.engine === 'redis') {
      const name = String(number(p.name, 0, 15, '逻辑库'));
      const records = redisRecords(data);
      ensure((await this.redis(row, name, ['DBSIZE'])) === 0, '目标逻辑库必须为空。');
      const script =
        "local function unhex(s) return (s:gsub('..',function(c) return string.char(tonumber(c,16)) end)) end;return redis.call('RESTORE',unhex(ARGV[1]),ARGV[2],unhex(ARGV[3]))";
      for (const [k, ttl, value] of records) {
        // RESTORE treats 0 as permanent. Only PTTL -1 denotes a persistent key.
        const expires = ttl === -1 ? 0 : Math.max(1, ttl);
        await this.redis(row, name, ['EVAL', script, '0', k, String(expires), value]);
      }
      return { name };
    }
    const name = nameOf(p.name);
    ensure(!(await this.list(row)).includes(name), '为避免覆盖数据，请填写尚未使用的新库名。');
    if (row.engine === 'mongo') {
      const source = nameOf(b.name) + '.*';
      await this.exec(
        row,
        [
          'mongorestore',
          '--config=/run/mypanel/mongo.yml',
          '--username=root',
          '--authenticationDatabase=admin',
          '--archive',
          '--gzip',
          '--stopOnError',
          '--nsInclude=' + source,
          '--nsFrom=' + source,
          '--nsTo=' + name + '.*',
        ],
        data,
        options,
      );
      ensure((await this.list(row)).includes(name), '未找到恢复后的目标数据库，请核对源库名和备份内容。', 422);
    } else {
      await this.create(row, { name });
      if (row.engine === 'mysql')
        await this.exec(
          row,
          ['mysql', '--defaults-extra-file=/run/mypanel/client.cnf', '--binary-mode', name],
          data,
          options,
        );
      else
        await this.exec(
          row,
          [
            'pg_restore',
            '-U',
            'postgres',
            '--no-owner',
            '--no-acl',
            '--exit-on-error',
            '--single-transaction',
            '-d',
            name,
          ],
          data,
          options,
        );
    }
    return { name };
  }
  saveBackup(row, name, buf) {
    ensure(buf.length && buf.length <= MAX_BYTES, '备份为空或超出 64 MiB。');
    const b = {
      id: id(),
      instance: row.id,
      engine: row.engine,
      source: row.name,
      name,
      created: Date.now(),
      size: buf.length,
      sha: digest(buf),
    };
    const backups = this.backupList();
    saveBundle(join(this.backups, b.id), buf, () => this.store.set('backups', [b, ...backups]));
    return b;
  }
  async handle(op, p) {
    if (op === 'install') return this.install(p);
    if (op === 'list') {
      const list = this.databases(),
        containers = await this.engine.containers();
      return {
        rows: list.map((r) => ({
          ...r,
          state: containers.find((c) => c.id === r.container)?.state || 'missing',
        })),
        others: containers.filter(
          (c) =>
            !list.find((r) => r.container === c.id) &&
            /(?:^|\/)(?:mysql|mariadb|redis|postgres|mongo)(?::|@|$)/.test(c.image),
        ),
      };
    }
    if (op === 'backups') return this.backupList().filter((b) => !p.engine || b.engine === p.engine);
    if (['download', 'deleteBackup'].includes(op)) {
      const backups = this.backupList(),
        b = record(backups, p.backup),
        path = join(this.backups, b.id);
      if (op === 'download') {
        if (p.offset !== undefined) return partOf(path, b.size, p.offset);
        ensure(b.size <= 4194304, '请使用分片下载。');
        return { ...b, data: readBackup(path, b).toString('base64') };
      }
      this.store.set(
        'backups',
        backups.filter((x) => x !== b),
      );
      fs.rmSync(path, { force: true });
      return {};
    }
    const list = this.databases(),
      row = record(list, p.id);
    const attached = this.store.get('applications').filter((x) => x.mysql === row.id);
    if (op === 'drop')
      ensure(!attached.some((x) => x.database === p.name), '该库正在被应用使用，请先处理依赖。');
    if (['userRemove', 'userPassword'].includes(op))
      ensure(!attached.some((x) => x.username === p.user), '应用专用用户由面板维护。');
    if (op === 'remove') {
      ensure(!attached.length, '仍有应用依赖此数据库实例。');
      const c = (await this.engine.containers()).find((x) => x.id === row.container);
      if (c) {
        ensure(!['running', 'paused', 'restarting'].includes(c.state), '请先停止实例。');
        await this.engine.cmd(['rm', row.container]);
      }
      this.store.set(
        'databases',
        list.filter((r) => r !== row),
      );
      return { volume: row.volume };
    }
    if (op === 'sync') return this.list(row);
    if (op === 'catalog') return this.catalog(row);
    if (op === 'userPassword') return this.changeUserPassword(row, p);
    if (op === 'describe') {
      const name = row.engine === 'redis' ? String(number(p.name, 0, 15)) : nameOf(p.name);
      ensure(
        (await this.list(row)).some((v) => (typeof v === 'string' ? v : v.name) === name),
        '数据库已不存在。',
      );
      return this.metadata(row, name, p.description);
    }
    if (row.engine !== 'redis' && ['create', 'drop', 'restore'].includes(op))
      checkDbIndex(this.store, 'dbmeta');
    if (op === 'create') {
      const description = text(p.description || '', 180, '描述', true);
      const result = await this.create(row, p);
      return this.metadata(row, result.name, description, true);
    }
    if (op === 'drop') {
      const result = await this.drop(row, p);
      this.store.set(
        'dbmeta',
        this.store.get('dbmeta').filter((x) => x.instance !== row.id || x.name !== p.name),
      );
      return result;
    }
    if (['users', 'userAdd', 'userRemove'].includes(op)) return this.user(row, op, p);
    if (op === 'inspect') return this.inspect(row, p);
    if (op === 'browse') return this.browse(row, p);
    if (op === 'backup') return this.saveBackup(row, String(p.name), await this.dump(row, p));
    if (op === 'import') {
      const name = row.engine === 'redis' ? String(number(p.name, 0, 15)) : nameOf(p.name);
      const data = p.ref
        ? this.engine.bundles.take(p, 'backup')
        : Buffer.from(text(p.data, 5600000, '备份文件'), 'base64');
      ensure(data.length <= MAX_BYTES && data.length > 0, '备份文件上限为 64 MiB。');
      if (row.engine === 'redis') redisRecords(data);
      return this.saveBackup(row, name, data);
    }
    if (op === 'restore') {
      const result = await this.restore(row, record(this.backupList(), p.backup), p);
      if (row.engine !== 'redis') this.metadata(row, result.name, '从备份恢复', true);
      return result;
    }
    throw new Notice('数据库操作无效。');
  }
}
