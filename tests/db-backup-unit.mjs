// Local backup files and an in-memory command log. No Docker daemon required.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Store, id, run } from '../lib/base.mjs';
import { saveBundle } from '../lib/bundles.mjs';
import { Databases } from '../lib/databases.mjs';

function fixture(t, engine = 'redis') {
  const root = fs.mkdtempSync(join(tmpdir(), 'mypanel-db-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const row = { id: id(), engine, name: 'fixture', container: 'a'.repeat(64) };
  const store = new Store(join(root, 'state'));
  store.set('databases', [row]);
  const db = new Databases({ root, store });
  const call = (op, input) => db.handle(op, { id: row.id, ...input });
  return { row, db, call };
}
const encode = (records) => Buffer.from(JSON.stringify(records));
const redisFile = (records) => ({ name: '0', data: encode(records).toString('base64') });
const badRedisFile = { status: 400, message: /Redis 备份格式错误/ };

test('Redis import rejects duplicate keys, non-string hex, invalid TTL and oversized values', async (t) => {
  const { call, db } = fixture(t);
  for (const records of [
    [['61', -1, '00'], ['61', 50, 'ff']],
    [[12, -1, '00']],
    [['61', -1, ['00']]],
    [['61', -2, '00']],
    [['61', -1, 'ff'.repeat(1048577)]],
  ]) {
    await assert.rejects(call('import', redisFile(records)), badRedisFile);
  }
  assert.deepEqual(db.backupList(), []);
  assert.deepEqual(fs.readdirSync(db.backups), []);
});

test('Redis restore checks previously imported files before issuing any writes', async (t) => {
  const { db, row, call } = fixture(t);
  const records = [['61', -1, '00'], ['61', 50, 'ff']];
  const backup = db.saveBackup(row, '0', encode(records));
  const writes = [];
  db.redis = async (_row, _name, args) => {
    if (args[0] === 'DBSIZE') return 0;
    writes.push(args);
    if (writes.length > 1) throw Error('BUSYKEY');
  };
  await assert.rejects(call('restore', { backup: backup.id, name: '1' }), badRedisFile);
  assert.deepEqual(writes, []);
  assert.deepEqual(fs.readFileSync(join(db.backups, backup.id)), encode(records));
});

test('Redis import preserves empty databases, empty keys, binary bytes and TTLs', async (t) => {
  const { db, call } = fixture(t);
  for (const records of [[], [['', -1, '00ff'], ['6100ff', 0, 'ab'], ['62', 15, 'ff'.repeat(1048576)]]]) {
    const backup = await call('import', redisFile(records));
    assert.deepEqual(fs.readFileSync(join(db.backups, backup.id)), encode(records));
  }
});

test('Redis backup and restore distinguish zero remaining milliseconds from a persistent key', async (t) => {
  const { db, call } = fixture(t);
  const records = [['61', -1, '00ff'], ['62', 0, 'aa'], ['63', 15, 'bb']];
  const writes = [];
  db.redis = async (_row, name, args) => {
    if (name === '0') return ['0', records];
    if (args[0] === 'DBSIZE') return 0;
    writes.push(args.slice(3));
  };
  const backup = await call('backup', { name: '0' });
  assert.deepEqual(fs.readFileSync(join(db.backups, backup.id)), encode(records));
  assert.deepEqual(await call('restore', { backup: backup.id, name: '1' }), { name: '1' });
  assert.deepEqual(writes, [['61', '0', '00ff'], ['62', '1', 'aa'], ['63', '15', 'bb']]);
});

test('Redis export accepts a scan batch over 4 MiB without increasing normal read limits', async (t) => {
  const { db, row } = fixture(t);
  // Exercise the actual subprocess output limit with three 768 KiB DUMP payloads.
  const output = `const value = 'ff'.repeat(768 * 1024);
    process.stdout.write(JSON.stringify(['0', ['61', '62', '63'].map(k => [k, -1, value])]))`;
  db.engine.cmd = async (_args, options) => run(process.execPath, ['-e', output], options);
  const data = JSON.parse((await db.dump(row, { name: '0' })).toString());
  assert.deepEqual(data.map(([k]) => k), ['61', '62', '63']);
  assert.ok(data.every(([, , value]) => value.length === 2 * 768 * 1024));
  await assert.rejects(db.redis(row, '0', ['GET', 'sample']), { status: 413 });
});

test('Full backup downloads reject truncated and same-length corrupted files', async (t) => {
  const { row, db, call } = fixture(t, 'mysql');
  const bytes = Buffer.from('SELECT 1;\n');
  const entry = db.saveBackup(row, 'catalog', bytes);
  const params = { backup: entry.id };
  const data = bytes.toString('base64');
  assert.deepEqual(await call('download', params), { ...entry, data });
  assert.deepEqual(await call('download', { ...params, offset: 0 }), { data, offset: entry.size });
  for (const changed of [bytes.subarray(0, 3), Buffer.from('SELECT 2;\n')]) {
    fs.writeFileSync(join(db.backups, entry.id), changed);
    await assert.rejects(call('download', params), /备份文件已改变|备份摘要不匹配/);
    await assert.rejects(call('restore', { ...params, name: 'copy' }), /备份文件已改变|备份摘要不匹配/);
  }
  assert.deepEqual(db.backupList(), [entry]);
});

test('A broken backup index cannot leave a new unlisted file', (t) => {
  const { db, row } = fixture(t, 'mysql');
  const index = db.store.file('backups');
  fs.writeFileSync(index, '[');
  assert.throws(() => db.saveBackup(row, 'catalog', Buffer.from('new')), { status: 503 });
  assert.equal(fs.readFileSync(index, 'utf8'), '[');
  assert.deepEqual(fs.readdirSync(db.backups), []);
});

test('A failed backup index write preserves the previous backup and the original error', (t) => {
  const { db, row } = fixture(t, 'mysql');
  const previous = db.saveBackup(row, 'catalog', Buffer.from('old'));
  const failure = Object.assign(Error('disk full'), { code: 'ENOSPC' });
  db.store.set = () => {
    throw failure;
  };
  assert.throws(() => db.saveBackup(row, 'catalog', Buffer.from('new')), (e) => e === failure);
  assert.deepEqual(db.backupList(), [previous]);
  assert.deepEqual(fs.readdirSync(db.backups), [previous.id]);
  assert.equal(fs.readFileSync(join(db.backups, previous.id), 'utf8'), 'old');
});

test('A backup index collision never overwrites or cleans up an existing file', (t) => {
  const { db } = fixture(t);
  const file = join(db.backups, id());
  fs.writeFileSync(file, 'existing');
  assert.throws(() => saveBundle(file, Buffer.from('new'), () => assert.fail()), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing');
});

test('MongoDB restore selects only the source database and renames its collections', async (t) => {
  const { db, row, call } = fixture(t, 'mongo');
  const backup = db.saveBackup(row, 'original', Buffer.from('archive'));
  const names = [];
  db.list = async () => names;
  db.exec = async (_row, args) => {
    assert.ok(args.includes('--nsInclude=original.*'));
    assert.ok(args.includes('--nsFrom=original.*'));
    assert.ok(args.includes('--nsTo=verified.*'));
    names.push('verified');
  };
  assert.deepEqual(await call('restore', { name: 'verified', backup: backup.id }), { name: 'verified' });
  assert.deepEqual(db.store.get('dbmeta').map((x) => x.name), ['verified']);
});

test('MongoDB restore rejects a successful command with no matching collections', async (t) => {
  const { db, row, call } = fixture(t, 'mongo');
  const backup = db.saveBackup(row, 'incorrect', Buffer.from('archive'));
  db.list = async () => ['existing'];
  db.exec = async () => '';
  await assert.rejects(call('restore', { name: 'intended', backup: backup.id }), { status: 422 });
  assert.deepEqual(db.store.get('dbmeta'), []);
});

test('A failed backup file removal keeps its index entry downloadable for retry', async (t) => {
  const { db, row, call } = fixture(t, 'mysql');
  const buf = Buffer.from('SELECT 1;\n');
  const target = db.saveBackup(row, 'catalog', buf);
  const other = db.saveBackup(row, 'second', Buffer.from('SELECT 2;\n'));
  const saved = [other, target];
  const args = { backup: target.id };
  const file = join(db.backups, target.id);
  const failure = Object.assign(Error('read-only volume'), { code: 'EROFS' });
  const remove = fs.rmSync;
  const fault = t.mock.method(fs, 'rmSync', (path, opts) => {
    if (path === file) throw failure;
    return remove(path, opts);
  });
  await assert.rejects(call('deleteBackup', args), (err) => err === failure);
  fault.mock.restore();
  assert.deepEqual(db.backupList(), saved);
  assert.equal((await call('download', args)).data, buf.toString('base64'));
  const index = t.mock.method(db.store, 'set', () => { throw failure; });
  await assert.rejects(call('deleteBackup', args), (err) => err === failure);
  index.mock.restore();
  assert.deepEqual(db.backupList(), saved);
  assert.deepEqual(fs.readFileSync(file), buf);
  await call('deleteBackup', args);
  assert.deepEqual(db.backupList(), [other]);
  assert.deepEqual(fs.readdirSync(db.backups), [other.id]);
});
