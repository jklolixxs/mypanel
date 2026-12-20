import { panel } from './panel.mjs';
import { createServer } from 'node:https';
import { isIP } from 'node:net';
import { loopback, urlHost } from './security.mjs';

export function makeServer(config, handler = panel(config)) {
  const local = loopback(config.listen);
  const hosts = new Set([config.host, local, 'localhost'].map((h) => urlHost(h) + ':' + config.port));
  const allowed = config.ips?.length ? new Set([local, ...config.ips]) : null;
  const server = createServer(
    {
      key: config.key,
      cert: config.cert,
      minVersion: 'TLSv1.2',
      maxHeaderSize: 8192,
      headersTimeout: 8000,
      requestTimeout: 12000,
      keepAliveTimeout: 4000,
      connectionsCheckingInterval: 2000,
      handshakeTimeout: 7000,
    },
    (req, res) => {
      if (config.proxied) {
        const peer = req.headers['x-mypanel-peer'];
        const protocol = req.headers['x-mypanel-tls'];
        if (req.socket.remoteAddress || !isIP(peer) || !['TLSv1.2', 'TLSv1.3'].includes(protocol))
          return res.writeHead(403).end();
        req.panelPeer = peer;
        req.panelProtocol = protocol;
      }
      if (allowed && !allowed.has(req.panelPeer || req.socket.remoteAddress)) return res.writeHead(403).end();
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
      const base = '/' + config.entry + '/';
      if (!hosts.has(req.headers.host?.toLowerCase())) return res.writeHead(404).end();
      if (req.method === 'GET' && req.url === base.slice(0, -1))
        return res.writeHead(308, { Location: base }).end();
      if (!req.url.startsWith(base)) return res.writeHead(404).end();
      const route = req.url.slice(base.length);
      if (route === 'health' && req.method === 'GET') {
        res.setHeader('X-Mypanel-Gateway', config.proxied ? 'openresty' : 'direct');
        return res.writeHead(204).end();
      }
      Promise.resolve()
        .then(() => handler(req, res, route))
        .catch(() => {
          if (res.headersSent) res.destroy();
          else res.writeHead(500).end();
        });
    }
  );
  server.once('close', () => handler.cleanup?.());
  server.on('clientError', (_, socket) => socket.destroy());
  server.on('checkContinue', (_req, res) => res.writeHead(417).end());
  server.maxConnections = 128;
  server.maxRequestsPerSocket = 120;
  server.setTimeout(15000);
  return server;
}
