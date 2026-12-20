// Exercise the database command boundary without a Docker daemon.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Databases } from '../lib/databases.mjs';

const base = { name: 'catalog', table: 'products' };
function client(engine, cmd) {
  const db = Object.create(Databases.prototype);
  db.engine = { cmd };
  const row = { engine, container: 'a'.repeat(64) };
  return (action, input) => db.browse(row, { ...base, action, ...input });
}

test('MongoDB insert cannot silently round document numbers or turn them into null', async () => {
  const sent = [];
  const browse = client('mongo', async (_args, { input }) => {
    sent.push(JSON.parse(input).doc);
    return '{"acknowledged":true}';
  });
  for (const value of [
    '{"id":9007199254740993}',
    '{"items":[{"amount":1e400}]}',
    '{"ratio":1e-999}',
    '{"amount":1.0000000000000001}',
  ]) {
    await assert.rejects(browse('insert', { value }), { status: 400, message: /数值/ });
  }
  assert.deepEqual(sent, []);
  const value = '{"id":"9007199254740993","price":19.90,"items":[1e2,-2.5E-3,0.00,-0,9e-7,null]}';
  await browse('insert', { value });
  assert.deepEqual(sent, [{ id: '9007199254740993', price: 19.9, items: [100, -0.0025, 0, 0, 9e-7, null] }]);
});
