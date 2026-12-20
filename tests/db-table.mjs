// Disposable mypanel-lab only. Reuse running lab containers without opening
// the installed worker's upload directory or modifying its metadata files.
import assert from 'node:assert/strict';
import { hostname } from 'node:os';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { Docker } from '../lib/docker.mjs';

const names = { mysql: 'panel-mysql', postgres: 'panel-postgres', mongo: 'panel-mongo', redis: 'demo-redis' };
const columns = [
  { name: 'title', type: 'varchar' },
  { name: 'note', type: 'text', nullable: true },
  { name: 'quantity', type: 'integer' },
  { name: 'price', type: 'decimal' },
  { name: 'available', type: 'boolean' },
  { name: 'sale_date', type: 'date' },
];
async function check(docker, row) {
  const suffix = randomBytes(12).toString('hex'),
    engine = row.engine;
  const name = engine === 'redis' ? '15' : 'mpdata' + suffix;
  const db = (op, p = {}) => docker.handle('db.' + op, { id: row.id, name, ...p });
  const table = 'records';
  const browse = (action, p = {}) => db('browse', { table, action, ...p });
  if (engine === 'redis') {
    const key = 'mp:sample:' + suffix,
      value = '商品\n新批次\t42';
    assert.equal(await docker.db.redis(row, name, ['SET', key, value, 'EX', '300', 'NX']), 'OK');
    try {
      const details = await browse('detail', { key });
      assert.ok(
        details.type === 'string' && details.value === value && details.size === Buffer.byteLength(value),
      );
      assert.ok(details.ttl > 0 && details.ttl <= 300 && !details.truncated);
      assert.ok((await browse('get', { key })) === value);
    } finally {
      if ((await browse('get', { key })) === value) await browse('delete', { key });
    }
    assert.ok((await browse('detail', { key })).type === 'none');
    return;
  }
  assert.ok(!(await db('sync')).includes(name));
  await db('create');
  try {
    if (engine === 'mongo') {
      for (const doc of [
        { _id: 1, title: 'first', quantity: 2 },
        { _id: 2, title: 'second', tags: ['春季'] },
        { _id: 3, title: 'third', memo: null },
      ]) {
        await browse('insert', { value: JSON.stringify(doc) });
      }
      const data = await browse('page', { limit: 2 });
      assert.ok(data.more && data.rows.length === 2 && data.rows[0]._id === 3 && data.rows[1]._id === 2);
      assert.ok(data.columns.some((c) => c.name === 'memo') && data.columns.some((c) => c.name === 'tags'));
      const last = await browse('page', { limit: 2, offset: 2 });
      assert.ok(!last.more && last.rows.length === 1 && last.rows[0].title === 'first');
      return;
    }
    await browse('createTable', { columns });
    assert.ok((await db('inspect')).includes(table));
    const schema = await browse('columns');
    assert.ok(schema.canInsert && schema.columns[0].primary && schema.columns[0].generated);
    assert.deepEqual(
      schema.columns.slice(1).map((c) => c.input),
      columns.map((c) => c.type),
    );
    const note = "中文 🧺\tA\r\nO'Brien · \\sample  ";
    const item = {
      title: 'sample',
      quantity: '-12',
      price: '9999999999999999.90',
      available: true,
      sale_date: '2024-02-29',
    };
    for (const memo of [null, '', note])
      assert.equal((await browse('insert', { values: { ...item, note: memo } })).inserted, 1);
    await assert.rejects(
      () => browse('insert', { values: { ...item, sale_date: '2025-02-29' } }),
      (e) => e.status === 400,
    );
    const first = await browse('page', { limit: 2 });
    assert.ok(first.more && first.rows.length === 2 && first.rows[0].id === '3' && first.rows[1].id === '2');
    assert.ok(first.canLocate && first.order === 'desc');
    const oldest = await browse('page', { limit: 1, order: 'asc' });
    const next = await browse('page', { limit: 1, order: 'asc', offset: 1 });
    assert.ok(oldest.more && oldest.rows[0].id === '1' && next.more && next.rows[0].id === '2');
    const found = await browse('page', { primaryKey: '3', order: 'asc', limit: 1 });
    assert.ok(!found.more && found.rows.length === 1 && found.rows[0].id === '3');
    assert.equal(found.versions[0], first.versions[0]);
    const absent = await browse('page', { primaryKey: '0' });
    assert.ok(!absent.more && absent.rows.length === 0 && absent.primaryKey === '0');
    assert.ok(first.rows[0].note === note && first.rows[1].note === '');
    assert.ok(first.rows[0].price === item.price && first.rows[0].quantity === item.quantity);
    assert.ok(
      first.rows[0].sale_date === item.sale_date &&
        first.rows[0].available === (engine === 'mysql' ? '1' : 'true'),
    );
    const last = await browse('page', { offset: 2, limit: 2 });
    assert.ok(!last.more && last.rows.length === 1 && last.rows[0].note === null);
    assert.ok((await browse('get')).some((r) => r.title === 'sample'));

    assert.ok(first.canEdit && first.versions.every((v) => /^[a-f0-9]{64}$/.test(v)));
    const snapshot = (page, i = 0) => ({ original: page.rows[i], version: page.versions[i] });
    const current = () => browse('page', { limit: 10 });
    const old = snapshot(found);
    const changes = { title: 'Sample', available: false, price: '18.90', quantity: '0' };
    const conflict = (e) => e.status === 409;
    const invalid = (e) => e.status === 400;
    await assert.rejects(browse('updateRow', { ...old, values: { id: '4' } }), invalid);
    await assert.rejects(browse('deleteRow', { ...old, confirm: '2' }), invalid);
    assert.equal((await browse('updateRow', { ...old, values: { title: 'Sample' } })).updated, 1);
    // A case-only change in a non-key column also invalidates the original snapshot.
    await assert.rejects(browse('updateRow', { ...old, values: { quantity: '77' } }), conflict);
    await assert.rejects(browse('deleteRow', { ...old, confirm: '3' }), conflict);
    let page = await current();
    assert.ok(page.rows[0].title === 'Sample' && page.rows[0].quantity === item.quantity);
    assert.equal((await browse('updateRow', { ...snapshot(page), values: changes })).updated, 1);
    page = await current();
    assert.ok(page.rows[0].price === '18.90' && page.rows[0].quantity === '0' && page.rows[0].note === note);
    assert.ok(page.rows[0].available === (engine === 'mysql' ? '0' : 'false'));
    assert.ok(page.rows[1].title === 'sample' && page.rows[2].title === 'sample');
    await browse('updateRow', { ...snapshot(page, 1), values: { note: null } });
    await browse('updateRow', { ...snapshot(page, 2), values: { note: '' } });
    await assert.rejects(browse('deleteRow', { ...snapshot(page, 1), confirm: '2' }), conflict);
    const latest = await current();
    assert.ok(latest.rows[1].note === null && latest.rows[2].note === '');
    const removal = { ...snapshot(await browse('page', { primaryKey: '3' })), confirm: '3' };
    assert.equal((await browse('deleteRow', removal)).deleted, 1);
    assert.equal((await browse('page', { primaryKey: '3' })).rows.length, 0);
    await assert.rejects(browse('deleteRow', removal), conflict);
    const remaining = await current();
    assert.deepEqual(
      remaining.rows.map((r) => r.id),
      ['2', '1'],
    );
    await docker.db.sql(
      row,
      'CREATE TABLE unkeyed (title varchar(40));\n' +
        'CREATE TABLE grouped (a integer, b integer, title varchar(40), PRIMARY KEY (a,b));\n' +
        'CREATE TABLE custom_key (sku integer PRIMARY KEY, title varchar(40));\n' +
        'CREATE TABLE large_keys (sku bigint PRIMARY KEY, title varchar(40));\n' +
        "INSERT INTO large_keys VALUES (-9223372036854775808,'min'),(9007199254740992,'first')," +
        "(9007199254740993,'second'),(9223372036854775807,'max');\n" +
        'CREATE TABLE complex (id integer PRIMARY KEY, extra json);',
      name,
    );
    await browse('insert', { table: 'custom_key', values: { sku: '-20', title: 'memo' } });
    const custom = await browse('page', { table: 'custom_key', primaryKey: '-20' });
    assert.ok(custom.canEdit && custom.primary[0] === 'sku');
    await browse('updateRow', { table: 'custom_key', ...snapshot(custom), values: { title: 'renamed' } });
    assert.ok((await browse('page', { table: 'custom_key' })).rows[0].title === 'renamed');
    await docker.db.sql(
      row,
      'CREATE TABLE child_items (sku integer, FOREIGN KEY (sku) REFERENCES custom_key(sku) ON UPDATE CASCADE);',
      name,
    );
    for (const other of ['unkeyed', 'grouped', 'complex', 'custom_key']) {
      assert.equal((await browse('columns', { table: other })).canEdit, false);
      await assert.rejects(browse('deleteRow', { table: other, ...removal }), invalid);
    }
    for (const other of ['unkeyed', 'grouped']) {
      await assert.rejects(browse('page', { table: other, primaryKey: '1' }), invalid);
      await assert.rejects(browse('page', { table: other, order: 'asc' }), invalid);
    }
    assert.ok((await browse('page', { table: 'custom_key', primaryKey: '-20' })).canLocate);
    for (const [primaryKey, title] of [
      ['-9223372036854775808', 'min'],
      ['9007199254740992', 'first'],
      ['9007199254740993', 'second'],
      ['9223372036854775807', 'max'],
    ]) {
      const hit = await browse('page', { table: 'large_keys', primaryKey });
      assert.ok(hit.rows.length === 1 && hit.rows[0].sku === primaryKey && hit.rows[0].title === title);
    }
    if (engine === 'mysql') {
      await docker.db.sql(
        row,
        'CREATE TABLE unsigned_keys (sku bigint unsigned PRIMARY KEY, title varchar(40));\n' +
          "INSERT INTO unsigned_keys VALUES (18446744073709551615,'top');",
        name,
      );
      const primaryKey = '18446744073709551615';
      const top = await browse('page', { table: 'unsigned_keys', primaryKey });
      assert.ok(top.rows.length === 1 && top.rows[0].sku === primaryKey);
      await assert.rejects(browse('page', { table: 'unsigned_keys', primaryKey: '-1' }), invalid);
    }
    console.log(
      'PASS ' + engine + ' indexed exact lookup, BIGINT precision, ascending and descending paging',
    );
    console.log(
      'PASS ' + engine + ' atomic single-row edits, stale writes, confirmed deletion and read-only tables',
    );
  } finally {
    await db('drop');
  }
  assert.ok(!(await db('sync')).includes(name));
}
async function main() {
  assert.ok(
    process.platform === 'linux' && hostname() === 'mypanel-lab' && process.getuid() === 0,
    'Lab only',
  );
  const mode = process.argv[2] || 'sql';
  const list = mode === 'all' ? Object.keys(names) : mode === 'sql' ? ['mysql', 'postgres'] : [mode];
  assert.ok(list.every((k) => Object.hasOwn(names, k)));
  const installed = JSON.parse(readFileSync('/opt/mypanel/private/docker/state/databases.json', 'utf8'));
  const dir = mkdtempSync('/tmp/mypanel-tables-');
  let docker;
  try {
    docker = new Docker(dir);
    const active = new Set(
      (await docker.containers()).filter((c) => c.state === 'running' && c.role === 'db').map((c) => c.id),
    );
    for (const engine of list) {
      const candidates = installed.filter((c) => c.engine === engine && active.has(c.container));
      const row =
        candidates.find((c) => c.name === names[engine]) || (candidates.length === 1 ? candidates[0] : null);
      assert.ok(row, 'Managed lab fixture missing');
      const { container, id, name } = row;
      const ref = { container, id, name, engine };
      docker.store.set('databases', [ref]);
      await check(docker, ref);
      console.log('PASS ' + engine + ' managed data, paging or key metadata and cleanup');
    }
  } finally {
    docker?.bundles.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((e) => {
  const where = e.stack?.match(/db-table\.mjs:\d+/)?.[0] || 'preflight';
  console.error('FAIL ' + where + (Number.isInteger(e.status) ? ' status ' + e.status : ''));
  process.exitCode = 1;
});
