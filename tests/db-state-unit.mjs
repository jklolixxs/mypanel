// Real temporary state files, with database mutations recorded locally.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Store, id } from '../lib/base.mjs';
import { Databases } from '../lib/databases.mjs';

function fixture(t, engine) {
  const root = fs.mkdtempSync(join(tmpdir(), 'mypanel-db-index-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const row = { id: id(), engine, name: 'fixture', container: 'a'.repeat(64) };
  const store = new Store(join(root, 'state'));
  store.set('databases', [row]);
  const db = new Databases({ root, store });
  db.list = async () => ['catalog'];
  const call = (op, input) => db.handle(op, { id: row.id, ...input });
  return { db, row, store, call };
}

test('PostgreSQL grant index read failures stop role creation before COMMIT', async (t) => {
  const { db, row, store, call } = fixture(t, 'postgres');
  const user = { user: 'reader', name: 'catalog', password: id() };
  const other = { instance: id(), user: 'other', database: 'books' };
  let writes = 0, simulateUpdate = false;
  db.sql = async (_row, sql, name) => {
    writes++;
    assert.equal(name, 'catalog');
    assert.ok(sql.includes('CREATE ROLE') && sql.includes('GRANT CONNECT') && sql.includes('COMMIT;'));
    if (simulateUpdate) store.set('dbgrants', [other]);
  };
  for (const broken of ['[', '{}', '[null]']) {
    fs.writeFileSync(store.file('dbgrants'), broken);
    await assert.rejects(call('userAdd', user), { status: 503 });
    assert.equal(writes, 0);
    assert.equal(fs.readFileSync(store.file('dbgrants'), 'utf8'), broken);
  }
  store.set('dbgrants', []);
  simulateUpdate = true;
  await call('userAdd', user);
  assert.equal(writes, 1);
  assert.deepEqual(store.get('dbgrants'), [{ instance: row.id, user: 'reader', database: 'catalog' }, other]);
});

for (const op of ['create', 'drop', 'restore']) {
  test('Database metadata read failures prevent ' + op + ' before any engine writes', async (t) => {
    const { db, row, store, call } = fixture(t, 'mysql');
    const params = { name: op === 'drop' ? 'catalog' : 'newdb' };
    if (op === 'restore') params.backup = db.saveBackup(row, 'catalog', Buffer.from('SELECT 1;')).id;
    const old = { instance: row.id, name: 'catalog' };
    const other = { instance: id(), name: 'other' };
    let writes = 0, simulateUpdate = false;
    db.sql = db.exec = async () => {
      writes++;
      if (simulateUpdate) store.set('dbmeta', [old, other]);
    };
    for (const broken of ['[', '{}', '[null]']) {
      fs.writeFileSync(store.file('dbmeta'), broken);
      await assert.rejects(call(op, params), { status: 503 });
      assert.equal(writes, 0);
      assert.equal(fs.readFileSync(store.file('dbmeta'), 'utf8'), broken);
    }
    store.set('dbmeta', [old]);
    simulateUpdate = true;
    await call(op, params);
    assert.equal(writes, op === 'restore' ? 2 : 1);
    const meta = store.get('dbmeta');
    if (op === 'drop') assert.deepEqual(meta, [other]);
    else {
      assert.equal(meta[0].name, 'newdb');
      assert.deepEqual(meta.slice(1), [old, other]);
    }
  });
}

test('Redis restore does not depend on the database metadata index', async (t) => {
  const { db, row, store, call } = fixture(t, 'redis');
  const backup = db.saveBackup(row, '0', Buffer.from('[]'));
  db.redis = async () => 0;
  fs.writeFileSync(store.file('dbmeta'), '[');
  assert.deepEqual(await call('restore', { name: '1', backup: backup.id }), { name: '1' });
});
