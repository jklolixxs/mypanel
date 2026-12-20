// No filesystem state, network, Docker daemon or browser required.
import assert from 'node:assert/strict';
import { Databases } from '../lib/databases.mjs';
import { isRead } from '../lib/manage.mjs';
import { pageCsv } from '../ui/database.js';

const printable = (s) => console.log('PASS ' + s);
const encoded = (value) => Buffer.from(value, 'utf8').toString('hex');
const row = { container: '1'.repeat(64) },
  base = { name: 'catalog', table: 'products' };
const editor = Object.create(Databases.prototype);
const browse = (engine, action, p = {}) => editor.browse({ engine, ...row }, { ...base, action, ...p });
const reject = (p) => assert.rejects(p, (e) => e.status === 400);
const lineData = (entries) => entries.map((e) => JSON.stringify(e)).join('\n');
const columns = [
  { name: 'title', type: 'varchar' },
  { name: 'note', type: 'text', nullable: true },
  { name: 'quantity', type: 'integer' },
  { name: 'price', type: 'decimal' },
  { name: 'available', type: 'boolean' },
  { name: 'sale_date', type: 'date' },
];
const item = {
  title: '商品 A',
  note: "样品\t🍎\nO'Brien · \\6 ",
  quantity: '-512',
  price: '9999999999999999.95',
  available: true,
  sale_date: '2024-02-29',
};
for (const action of [
  'get',
  'page',
  'columns',
  'detail',
  'set',
  'delete',
  'insert',
  'createTable',
  'updateRow',
  'deleteRow',
]) {
  assert.equal(isRead('docker.db.browse', { action }), ['get', 'page', 'columns', 'detail'].includes(action));
}
printable('read and write operation classification');
for (const engine of ['mysql', 'postgres']) {
  const mysql = engine === 'mysql',
    calls = [];
  const schema = [
    ['id', 'bigint', false, false, true, true, true],
    ['title', mysql ? 'varchar(255)' : 'character varying(255)', false, false, false, false, true],
    ['note', 'text', true, false, false, false, true],
    ['quantity', mysql ? 'int' : 'integer', false, false, false, false, true],
    ['price', mysql ? 'decimal(18,2)' : 'numeric(18,2)', false, false, false, false, true],
    ['available', mysql ? 'tinyint(1)' : 'boolean', false, false, false, false, true],
    ['sale_date', 'date', false, false, false, false, true],
  ].map((entry) => [...entry, true]);
  const data = [
    [
      '9007199254740993',
      item.title,
      item.note,
      item.quantity,
      item.price,
      mysql ? '1' : 'true',
      item.sale_date,
    ],
    ['2', 'b', null, '-2', '1.00', mysql ? '0' : 'false', '2024-01-01'],
    ['1', 'a', '', '0', '2.00', mysql ? '1' : 'true', '2024-01-02'],
  ];
  let affected = '1';
  const changedTitle = "修改 🍏 · O'Brien";
  editor.engine = {
    cmd: async (args, { input, cap }) => {
      assert.equal(cap, 4194304);
      assert.equal(args[0], 'exec');
      assert.ok(
        !args.some(
          (s) => s.includes(item.title) || s.includes(encoded(item.title)) || s.includes(item.price),
        ),
      );
      assert.ok(!args.some((s) => s.includes(changedTitle) || s.includes(encoded(changedTitle))));
      assert.ok(!args.some((s) => s.includes(data[0][0]) || s.includes(encoded(data[0][0]))));
      calls.push(input);
      if (/FROM information_schema.COLUMNS|FROM pg_class/.test(input)) return lineData(schema);
      if (/ORDER BY .* (?:ASC|DESC) LIMIT/.test(input)) {
        const ordered = input.includes(' ASC LIMIT') ? [...data].reverse() : data;
        const filtered = input.includes(' WHERE ')
          ? ordered.filter(([id]) => input.includes("'" + encoded(id) + "'"))
          : ordered;
        const [, size, offset] = input.match(/ LIMIT (\d+) OFFSET (\d+);/);
        return lineData(filtered.slice(+offset, +offset + +size));
      }
      if (/UPDATE |DELETE FROM /.test(input)) return affected;
      return '';
    },
  };
  const api = (op, p) => browse(engine, op, p);
  assert.deepEqual(await api('createTable', { columns }), { table: base.table });
  assert.match(calls[0], mysql ? /AUTO_INCREMENT PRIMARY KEY/ : /GENERATED ALWAYS AS IDENTITY PRIMARY KEY/);
  assert.match(calls[0], /DECIMAL\(18,2\)/);
  for (const bad of [
    [],
    [{ name: 'id', type: 'text' }],
    [columns[0], columns[0]],
    [{ name: 'item', type: 'unknown' }],
    [{ name: 'total price', type: 'integer' }],
    Array.from({ length: 25 }, (_, i) => ({ name: 'col' + i, type: 'text' })),
  ]) {
    await reject(api('createTable', { columns: bad }));
  }
  await reject(api('createTable', { table: 'order-items', columns }));
  await reject(api('page', { name: 'mysql' }));
  await reject(api('page', { limit: 51 }));
  await reject(api('page', { offset: 100001 }));
  assert.equal(calls.length, 1);
  const result = await api('columns');
  assert.ok(result.canInsert && result.columns[0].generated && result.columns[2].nullable);
  assert.deepEqual(
    result.columns.slice(1).map((c) => c.input),
    columns.map((c) => c.type),
  );
  assert.deepEqual(await api('insert', { values: item }), { inserted: 1 });
  const insert = calls.at(-1);
  assert.match(insert, /INSERT INTO/);
  assert.ok(
    !insert.includes(item.title) &&
      insert.includes(encoded(item.note)) &&
      insert.includes(encoded(item.price)),
  );
  await api('insert', { values: { ...item, note: null } });
  assert.ok(calls.at(-1).includes('NULL'));
  await api('insert', { values: { ...item, note: '' } });
  assert.ok(calls.at(-1).includes(mysql ? "X''" : "decode('','hex')"));
  for (const values of [
    {},
    [],
    null,
    { ...item, id: 6 },
    { ...item, title: null },
    { ...item, title: 'a'.repeat(256) },
    { ...item, note: 'a'.repeat(16385) },
    { ...item, quantity: '2147483648' },
    { ...item, quantity: '2.1' },
    { ...item, price: '19.995' },
    { ...item, price: '99999999999999999.90' },
    { ...item, available: 'yes' },
    { ...item, sale_date: '2023-02-29' },
  ]) {
    await reject(api('insert', { values }));
  }
  assert.equal(calls.filter((s) => s.includes('INSERT INTO')).length, 3);
  const page = await api('page', { limit: 2 });
  assert.ok(page.more && page.rows.length === 2 && page.primary[0] === 'id');
  assert.equal(page.rows[0].note, item.note);
  assert.equal(page.rows[0].price, item.price);
  assert.equal(page.rows[0].id, '9007199254740993');
  assert.equal(page.rows[1].note, null);
  assert.match(calls.at(-1), /DESC LIMIT 3 OFFSET 0/);
  const full = await api('page', { limit: 3 });
  assert.equal(full.more, false);
  assert.equal(full.rows[2].note, '');
  assert.ok(page.canEdit && page.versions.length === 2);
  assert.ok(page.versions.every((v) => /^[a-f0-9]{64}$/.test(v)));
  assert.equal(page.versions[0], full.versions[0]);
  const snapshot = (i) => ({ original: full.rows[i], version: full.versions[i] });
  const old = snapshot(0);
  const update = (values, input = old) => api('updateRow', { ...input, values });
  const remove = (confirm, input = old) => api('deleteRow', { ...input, confirm });
  const conflict = (p) => assert.rejects(p, (e) => e.status === 409);
  const writes = () => calls.filter((s) => /UPDATE |DELETE FROM /.test(s));
  const key = old.original.id;
  assert.ok(page.canLocate && page.order === 'desc');
  const find = (primaryKey, input) => api('page', { primaryKey, ...input });
  const hit = await find(key, { order: 'asc', limit: 1 });
  assert.ok(hit.primaryKey === key && hit.rows.length === 1 && hit.rows[0].id === key && !hit.more);
  assert.equal(hit.versions[0], old.version);
  assert.ok(!calls.at(-1).includes(key) && calls.at(-1).includes(encoded(key)));
  assert.match(calls.at(-1), / WHERE .+ ORDER BY .+ ASC LIMIT 2 OFFSET 0/);
  assert.equal((await find('9007199254740992')).rows.length, 0);
  const missing = await find('0');
  assert.ok(missing.primaryKey === '0' && !missing.rows.length && !missing.more);
  const asc = await api('page', { order: 'asc', limit: 1, offset: 1 });
  assert.ok(asc.more && asc.rows[0].id === '2' && asc.order === 'asc');
  assert.match(calls.at(-1), / ASC LIMIT 2 OFFSET 1/);
  const restored = await api('page', { order: 'asc' });
  assert.deepEqual(
    restored.rows.map((r) => r.id),
    ['1', '2', key],
  );
  assert.ok(!calls.at(-1).includes(' WHERE '));
  for (const value of [
    null,
    1,
    -1,
    true,
    {},
    [],
    '',
    '+7',
    '01',
    '-0',
    '-01',
    '1.0',
    '1e1',
    ' 1',
    '1 ',
    '3\n',
    '9223372036854775808',
    '-9223372036854775809',
    '999999999999999999999',
  ])
    await reject(find(value));
  await reject(find(key, { offset: 1 }));
  for (const order of [null, {}, [], 1, '', 'ASC', 'ascending', 'desc ', 'title']) {
    await reject(api('page', { order }));
  }
  for (const [type, low, high, beyond] of [
    [mysql ? 'int' : 'integer', '-2147483648', '2147483647', '2147483648'],
    ['bigint', '-9223372036854775808', '9223372036854775807', '9223372036854775808'],
    ...(mysql
      ? [
          ['int unsigned', '0', '4294967295', '4294967296'],
          ['bigint unsigned', '0', '18446744073709551615', '18446744073709551616'],
        ]
      : []),
  ]) {
    schema[0][1] = type;
    for (const value of [low, high]) {
      const result = await find(value);
      assert.equal(result.primaryKey, value);
      assert.ok(calls.at(-1).includes(encoded(value)));
      if (type.endsWith(' unsigned')) assert.match(calls.at(-1), / AS UNSIGNED\)/);
    }
    await reject(find(beyond));
    await reject(find(String(BigInt(low) - 1n)));
  }
  schema[0][1] = 'bigint';
  data.unshift([...data[0]]);
  await conflict(find(key));
  data.shift();
  printable(engine + ' precise key lookup, integer bounds, deterministic order, no matches and reset');
  for (const invalid of [
    undefined,
    {},
    [],
    { id: key },
    { title: null },
    { title: item.title },
    { unknown: 'no' },
    { available: true },
    { quantity: '-0512' },
    { quantity: '1.5' },
    { sale_date: '2024-02-31' },
    { price: '9.999' },
    { note: 'x'.repeat(16385) },
  ])
    await reject(update(invalid));
  for (const confirm of [null, '', 2, '2', '0' + key]) await reject(remove(confirm));
  await reject(update({ title: changedTitle }, { original: old.original }));
  await reject(remove(key, { version: old.version }));
  await reject(
    update({ note: 'changed' }, { ...old, original: { ...old.original, id: '9223372036854775808' } }),
  );
  await conflict(update({ note: 'changed' }, { ...old, version: full.versions[1] }));
  await conflict(remove(key, { ...old, original: { ...old.original, note: item.note.trim() } }));
  await conflict(remove(key, { ...old, table: 'other_table' }));
  assert.equal(writes().length, 0);
  assert.deepEqual(await update({ title: changedTitle, quantity: '0', available: false }), { updated: 1 });
  const edit = writes().at(-1);
  assert.match(edit, /UPDATE .* SET .* WHERE /);
  assert.ok(!edit.includes(changedTitle) && !edit.includes(item.note) && !edit.includes(key));
  assert.ok(edit.includes(encoded(changedTitle)));
  const where = edit.split(' WHERE ')[1];
  for (const value of data[0]) assert.ok(where.includes(encoded(value)));
  assert.ok(mysql ? where.includes(' AS BINARY)') : where.includes(",'UTF8')=decode("));
  assert.match(edit, mysql ? /LIMIT 1;\nSELECT ROW_COUNT\(\);/ : /ctid=\(SELECT ctid .* RETURNING 1\)/);
  assert.deepEqual(await update({ note: '' }, snapshot(1)), { updated: 1 });
  assert.match(writes().at(-1), / IS NULL/);
  assert.deepEqual(await update({ note: null }, snapshot(2)), { updated: 1 });
  assert.match(writes().at(-1), mysql ? /AS BINARY\)=X''/ : /decode\('','hex'\)/);
  assert.deepEqual(await remove(key), { deleted: 1 });
  const deletion = writes().at(-1);
  assert.match(deletion, /DELETE FROM .* WHERE /);
  assert.ok(deletion.includes(encoded(key)) && deletion.includes(encoded(item.note)));
  affected = '0';
  await conflict(update({ title: changedTitle }));
  await conflict(remove(key));
  affected = '1';
  const before = writes().length;
  // No primary key, multiple keys, unsupported key, read-only object,
  // unsupported generated field or an object with automatic side effects.
  for (const [i, j, value] of [
    [0, 4, false],
    [1, 4, true],
    [0, 1, 'varchar(60)'],
    [0, 2, true],
    [1, 6, false],
    [1, 5, true],
    [1, 7, false],
    [2, 1, 'json'],
  ]) {
    const saved = schema[i][j];
    schema[i][j] = value;
    const meta = await api('columns');
    assert.equal(meta.canEdit, false);
    if (i === 0 || j === 4 || j === 6) {
      assert.equal(meta.canLocate, false);
      await reject(find(key));
      await reject(api('page', { order: 'asc' }));
    } else {
      const located = await find(key);
      assert.ok(located.canLocate && !located.canEdit && located.rows[0].id === key);
    }
    await reject(remove(key));
    await reject(update({ title: changedTitle }));
    schema[i][j] = saved;
  }
  assert.equal(writes().length, before);
  const originalBoolean = data[1][5];
  data[1][5] = '2';
  const readOnly = await api('page', { limit: 2 });
  assert.equal(readOnly.versions[1], null);
  assert.equal(readOnly.versions[0], old.version);
  data[1][5] = originalBoolean;
  const savedNote = data[1][2];
  const withoutNote = { ...full.rows[1], note: '' };
  const available = 65536 - Buffer.byteLength(JSON.stringify(withoutNote));
  // The exact-size record is valid, but an additional character or the
  // database's normalized 2-decimal representation can put it over the cap.
  const notePart = '\t'.repeat(Math.floor(available / 2)) + 'x'.repeat(available % 2);
  // Use a second long text field so both stay within the per-field limit.
  const savedType = schema[1][1],
    savedTitle = data[1][1];
  schema[1][1] = 'text';
  data[1][1] = savedTitle + notePart.slice(0, 16380);
  data[1][2] = notePart.slice(16380);
  const boundary = await api('page', { limit: 2 });
  assert.ok(boundary.versions[1]);
  assert.equal(Buffer.byteLength(JSON.stringify(boundary.rows[1])), 65536);
  await reject(update({ price: 10 }, { original: boundary.rows[1], version: boundary.versions[1] }));
  data[1][2] += 'x';
  assert.equal((await api('page', { limit: 2 })).versions[1], null);
  schema[1][1] = savedType;
  data[1][1] = savedTitle;
  data[1][2] = savedNote;
  printable(
    engine + ' guarded edits, exact old values, stale rows, immutable keys and typed delete confirmation',
  );
  schema[1][1] = 'unsupported';
  assert.equal((await api('columns')).canInsert, false);
  await reject(api('insert', { values: item }));
  printable(
    engine + ' structured DDL, metadata, validated values on stdin, accurate paging and null handling',
  );
}
{
  const calls = [];
  editor.engine = {
    cmd: async (args, { input }) => {
      const payload = JSON.parse(input);
      assert.ok(!args.some((s) => s.includes(item.title)));
      calls.push(payload);
      if (payload.doc) return '{"acknowledged":true}';
      return JSON.stringify([
        { _id: 9, title: item.title },
        { _id: 8, qty: 2 },
        { _id: 7, hidden: true },
      ]);
    },
  };
  const data = await browse('mongo', 'page', { limit: 2, offset: 4 });
  assert.deepEqual(calls[0], { ...base, offset: 4, limit: 3 });
  assert.deepEqual(
    data.columns.map((c) => c.name),
    ['_id', 'title', 'qty'],
  );
  assert.ok(data.more && data.rows.length === 2);
  await browse('mongo', 'insert', { value: JSON.stringify({ title: item.title }) });
  assert.equal(calls.at(-1).doc.title, item.title);
  await reject(browse('mongo', 'insert', { value: '[]' }));
  await reject(browse('mongo', 'deleteRow'));
  await reject(browse('mongo', 'updateRow'));
  await reject(browse('mongo', 'page', { primaryKey: '3' }));
  await reject(browse('mongo', 'page', { order: 'asc' }));
  printable('MongoDB projection across sparse documents and lookahead');
}
{
  let reply;
  editor.engine = {
    cmd: async (args, { input }) => {
      assert.ok(!args.some((s) => s.includes('catalog:sample')));
      assert.match(input, /EVAL_RO|SCAN/);
      return JSON.stringify(reply);
    },
  };
  const detail = () => browse('redis', 'detail', { name: '0', key: 'catalog:sample' });
  reply = ['string', 60, Buffer.byteLength(item.note), encoded(item.note)];
  const record = await detail();
  assert.equal(record.value, item.note);
  assert.equal(record.ttl, 60);
  assert.equal(record.truncated, false);
  reply = ['string', -1, 1, 'ff'];
  assert.equal((await detail()).binary, true);
  reply = ['list', -1, 120, ''];
  assert.deepEqual(await detail(), { type: 'list', size: 120, ttl: -1 });
  reply = ['none', -2, -1, ''];
  assert.equal((await detail()).type, 'none');
  reply = ['0', ['a']];
  assert.deepEqual(
    await editor.inspect({ ...row, engine: 'redis' }, { name: '1', cursor: '18446744073709551615' }),
    { keys: ['a'], cursor: '0' },
  );
  printable('Redis key metadata, UTF-8 text, binary preview guard and 64-bit cursor');
}
{
  const keys = ['=total', 'note', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'missing'];
  const text = pageCsv(
    keys.map((name) => ({ name })),
    [
      {
        '=total': true,
        note: '"a",b\r\nc',
        a: '  =2',
        b: '\tword',
        c: '＋2',
        d: '@item',
        e: '-5',
        f: '\u200B+2',
        g: '＝A',
        h: ['x'],
        i: null,
        j: '',
      },
    ],
  );
  assert.ok(text.startsWith('\ufeff"\'=total","note"'));
  assert.ok(
    text.endsWith(
      '"true","""a"",b\r\nc","\'  =2","\'\tword","\'＋2","\'@item","\'-5","\'\u200B+2","\'＝A","[""x""]","NULL","",""',
    ),
  );
  printable('local CSV quoting, UTF-8 BOM and formula-safe headings and values');
}
