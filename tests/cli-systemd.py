"""Real CLI checks for a fresh, isolated Debian VM with no default route."""
import contextlib
import http.client
import json
import os
from pathlib import Path
import pty
import re
import secrets
import select
import socket
import ssl
import subprocess
import sys
import time

base = Path('/opt/mypanel')
shortcut = Path('/usr/local/bin/mypanel')
etc = base/'etc'
env = dict(PATH='/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME='/root', LC_ALL='C.UTF-8')
src = Path(__file__).resolve().parents[1]


def check(ok, name):
    if not ok:
        raise RuntimeError(name)
    print('PASS', name, flush=True)


def execute(*args, want=0, prompts=(), terminal=True, folder=None, extra=None):
    """Keep all terminal bytes in memory, even when a test fails."""
    if not terminal:
        run = subprocess.run(args, cwd=folder or src, env=env | (extra or {}), stdin=subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90)
        code, raw = run.returncode, run.stdout
    else:
        master, slave = pty.openpty()
        run = subprocess.Popen(args, cwd=folder or src, env=env | (extra or {}), stdin=slave, stdout=slave, stderr=slave)
        os.close(slave)
        raw, answered, limit = b'', 0, time.monotonic() + 180
        try:
            while True:
                if time.monotonic() > limit:
                    raise RuntimeError('CLI timeout / answered ' + str(answered))
                if not select.select([master], [], [], 1)[0]:
                    continue
                try:
                    part = os.read(master, 16384)
                except OSError:
                    break
                if not part:
                    break
                raw += part
                if answered < len(prompts) and prompts[answered][0].encode() in raw:
                    os.write(master, (prompts[answered][1] + '\n').encode())
                    answered += 1
            code = run.wait(timeout=5)
            if answered != len(prompts):
                raise RuntimeError('missing CLI prompt ' + str(answered))
        finally:
            os.close(master)
            if run.poll() is None:
                run.kill()
                run.wait()
    if code != want:
        raise RuntimeError('unexpected exit ' + str(code) + ', expected ' + str(want))
    return raw.decode('utf8', errors='replace').replace('\r', '')


def ctl(*args, **opts):
    return execute('mypanel', *args, **opts)


def cfg():
    return json.loads((etc/'panel.json').read_bytes())


def client(c, path='', password=None, source=None, headers=None):
    ip = '::1' if c.get('listen') == 'ipv6' else '127.0.0.1'
    origin = 'https://' + ('[::1]' if ip == '::1' else ip) + ':' + str(c['port'])
    context = ssl.create_default_context(cafile=str(etc/'server.crt'))
    with contextlib.closing(http.client.HTTPSConnection(ip, c['port'], timeout=20, context=context,
                             source_address=(source, 0) if source else None)) as conn:
        prefix = '/'+c['entry']+'/'
        if password:
            conn.request('POST', prefix+'api/login', json.dumps(dict(user=c['auth']['user'], password=password)),
                         {'Content-Type': 'application/json', 'Origin': origin, 'X-Mypanel': '1'})
        else:
            conn.request('GET', prefix+path, headers=headers or {})
        return conn.getresponse().status


def password(text):
    found = re.findall(r'^面板密码  ([\w-]{32})$', text, re.M)
    if len(found) != 1:
        raise RuntimeError('missing or repeated password')
    return found[0]


def test():
    os.umask(0o077)
    check(not os.path.lexists(base) and not os.path.lexists(shortcut), 'clean guest')
    shortcut.write_text('unrelated\n')
    execute('bash', 'install', want=1)
    check(not base.exists() and shortcut.read_text() == 'unrelated\n', 'foreign command preserved')
    shortcut.unlink()
    text = execute('bash', 'install', '--host', '127.0.0.1')
    first = cfg()
    pw = password(text)
    link = 'https://127.0.0.1:'+str(first['port'])+'/'+first['entry']+'/'
    check('安装完成' in text and 'mypanel help' in text and
          ('面板地址  '+link+'\n面板账号  '+first['auth']['user']+'\n面板密码  '+pw) in text and
          client(first, password=pw) == 200, 'three consecutive login lines, real sign in')
    st = shortcut.stat()
    check(st.st_uid == st.st_gid == 0 and st.st_mode & 0o777 == 0o755 and shortcut.read_bytes() == (src/'mypanel').read_bytes(),
          'root-owned launcher with correct content and permissions')
    check('user-info' in execute('runuser', '-u', 'nobody', '--', 'mypanel', 'help', terminal=False) and
          'sudo' in execute('runuser', '-u', 'nobody', '--', 'mypanel', 'status', terminal=False, want=1),
          'unprivileged help and privileged actions')
    check('v2.1.1' in ctl('version') and ctl() == ctl('--help') == ctl('help') and
          all(ctl('help', topic) == ctl(topic, '--help') for topic in ['update', 'reset', 'listen-ip', 'start']),
          'help, command groups and version')
    check('HTTPS' in ctl('status') and 'active' in ctl('status', 'core') and 'active' in ctl('status', 'web'),
          'core and web status')
    info = ctl('user-info')
    check(link in info and first['auth']['user'] in info and pw not in info and 'SHA-256' in info, 'user-info omits password')
    outputs = [ctl('status', terminal=False), ctl('user-info', terminal=False, want=1),
               ctl('reset', 'password', terminal=False, want=1)]
    check(not any(v in ''.join(outputs) for v in (pw, first['entry'], first['auth']['user'])) and cfg() == first,
          'no login data on redirected output')
    for args in [('status', 'unknown'), ('restart', '--all'), ('start', 'docker'), ('update', 'host', 'IPv4'),
                 ('update', 'username', 'x'), ('update', 'port', '0'), ('update', 'port', '65536'),
                 ('update', 'ips', 'not-an-address'), ('listen-ip', 'invalid')]:
        ctl(*args, want=1)
    ctl('unknown', want=2)
    ctl('update', 'password', 'ignored', want=2)
    ctl('uninstall', prompts=[('[y/N]', '')], want=1)
    check(cfg() == first, 'invalid inputs and declined uninstall leave configuration untouched')
    ctl('restart', 'web')
    ctl('stop')
    check('inactive' in ctl('status', want=2), 'stopped service status')
    ctl('start', 'all')
    ctl('restart', 'core')
    check(client(first) == 200, 'start and restart restore working HTTPS')
    ctl('backup')
    wrong = secrets.token_urlsafe(22)
    same = secrets.token_urlsafe(23)
    text = ctl('update', 'password', prompts=[('新密码（', same), ('再次输入', wrong)], want=1)
    check(same not in text and wrong not in text and first == cfg(), 'password mismatch is hidden and atomic')
    text = ctl('update', 'password', prompts=[('新密码（', same), ('再次输入', same)])
    check(same not in text and same not in (etc/'panel.json').read_text() and cfg()['auth']['user'] == first['auth']['user']
          and client(cfg(), password=same) == 200 and client(cfg(), password=pw) == 401, 'hidden custom password and old password invalidation')
    ctl('update', 'username', prompts=[('新账号', 'test_admin')])
    check(cfg()['auth']['user'] == 'test_admin' and client(cfg(), password=same) == 200, 'username change preserves password')
    new = password(ctl('reset', 'password'))
    check(client(cfg(), password=new) == 200 and cfg()['auth']['user'] == 'test_admin', 'generated password preserves username')
    with socket.socket() as busy:
        busy.bind(('127.0.0.1', 0))
        busy.listen()
        port = str(busy.getsockname()[1])
        ctl('update', 'port', port, want=1)
        check(cfg()['port'] == first['port'] and client(cfg()) == 200, 'occupied port rejected before service restart')
    ctl('update', 'port', prompts=[('新的管理端口', port)])
    check(cfg()['port'] == int(port) and client(cfg()) == 200, 'interactive port change')
    ctl('update', 'host', 'panel.test')
    check(cfg()['host'] == 'panel.test' and client(cfg()) == 200, 'address change and certificate reissue')
    ctl('reset', 'domain')
    prior = cfg()
    ctl('reset', 'entrance')
    check(cfg()['host'] == '127.0.0.1' and client(prior) == 404 and client(cfg(), password=new) == 200,
          'domain reset and old entrance invalidation')
    before = (etc/'server.crt').read_bytes()
    ctl('reset', 'https')
    check((etc/'server.crt').read_bytes() != before and client(cfg()) == 200, 'HTTPS reset keeps TLS')
    ctl('update', 'ips', '192.0.2.20')
    check(client(cfg(), source='127.0.0.2', headers={'X-Forwarded-For': '192.0.2.20'}) == 403 and client(cfg()) == 200,
          'IP filtering and local health')
    ctl('listen-ip', 'ipv6', want=1)
    ctl('reset', 'ips', prompts=[('[y/N]', 'y')])
    check(client(cfg(), source='127.0.0.2') == 200, 'clear panel IP restriction')
    ctl('listen-ip', 'ipv6')
    check('IPv6' in ctl('listen-ip') and 'https://[::1]:' in ctl('user-info') and client(cfg(), password=new) == 200,
          'IPv6-only with verified HTTPS, bracketed address and login')
    execute('./runtime/node', 'tests/audit.mjs', terminal=False)
    with socket.socket() as v4:
        check(v4.connect_ex(('127.0.0.1', cfg()['port'])) != 0, 'no IPv4 wildcard in IPv6 mode')
    ctl('listen-ip', 'ipv4')
    check('IPv4' in ctl('listen-ip') and client(cfg()) == 200, 'return to IPv4')
    ctl('restore', prompts=[('[y/N]', 'y')])
    check(cfg() == first and client(cfg(), password=pw) == 200, 'restore original identity and address')
    new = password(ctl('reset', 'account'))
    check(cfg()['auth']['user'] != first['auth']['user'] and client(cfg(), password=new) == 200, 'account reset')
    factor = base/'data/authenticator.json'
    factor.write_text(json.dumps(dict(version=1, secret='A'*32, last=0)))
    os.chown(factor, factor.parent.stat().st_uid, factor.parent.stat().st_gid)
    check(client(cfg(), password=new) == 202, 'existing factor still required')
    ctl('reset', 'mfa', prompts=[('[y/N]', 'n')], want=1)
    check(factor.exists() and client(cfg(), password=new) == 202, 'cancelled MFA recovery')
    rotated = password(ctl('reset', 'mfa', prompts=[('[y/N]', 'y')]))
    check(not factor.exists() and client(cfg(), password=rotated) == 200 and client(cfg(), password=new) == 401,
          'confirmed MFA recovery rotates credentials')
    logs = execute('journalctl', '--no-pager', '-u', 'mypanel.service', '-o', 'cat', '-n', '200', terminal=False)
    check(not any(v in logs for v in (same, pw, new, rotated, first['entry'], first['auth']['user'])), 'no secrets in unit journal')
    saved = cfg()
    ctl('uninstall', prompts=[('[y/N]', 'y')])
    check(not os.path.lexists(shortcut) and not (base/'app').exists() and cfg() == saved, 'uninstall retains data and removes command')
    execute('bash', 'install')
    check(cfg() == saved and 'active' in ctl('status'), 'reinstall restores shortcut without changing identity')
    execute('bash', 'install', 'uninstall')
    execute('bash', 'install', 'purge', '--confirm-delete-mypanel')
    check(not base.exists() and not os.path.lexists(shortcut), 'clean teardown')


if __name__ == '__main__':
    if (sys.argv[1:] != ['--isolated'] or os.getuid() != 0 or not __debug__ or
            socket.gethostname() != 'mypanel-cli-lab' or
            any(subprocess.check_output(['ip', family, 'route', 'show', 'default']) for family in ['-4', '-6'])):
        raise RuntimeError('Requires a fresh isolated mypanel-cli-lab VM with no default route')
    test()
