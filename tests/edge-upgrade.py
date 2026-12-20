"""Destructive cross-version checks for an empty Debian VM without a network adapter."""
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
import ssl
import sys
import tempfile
import time

if (__name__ != '__main__' or len(sys.argv) != 3 or sys.argv[1] != '--isolated' or os.getuid() != 0
        or socket.gethostname() != 'mypanel-edge-lab' or {n for _, n in socket.if_nameindex()} != {'lo'}
        or not __debug__):
    raise RuntimeError('Only supported in a new isolated mypanel-edge-lab VM without a network adapter')
os.umask(0o077)
old = Path(sys.argv[2]).resolve(strict=True)
previous_sha = 'ebd5e30c81a17ee6768018d036966a8fbd70c5f6644204221f7c254b2581bbf3'
if hashlib.sha256(old.read_bytes()).hexdigest() != previous_sha:
    sys.exit('This test requires the original mypanel-v2.0.1-linux-x64.tar.gz')
app = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('checks', app/'tests/systemd.py')
checks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checks)
run, check = checks.run, checks.check
root = Path('/opt/mypanel')
web = Path('/usr/local/openresty/nginx/sbin/nginx')
unavailable = web.with_name('nginx.not-installed')
assert checks.absent() and not os.path.lexists('/var/lib/mypanel-edge')
assert not os.path.lexists('/var/lib/private/mypanel-edge')
assert web.is_file() and not os.path.lexists(unavailable) and Path('/usr/local/bin/xray').is_file()
assert not run('ip', '-4', 'route', 'show', 'default')[0].strip()
with tempfile.TemporaryDirectory(dir='/root') as tmp:
    run('tar', '-C', tmp, '-xzf', str(old))
    initial = run('bash', 'install', cwd=Path(tmp)/'mypanel', terminal=True)[0]
cfg = checks.cfg()
entry = '/' + cfg['entry'] + '/'


def command(name, expected=0):
    run('bash', 'install', name, expected=expected)
    assert checks.cfg() == cfg
    print('PASS', name, '(safely rejected)' if expected else '', flush=True)


def client():
    return http.client.HTTPSConnection(
        '127.0.0.1', cfg['port'], timeout=30, context=ssl.create_default_context(cafile=str(root/'etc/server.crt')))


def gateway(name):
    session = client()
    try:
        session.request('GET', entry+'health')
        response = session.getresponse()
        assert response.status == 204 and response.getheader('X-Mypanel-Gateway') == name
    finally:
        session.close()


def pid():
    return run('systemctl', 'show', '-p', 'MainPID', '--value', 'mypanel')[0]


def blocked():
    before = pid()
    command('rollback', 1)
    assert before == pid() and (root/'app/lib/edge.mjs').is_file()


def check_local_site():
    headers = {'Content-Type': 'application/json', 'Origin': 'https://127.0.0.1:'+str(cfg['port']), 'X-Mypanel': '1'}

    def request(op, data):
        session = client()
        try:
            session.request('POST', entry+'api/'+op, json.dumps(data), headers)
            res = session.getresponse()
            assert res.status == 200
            return res, json.loads(res.read())
        finally:
            session.close()

    password = re.search(r'密码只显示本次，请保存到密码管理器  ([\w-]{32})', initial)[1]
    res, obj = request('login', dict(user=cfg['auth']['user'], password=password))
    headers['Cookie'] = res.getheader('Set-Cookie').split(';')[0]
    headers['X-CSRF-Token'] = obj['csrf']
    data = dict(type='static', name='test', domains='portal.test', port=34101, loopback=True)
    _, obj = request('action', dict(op='sites.save', input=data))
    blocked()
    request('action', dict(op='sites.delete', input={'id': obj['result']['id']}))
    check(True, 'legacy release cannot expose a local website, same session still works')


command('upgrade')
assert (root/'app/lib/edge.mjs').is_file()
command('enable-edge')
command('enable-edge')
blocked()
gateway('openresty')
web.rename(unavailable)
try:
    run('systemctl', 'restart', 'mypanel')
    for _ in range(50):
        try:
            gateway('direct')
            break
        except (OSError, AssertionError):
            time.sleep(.3)
    else:
        sys.exit('Fallback did not become available')
    check(True, 'missing gateway restores original HTTPS')
finally:
    unavailable.rename(web)
command('enable-edge')
gateway('openresty')
command('disable-edge')
gateway('direct')
check_local_site()
command('rollback')
assert not (root/'app/lib/edge.mjs').exists()
checks.sign_in(initial)
command('rollback')
check((root/'app/lib/edge.mjs').is_file(), 'return to v2.1.0 via previous program slot')
checks.sign_in(initial)
command('enable-edge')
command('uninstall')
assert not (root/'app').exists()
run('bash', 'install')
assert checks.cfg() == cfg
gateway('openresty')
command('disable-edge')
command('uninstall')
run('bash', 'install', 'purge', '--confirm-delete-mypanel')
assert checks.absent() and not os.path.lexists('/var/lib/mypanel-edge') and not os.path.lexists('/var/lib/private/mypanel-edge')
check(True, 'upgraded v2.0.1, restored v2.0.1, retained configuration on reinstall and purged')
