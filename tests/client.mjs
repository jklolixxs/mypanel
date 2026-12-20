import https from 'node:https';
import http from 'node:http';
import { loopback, urlHost } from '../security.mjs';

export function client(c, agent = false) {
  const base = '/' + c.entry + '/';
  const address = loopback(c.listen);
  const origin = 'https://' + urlHost(address) + ':' + c.port;
  function request(
    path = '',
    {
      raw,
      headers = {},
      body,
      method = body !== undefined ? 'POST' : 'GET',
      plain = false,
      ca = c.cert,
      maxVersion,
    } = {}
  ) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const opts = {
        host: address,
        port: c.port,
        method,
        path: raw ?? base + path,
        agent: plain ? false : agent,
        ca,
        servername: 'localhost',
        maxVersion,
        signal: AbortSignal.timeout(5000),
        headers: {
          'X-Mypanel': '1',
          ...(data !== undefined
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(data),
                Origin: origin,
              }
            : {}),
          ...headers,
        },
      };
      const r = (plain ? http : https).request(opts, (res) => {
        const chunks = [];
        res.on('data', (b) => chunks.push(b));
        res.on('error', reject);
        res.on('end', () =>
          resolve({ code: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks) })
        );
      });
      r.once('error', reject);
      r.end(data);
    });
  }
  return request;
}
