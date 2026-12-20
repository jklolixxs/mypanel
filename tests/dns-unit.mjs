import assert from 'node:assert/strict';
import { Resolver } from 'node:dns/promises';
import { dnsAction } from '../lib/dns.mjs';

const store = new Map([['dns', []]]);
const dns = (op, input) => dnsAction(store, op, input);
// Exercise the same name from the local record's query button without performing DNS I/O.
const resolve = Resolver.prototype.resolve;
try {
  Resolver.prototype.resolve = async (name, type) => [name, type];
  for (const [name, type, content] of [
    ['_DMARC.Example.Test', 'TXT', 'v=DMARC1'],
    ['*.Example.Test', 'A', '192.0.2.5'],
    ['Mail.Example.Test', 'AAAA', '2001:db8::1'],
  ]) {
    const saved = await dns('save', { name, type, content });
    assert.deepEqual(await dns('lookup', saved), [name.toLowerCase(), type]);
  }
  await assert.rejects(dns('lookup', { name: '_invalid', type: 'TXT' }), /记录名|域名/);
  await assert.rejects(dns('lookup', { name: 'www.example.test', type: 'unknown' }), /选项/);
  console.log('PASS DNS lookup accepts the same record names as local save');
} finally {
  Resolver.prototype.resolve = resolve;
}
