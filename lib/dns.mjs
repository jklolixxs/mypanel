import { isIP } from 'node:net';
import { Resolver } from 'node:dns/promises';
import { domain } from './sites.mjs';
import { Notice, ensure, one, number, text, match, record, id } from './base.mjs';
const types = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS'];
function recordName(value) {
  const host = text(value, 253, '名称').toLowerCase().trim();
  return host.startsWith('*.')
    ? '*.' + domain(host.slice(2))
    : host.startsWith('_')
      ? match(host, /^_[a-z\d_-]+(?:\.[a-z_\d-]+)+$/, '记录名无效。')
      : domain(host);
}
function resource(p) {
  const type = one(p.type, types),
    ttl = number(p.ttl ?? 300, 1, 86400, 'TTL');
  const name = recordName(p.name);
  let content = text(p.content, 2048, '记录值').trim();
  ensure(!/[\r\n]/.test(content), '记录值只允许一行。');
  if (type === 'A' || type === 'AAAA') ensure(isIP(content) === (type === 'A' ? 4 : 6), 'IP 地址类型不符。');
  if (['CNAME', 'NS', 'MX'].includes(type)) content = domain(content);
  const data = { type, name, content, ttl };
  if (type === 'MX') data.priority = number(p.priority ?? 10, 0, 65535, '优先级');
  if (['A', 'AAAA', 'CNAME'].includes(type) && p.proxied === true) {
    data.proxied = true;
    data.ttl = 1;
  }
  return data;
}
export function zoneText(rows) {
  return (
    rows
      .map((r) => {
        let value = r.content;
        if (r.type === 'TXT') value = JSON.stringify(value);
        if (['MX', 'CNAME', 'NS'].includes(r.type)) value += '.';
        const ttl = r.proxied && r.ttl === 1 ? 300 : r.ttl;
        return [r.name + '.', ttl, 'IN', r.type, r.priority ?? '', value].join('\t');
      })
      .join('\n') + '\n'
  );
}
export async function dnsAction(store, op, p) {
  if (op === 'lookup') {
    const resolver = new Resolver({ timeout: 2400, tries: 2 });
    const name = recordName(p.name),
      type = one(p.type, [...types, 'CAA', 'SOA']);
    try {
      return await resolver.resolve(name, type);
    } catch (err) {
      if (['ENODATA', 'ENOTFOUND'].includes(err.code)) return [];
      throw new Notice('域名解析失败，请稍后再试。');
    }
  }
  if (op.startsWith('cloud')) {
    const token = match(p.token, /^[a-zA-Z0-9_.-]{20,240}$/, '请输入本次请求使用的 Cloudflare API 令牌。');
    const zone = match(p.zone, /^[a-fA-F0-9]{32}$/, 'Zone ID 应为 32 位。');
    const path = 'https://api.cloudflare.com/client/v4/zones/' + zone + '/dns_records';
    const method = { cloudList: 'GET', cloudDelete: 'DELETE', cloudSave: p.id ? 'PUT' : 'POST' }[op];
    ensure(method, '云端操作无效。');
    const url =
      path +
      (method === 'GET'
        ? '?page=' + number(p.page || 1, 1, 10000, '页码') + '&per_page=100'
        : method === 'POST'
          ? ''
          : '/' + match(p.id, /^[a-f0-9]{32}$/, '云端记录 ID 无效。'));
    const data = method === 'POST' || method === 'PUT' ? resource(p) : undefined;
    let r, v;
    try {
      r = await fetch(url, {
        method,
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(15000),
      });
      v = await r.json();
    } catch {
      throw new Notice('无法连接 Cloudflare，请核对网络。', 502);
    }
    ensure(r.ok && v.success, 'Cloudflare 拒绝请求，请检查 Zone ID、令牌权限及记录值。', 422);
    if (method !== 'GET') return { ok: true };
    return {
      rows: v.result.map(({ id, type, name, content, ttl, priority, proxied }) => ({
        id,
        type,
        name,
        content,
        ttl,
        priority,
        proxied,
      })),
      pages: v.result_info?.total_pages || 1,
    };
  }
  const rows = store.get('dns');
  if (op === 'list') return rows;
  if (op === 'export') return zoneText(rows);
  if (op === 'save') {
    const old = p.id ? record(rows, p.id) : null;
    const item = { id: old?.id || id(), ...resource(p) };
    ensure(
      !rows.some(
        (x) =>
          x.id !== item.id &&
          x.name === item.name &&
          (x.type === 'CNAME' ||
            item.type === 'CNAME' ||
            (x.content === item.content && x.type === item.type))
      ),
      '同名 CNAME 冲突或记录重复。'
    );
    store.set('dns', old ? rows.map((x) => (x === old ? item : x)) : [item, ...rows]);
    return item;
  }
  if (op === 'delete') {
    const item = record(rows, p.id);
    store.set(
      'dns',
      rows.filter((x) => x !== item)
    );
    return {};
  }
  throw new Notice('DNS 操作无效。');
}
