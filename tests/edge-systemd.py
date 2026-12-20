"""Integration test for a disposable, offline Debian VM with pre-provisioned tools."""
import http.client
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import socket
import ssl
import sys
import time
import uuid

if (__name__ != '__main__' or sys.argv[1:] != ['--isolated'] or os.getuid() != 0 or not __debug__
        or socket.gethostname() != 'mypanel-edge-lab' or {n for _, n in socket.if_nameindex()} != {'lo'}):
    raise RuntimeError('Only supported in a new isolated mypanel-edge-lab VM without a network adapter')
os.umask(0o077)
app = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('checks', app/'tests/systemd.py')
checks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checks)
run, check = checks.run, checks.check
root = Path('/opt/mypanel')
assert checks.absent() and not os.path.lexists('/var/lib/mypanel-edge')
assert not os.path.lexists('/var/lib/private/mypanel-edge')
assert Path('/usr/local/openresty/nginx/sbin/nginx').is_file() and Path('/usr/local/bin/xray').is_file()


def install(*args, **opts):
    return run('bash', 'install', *args, **opts)[0]


out = install('--host', 'panel.test', terminal=True)
password = checks.password_from_summary(out)
c = checks.cfg()
url = '/' + c['entry'] + '/'
origin = 'https://127.0.0.1:' + str(c['port'])
confidential = [password, c['entry'], c['auth']['user']]
headers = {}


def request(path, arg=None, expected=200, extra=None):
    context = ssl.create_default_context(cafile=str(root/'etc/server.crt'))
    session = http.client.HTTPSConnection('127.0.0.1', c['port'], context=context, timeout=180)
    opts = {'Content-Type': 'application/json', 'X-Mypanel': '1', 'Origin': origin, **headers, **(extra or {})}
    try:
        session.request('POST' if arg is not None else 'GET', path,
                        json.dumps(arg) if arg is not None else None, opts)
        res = session.getresponse()
        body = res.read()
        if res.status != expected:
            hint = json.loads(body).get('error') if body.startswith(b'{') else ''
            raise AssertionError('action ' + (arg or {}).get('op', '(page)') + ' expected ' +
                                 str(expected) + ' got ' + str(res.status) + ' ' + str(hint))
        return res, body
    finally:
        session.close()


def call(op, expected=200, **data):
    _, raw = request(url + 'api/action', {'op': op, 'input': data}, expected)
    if op.startswith('xray.'):
        assert all(x.encode() not in raw for x in confidential)
    if expected == 200:
        return json.loads(raw)['result']


def login():
    headers.clear()
    call('xray.status', 401)
    res, body = request(url+'api/login', {'user': c['auth']['user'], 'password': password},
                        extra={'X-Mypanel-Peer': 'untrusted', 'X-Mypanel-TLS': 'forged'})
    headers['Cookie'] = res.getheader('Set-Cookie').split(';')[0]
    confidential.append(headers['Cookie'])
    call('xray.status', 403)
    headers['X-CSRF-Token'] = json.loads(body)['csrf']
    confidential.append(headers['X-CSRF-Token'])
    assert call('sessions.list')[0]['peer'] == '127.0.0.*'


def api(name, **data):
    return call('xray.'+name, **data)


def mutate(action, **data):
    rev = api('status')['revision']
    result = api('prepare', action=action, revision=rev, **data)
    confidential.append(result['ticket'])
    return api(action, ticket=result['ticket'], revision=rev, **data)


def status(name):
    res = api('status')
    check(res['state'] == name, 'expected service state ' + name + ', observed ' + res['state'])
    return res


login()
status('disabled')
install('enable-edge')
install('enable-edge')
assert Path('/var/lib/mypanel-edge').resolve() == Path('/var/lib/private/mypanel-edge')
install('listen-ip', 'ipv6', terminal=True)
v6 = http.client.HTTPSConnection('::1', c['port'], timeout=10,
                                  context=ssl.create_default_context(cafile=str(root/'etc/server.crt')))
try:
    v6.request('GET', url+'health')
    reply = v6.getresponse()
    check(reply.status == 204 and reply.getheader('X-Mypanel-Gateway') == 'openresty',
          'IPv6-only management via OpenResty')
finally:
    v6.close()
install('listen-ip', 'ipv4', terminal=True)
login()
state = status('empty')
assert state['panelProxy']
assert request(url+'health', expected=204)[0].getheader('X-Mypanel-Gateway') == 'openresty'
assert request('/', expected=404)[1] == b''
assert request(url+'panel.js?bad', expected=404)[1] == b''
assert request(url+'../server.mjs', expected=404)[1] == b''
assert request(url+'panel.js')[0].getheader('Content-Security-Policy')
assert request(url+'xray.js')[0].getheader('ETag')
request(url+'api/action', {'op': 'xray.status'}, 403, {'Origin': 'https://wrong.test'})
assert request(url+'api/session')[0].getheader('Cache-Control') == 'no-store'
limit = http.client.HTTPSConnection('127.0.0.1', c['port'], timeout=8,
                                   context=ssl.create_default_context(cafile=str(root/'etc/server.crt')))
limit.request('POST', url+'api/action', headers={**headers, 'Content-Length': '5850001'})
assert limit.getresponse().status == 413
limit.close()
check(True, 'private proxy, login, same-origin and CSRF, static modules, path checks and upload ceiling')
edge = Path('/run/mypanel-edge/control.sock').stat()
sock = Path('/run/mypanel-gateway/panel.sock').stat()
pid = run('systemctl', 'show', '-p', 'MainPID', '--value', 'mypanel-edge')[0].strip()
proc = Path('/proc', pid, 'status').read_text()
assert re.search(r'^NoNewPrivs:\s+1$', proc, re.M)
assert int(re.search(r'^CapEff:\s+(\w+)', proc, re.M)[1], 16) == 1 << 10
check(edge.st_uid != sock.st_uid and min(edge.st_uid, sock.st_uid) > 0 and
      edge.st_mode & 0o777 == 0o660 and sock.st_mode & 0o777 == 0o600,
      'distinct non-root accounts, only CAP_NET_BIND_SERVICE on worker, Unix socket modes')
site = call('sites.save', type='static', name='portal', domains='portal.test', port=34101, loopback=True)
cert = call('certs.generate', name='site v1', domain='portal.test')
config = dict(bind='local', domain='portal.test', webPort=34443, xhttpPort=34081,
              originSite=site['id'], certId=cert['id'], loglevel='warning', path='/in-'+secrets.token_hex(10),
              visionId=str(uuid.uuid4()), xhttpId=str(uuid.uuid4()), shortId=secrets.token_hex(8))
confidential.extend(config[k] for k in ('path', 'visionId', 'xhttpId', 'shortId'))
rev = state['revision']
api('apply', expected=409, revision=rev, config=config)
api('validate', expected=400, revision=rev, config={**config, 'path': '/bad;path'})
with socket.socket() as listener:
    listener.bind(('127.0.0.1', config['xhttpPort']))
    listener.listen()
    api('validate', expected=409, revision=rev, config=config)
assert api('validate', revision=rev, config=config)['valid']
mutate('apply', config=config)
status('stopped')
mutate('start')
before = status('running')
assert before['panelProxy']
for action in ('sites.list', 'certs.list'):
    assert call(action)['edge'] == dict(domain='portal.test', originSite=site['id'], certId=cert['id'])
panel_pid = run('systemctl', 'show', '-p', 'MainPID', '--value', 'mypanel')[0]
install('renew', '--host', 'portal.test', expected=1)
check(checks.cfg() == c and panel_pid == run('systemctl', 'show', '-p', 'MainPID', '--value', 'mypanel')[0],
      'conflicting administrative host change refused before shutdown')
call('sites.toggle', 409, id=site['id'])
call('certs.delete', 409, id=cert['id'])
check(True, 'confirmed activation, illegal configuration and port collision, origin and certificate guards')


def website(cert, path='/', expected=200):
    ctx = ssl.create_default_context(cadata=call('certs.download', id=cert['id']))
    with socket.create_connection(('127.0.0.1', 443), timeout=10) as tcp:
        with ctx.wrap_socket(tcp, server_hostname=config['domain']) as tls:
            tls.sendall(('GET ' + path + ' HTTP/1.1\r\nHost: portal.test\r\nConnection: close\r\n'
                         'X-Real-IP: 192.0.2.100\r\nX-Forwarded-For: 192.0.2.100\r\n\r\n').encode())
            res = http.client.HTTPResponse(tls)
            res.begin()
            assert res.status == expected, 'website response ' + str(res.status)
            if expected == 200:
                assert b'portal.test' in res.read()


website(cert)
website(cert, config['path'] + '-other', 404)
website(cert, '/.env', 403)
call('sites.policy', id=site['id'], mode='allow', addresses='127.0.0.1', limit=16)
website(cert)
call('sites.policy', id=site['id'], mode='deny', addresses='127.0.0.1', limit=16)
website(cert, expected=403)
call('sites.policy', id=site['id'], mode='deny', addresses='', limit=16)
website(cert)
check(True, 'REALITY to OpenResty to website, TLS, route boundaries, original IP and site protections')

def data_plane():
    # An isolated /32 from the IETF protocol assignment block. TEST-NET is intentionally blocked by Xray.
    import subprocess
    import threading
    import http.server
    import concurrent.futures
    import tempfile
    assert {n for _, n in socket.if_nameindex()} == {'lo'}
    assert not run('ip', '-4', 'route', 'show', 'default')[0].strip()
    destination = '192.0.0.128'
    run('ip', 'address', 'add', destination+'/32', 'dev', 'lo')
    assert 'dev lo' in run('ip', '-4', 'route', 'get', destination)[0]
    challenge = secrets.token_bytes(32768)
    class Target(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            self.send_response(200)
            self.send_header('Content-Length', str(len(challenge)))
            self.end_headers()
            self.wfile.write(challenge)
    service = http.server.ThreadingHTTPServer((destination, 0), Target)
    threading.Thread(target=service.serve_forever, daemon=True).start()
    public = api('config')['active']['config']['publicKey']

    def inbound(tag, port):
        return dict(tag=tag, protocol='dokodemo-door', listen='127.0.0.1', port=port,
                    settings=dict(network='tcp', address=destination, port=service.server_port))

    def outbound(tag, identity, stream, flow=None):
        user = dict(id=identity, encryption='none')
        if flow:
            user['flow'] = flow
        node = dict(address='127.0.0.1', port=443, users=[user])
        return dict(protocol='vless', tag=tag, settings=dict(vnext=[node]), streamSettings=stream)

    def receive(port):
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=18)
        try:
            conn.request('GET', '/')
            res = conn.getresponse()
            assert res.status == 200 and res.read() == challenge
        finally:
            conn.close()
    with tempfile.TemporaryDirectory() as tmp:
        anchor = Path(tmp, 'ca.crt')
        anchor.write_text(call('certs.download', id=cert['id']))
        vision = dict(network='raw', security='reality',
                      realitySettings=dict(serverName=config['domain'], fingerprint='chrome',
                                           password=public, shortId=config['shortId']))
        xhttp = dict(network='xhttp', security='tls',
                     xhttpSettings=dict(host=config['domain'], path=config['path'], mode='auto'),
                     tlsSettings=dict(serverName=config['domain'], alpn=['h2'], disableSystemRoot=True,
                                      certificates=[dict(usage='verify', certificateFile=str(anchor))]))
        client = dict(log=dict(loglevel='none'),
                      inbounds=[inbound('vision-in', 35201), inbound('xhttp-in', 35202)],
                      outbounds=[dict(tag='reject', protocol='blackhole'),
                                 outbound('vision', config['visionId'], vision, 'xtls-rprx-vision'),
                                 outbound('xhttp', config['xhttpId'], xhttp)],
                      routing=dict(rules=[dict(type='field', inboundTag=[k+'-in'], outboundTag=k)
                                          for k in ('vision', 'xhttp')]))
        path = Path(tmp, 'fixture.json')
        path.write_text(json.dumps(client))
        child = subprocess.Popen(['/usr/local/bin/xray', 'run', '-c', str(path)], cwd=tmp,
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(60):
                assert child.poll() is None
                if all((':' + format(p, '04X')) in Path('/proc/net/tcp').read_text() for p in (35201, 35202)):
                    break
                time.sleep(.1)
            receive(35201)
            check(True, 'actual isolated Vision traffic to an offline test origin')
            receive(35202)
            check(True, 'actual isolated XHTTP traffic using the panel certificate')
            with concurrent.futures.ThreadPoolExecutor(3) as executor:
                pending = [executor.submit(fn, v) for fn, v in
                           [(website, cert), (receive, 35201), (receive, 35202)] * 3]
                for result in pending:
                    result.result()
            check(True, 'mixed concurrent website, Vision and XHTTP requests')
        finally:
            child.terminate()
            child.wait(timeout=5)
            service.shutdown()
            service.server_close()
            run('ip', 'address', 'del', destination+'/32', 'dev', 'lo')


data_plane()

newcert = call('certs.generate', name='site v2', domain='portal.test')
renewal = {**api('config')['active']['config'], 'certId': newcert['id']}
for field in ('customDecryption', 'publicKey'):
    renewal.pop(field)
mutate('apply', config=renewal)
website(newcert)
after = status('running')
assert all(before['processes'][k]['pid'] == after['processes'][k]['pid'] for k in ('xray', 'web'))
mutate('rollback')
website(cert)
assert status('running')['version'] == before['version']
mutate('restart')
assert status('running')['processes']['xray']['pid'] != before['processes']['xray']['pid']
website(cert)
check(True, 'in-place certificate reload, rollback and restart checked through HTTPS API')
run('systemctl', 'restart', 'mypanel-edge')
for _ in range(80):
    if Path('/run/mypanel-edge/control.sock').exists():
        current = api('status')
        if current['state'] != 'busy':
            break
    time.sleep(.4)
status('running')
website(cert)
mutate('stop')
status('stopped')
assert api('logs')['rows']
logs = call('logs.panel')
assert any(row['op'] == 'xray.apply' and row['ok'] for row in logs)
assert any(row['op'] == 'xray.validate' and not row['ok'] for row in logs)
journal = run('journalctl', '-q', '--no-pager', '-u', 'mypanel', '-u', 'mypanel-edge', '-o', 'cat')[0]
check(all(v not in journal + json.dumps(logs) for v in confidential), 'audit and journal redact all temporary identities')
wildcard = {**renewal, 'certId': cert['id'], 'bind': 'public'}
mutate('apply', config=wildcard)
mutate('start')
status('running')
def listeners(file):
    return [line.split()[1] for line in Path(file).read_text().splitlines()[1:]
            if line.split()[3] == '0A' and line.split()[1].endswith(':01BB')]
check(listeners('/proc/net/tcp') == ['00000000:01BB'] and
      (not Path('/proc/net/tcp6').exists() or not listeners('/proc/net/tcp6')),
      'public scope is strictly IPv4 even on a dual-stack kernel')
website(cert)
mutate('rollback')
assert listeners('/proc/net/tcp') == ['0100007F:01BB']
install('disable-edge')
login()
status('disabled')
install('enable-edge')
login()
status('stopped')
assert api('config')['active']['version'] == before['version']
check(True, 're-authorization preserves configuration and keeps ports closed')
install('disable-edge')
install('uninstall')
install('purge', '--confirm-delete-mypanel')
check(not root.exists() and not os.path.lexists('/var/lib/mypanel-edge') and
      not os.path.lexists('/var/lib/private/mypanel-edge'), 'isolated confirmed purge')
