import fs from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { atomic, ensure, mkdir, number, run } from './base.mjs';
import { safePath } from './edge-profile.mjs';
import { programs } from './edge-runtime.mjs';

// Keep the administrative TLS listener separate from both public children of mypanel-edge.
// Proxy the original request URI unchanged. Only Node knows the entry path and asset allowlist.
export function panelProxyConfig(port, dir, etc, listen = 'ipv4') {
  number(port, 1024, 65535);
  safePath(dir);
  safePath(etc);
  return [
    'daemon off;',
    'worker_processes 1;',
    'pid nginx.pid;',
    'error_log stderr emerg;',
    'events { worker_connections 768; }',
    'http {',
    '  server_tokens off;',
    '  access_log off;',
    '  client_body_temp_path body;',
    '  proxy_temp_path proxy;',
    '  fastcgi_temp_path fastcgi;',
    '  scgi_temp_path scgi;',
    '  uwsgi_temp_path uwsgi;',
    '  server {',
    listen === 'ipv6' ? '    listen [::]:' + port + ' ssl ipv6only=on;' : '    listen 0.0.0.0:' + port + ' ssl;',
    '    http2 on;',
    '    ssl_certificate ' + etc + '/server.crt;',
    '    ssl_certificate_key ' + etc + '/server.key;',
    '    ssl_protocols TLSv1.2 TLSv1.3;',
    '    client_max_body_size 5850000;',
    '    client_header_timeout 8s;',
    '    client_body_timeout 12s;',
    '    send_timeout 30s;',
    '    keepalive_timeout 4s;',
    '    keepalive_requests 120;',
    '    error_page 497 = @reject_plain;',
    '    location @reject_plain { return 444; }',
    '    location / {',
    '      if ($http_transfer_encoding != "") { return 400; }',
    '      proxy_pass https://unix:' + dir + '/panel.sock:;',
    '      proxy_ssl_name localhost;',
    '      proxy_ssl_server_name on;',
    '      proxy_ssl_verify on;',
    '      proxy_ssl_trusted_certificate ' + etc + '/server.crt;',
    '      proxy_http_version 1.1;',
    '      proxy_set_header Host $http_host;',
    '      proxy_set_header Connection close;',
    '      proxy_set_header X-Mypanel-Peer $remote_addr;',
    '      proxy_set_header X-Mypanel-TLS $ssl_protocol;',
    '      proxy_set_header X-Forwarded-For $remote_addr;',
    '      proxy_set_header X-Real-IP $remote_addr;',
    '      proxy_set_header X-Forwarded-Proto https;',
    '      proxy_set_header Forwarded "";',
    '      proxy_set_header Origin $http_origin;',
    '      proxy_set_header Cookie $http_cookie;',
    '      proxy_set_header Authorization $http_authorization;',
    '      proxy_set_header X-Mypanel $http_x_mypanel;',
    '      proxy_set_header X-CSRF-Token $http_x_csrf_token;',
    '      proxy_connect_timeout 4s;',
    '      proxy_read_timeout 335s;',
    '      proxy_send_timeout 30s;',
    '      proxy_request_buffering off;',
    '      proxy_buffering off;',
    '      proxy_cache off;',
    '      proxy_next_upstream off;',
    '      proxy_redirect off;',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n');
}

export const proxyDir = '/run/mypanel-gateway';

export async function launchPanelProxy(server, config, dir = proxyDir, etc = '/opt/mypanel/etc') {
  const conf = panelProxyConfig(config.port, dir, etc, config.listen);
  const stat = fs.lstatSync(dir);
  ensure(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077), '管理代理目录权限错误。');
  mkdir(join(dir, 'logs'));
  const file = join(dir, 'panel.conf'),
    candidate = join(dir, 'candidate.conf'),
    socket = join(dir, 'panel.sock');
  const opts = { cwd: dir, env: { PATH: '/usr/bin:/bin', LANG: 'C', HOME: dir } };
  atomic(candidate, conf);
  await run(programs.web, ['-t', '-p', dir + '/', '-c', candidate], { ...opts, timeout: 6000, cap: 8192 });
  fs.renameSync(candidate, file);
  if (fs.lstatSync(socket, { throwIfNoEntry: false })?.isSocket()) fs.unlinkSync(socket);
  server.listen(socket);
  await once(server, 'listening');
  fs.chmodSync(socket, 0o600);
  const child = spawn(programs.web, ['-p', dir + '/', '-c', file], { ...opts, stdio: 'ignore', shell: false });
  await once(child, 'spawn');
  return child;
}
