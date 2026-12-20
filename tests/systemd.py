"""Destructive only to a NEW disposable mypanel instance in an isolated netns.

Run as root with unshare --net python3 -I tests/systemd.py --isolated.
Requires bash, iproute2, systemd, OpenSSL, Python 3.10+ and util-linux.
"""
import hashlib
import http.client
import json
import os
from pathlib import Path
import pty
import re
import shutil
import ssl
import subprocess
import sys
import tempfile
import time

SRC = Path(__file__).resolve().parent.parent
ROOT = Path('/opt/mypanel')
UNIT = Path('/etc/systemd/system/mypanel.service')
NAME = UNIT.name
PANEL = ROOT/'etc/panel.json'
PLAN = []
SECRETS = []
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C.UTF-8', 'HOME': '/root'}


def check(ok, message):
    if not ok:
        raise RuntimeError(message)
    print('PASS', message, flush=True)


def run(*cmd, cwd=SRC, terminal=False, expected=0):
    start = time.monotonic()
    master, slave = pty.openpty() if terminal else (None, None)
    try:
        r = subprocess.run(cmd, cwd=cwd, stdin=subprocess.DEVNULL, env=ENV,
                           stdout=slave if terminal else subprocess.PIPE,
                           stderr=subprocess.STDOUT, timeout=180)
        if terminal:
            os.close(slave)
            slave = None
            try:
                raw = os.read(master, 8192)
            except OSError:
                raw = b''
        else:
            raw = r.stdout
        text = raw.decode(errors='replace')
    finally:
        if terminal:
            os.close(master)
            if slave is not None:
                os.close(slave)
    if r.returncode != expected:
        for line in text.splitlines():
            if line.startswith(('mypanel  ', 'FAIL ', '缺少 ', '需要 Linux', '安装清单校验失败',
                                '执行 ', 'Node.js 无法运行', '离线包要求')):
                print(line[:160], flush=True)
        raise RuntimeError('failed ' + Path(str(cmd[0])).name + ' exit=' + str(r.returncode))
    return text, round((time.monotonic()-start)*1000, 2)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def cfg():
    return json.loads(PANEL.read_text())


def password_from_summary(summary):
    # Keep the legacy label for the v2.0.1 and v2.1.0 upgrade fixtures.
    match = re.search(r'(?:面板密码|密码只显示本次，请保存到密码管理器)  ([\w-]{32})', summary)
    if not match:
        raise RuntimeError('Missing one-time terminal password')
    return match[1]


def sign_in(summary):
    c = cfg()
    pw = password_from_summary(summary)
    check(c['entry'] in summary and c['auth']['user'] in summary and
          str(c['port']) in summary, 'one-time terminal summary')
    SECRETS.extend([pw, c['entry'], c['auth']['user'], c['auth']['digest']])
    context = ssl.create_default_context(cafile=str(ROOT/'etc/server.crt'))
    base = '/'+c['entry']+'/api/'
    conn = http.client.HTTPSConnection('127.0.0.1', c['port'], context=context, timeout=30)
    headers = {'X-Mypanel': '1', 'Content-Type': 'application/json',
               'Origin': 'https://127.0.0.1:'+str(c['port'])}

    def request(method, endpoint, body=None):
        conn.request(method, base+endpoint, json.dumps(body) if body is not None else None, headers)
        res = conn.getresponse()
        return res, res.read()

    try:
        res, _ = request('POST', 'login', {'user': c['auth']['user'], 'password': pw})
        check(res.status == 200, 'real service login')
        headers['Cookie'] = res.getheader('Set-Cookie').split(';')[0]
        SECRETS.append(headers['Cookie'].split('=')[1])
        res, data = request('GET', 'session')
        headers['X-CSRF-Token'] = json.loads(data)['csrf']
        SECRETS.append(headers['X-CSRF-Token'])
        res, data = request('GET', 'overview')
        info = json.loads(data)
        check(res.status == 200 and all(info[k] for k in ('disk', 'memory', 'load')),
              'real Linux metrics')
        if (ROOT/'app/lib/manage.mjs').exists() and os.stat('/proc/1/ns/net').st_ino != os.stat('/proc/self/ns/net').st_ino:
            def action(op, **values):
                res, payload = request('POST', 'action', {'op':op,'input':values})
                if res.status != 200:
                    raise RuntimeError('action '+op+' returned '+str(res.status))
                return json.loads(payload)['result']
            summary = action('home.summary')
            check(not summary['caps']['host'] and not summary['caps']['docker'], 'management remains opt-in')
            check(isinstance(action('monitor.series', range='live'),list), 'live monitor API')
            if (ROOT/'app/runtime/caddy').exists():
                name = 'demo-sample'
                rows = action('sites.list')['rows']
                if not rows:
                    action('sites.save', name=name, domains='mypanel-test.invalid', port=18366, type='static')
                rows = action('sites.list')['rows']
                check(len(rows)==1 and rows[0]['name']==name and '200' in action('sites.check', id=rows[0]['id']),
                      'isolated static website via management API')
        check(request('POST', 'logout', {})[0].status == 204 and
              request('GET', 'session')[0].status == 401, 'real logout')
    finally:
        conn.close()


def absent():
    units = [UNIT, *(UNIT.parent / ('mypanel-' + k + '.service') for k in ('web', 'docker', 'host', 'edge'))]
    return (not os.path.lexists(ROOT)
            and all(not os.path.lexists(unit) and not os.path.lexists(str(unit)+'.d')
                    and not os.path.lexists(str(unit)+'.new')
                    and run('systemctl', 'show', '--value', '-p', 'LoadState', unit.name)[0].strip() == 'not-found'
                    for unit in units)
            and all(not os.path.lexists('/run/mypanel-'+k) for k in ('host', 'docker', 'edge', 'gateway'))
            and all(subprocess.run(['getent', k, 'mypanel'], env=ENV, stdout=subprocess.DEVNULL,
                                   timeout=10).returncode == 2 for k in ('passwd', 'group')))


def bench(node, mode, install_ms):
    c = cfg()
    context = ssl.create_default_context(cafile=str(ROOT/'etc/server.crt'))
    times = []
    for _ in range(3):
        run('systemctl', 'reset-failed', NAME)
        start = time.monotonic()
        run('systemctl', 'restart', NAME)
        while True:
            conn = http.client.HTTPSConnection('127.0.0.1', c['port'], context=context, timeout=2)
            try:
                conn.request('GET', '/'+c['entry']+'/health')
                if conn.getresponse().status != 204:
                    raise RuntimeError('health check')
                break
            except ConnectionRefusedError:
                if time.monotonic()-start > 8:
                    raise RuntimeError('service start timeout')
                time.sleep(.01)
            finally:
                conn.close()
        times.append(round((time.monotonic()-start)*1000, 2))
    r = subprocess.run([node, 'tests/bench.mjs'], cwd=SRC, env=ENV, input=SECRETS[0].encode(),
                       capture_output=True, timeout=45, check=True)
    summary = json.loads(r.stdout)
    summary.update(mode=mode, installMs=install_ms, restartMs=times)
    print('BENCH', json.dumps(summary), flush=True)


def main():
    mode = sys.argv[2] if len(sys.argv) == 3 else None
    if (sys.argv[1:2] != ['--isolated'] or len(sys.argv) > 3 or
            mode not in (None, '--bench') or os.getuid() != 0):
        raise RuntimeError('explicit --isolated and root required')
    check(os.stat('/proc/1/ns/net').st_ino != os.stat('/proc/self/ns/net').st_ino and
          run('ip', '-o', 'link', 'show')[0].count('\n') == 1, 'separate network namespace')
    run('ip', 'link', 'set', 'lo', 'up')
    check(absent(), 'clean systemd target')
    run('bash', '-n', 'install')
    run('bash', 'install', '--dry-run')
    with tempfile.TemporaryDirectory(prefix='mypanel-systemd-', dir='/root') as workspace:
        stage = Path(workspace)
        names = [line.split('  ', 1)[1] for line in (SRC/'SHA256SUMS').read_text().splitlines()]
        for name in names:
            if not (SRC/name).resolve().is_relative_to(SRC):
                raise RuntimeError('unexpected source')
            (stage/name).parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            shutil.copy2(SRC/name, stage/name)
        services = sorted(stage.glob('mypanel*.service'))
        check({unit.name for unit in services} == {NAME, 'mypanel-web.service', 'mypanel-edge.service',
                                                   'mypanel-docker.service', 'mypanel-host.service'}
              and all(unit.read_text().count('[Service]\n') == 1 for unit in services),
              'expected service definitions')
        for service in services:
            service.write_text(service.read_text().replace(
                '[Service]\n', '[Service]\nNetworkNamespacePath=/proc/'+str(os.getpid())+'/ns/net\n'))

        def seal():
            (stage/'SHA256SUMS').write_text(''.join(sha(stage/n)+'  '+n+'\n' for n in names))

        def install(*args, **opts):
            return run('bash', 'install', *args, cwd=stage, **opts)

        def cleanup():
            if (ROOT/'private/owner').is_file():
                install('uninstall')
                install('purge', '--confirm-delete-mypanel')

        seal()
        node = str(stage/'runtime/node') if 'runtime/node' in names else '/usr/bin/node'
        try:
            summary, ms = install(terminal=True)
            PLAN.append(('install', ms))
            check(os.stat('/proc/'+run('systemctl', 'show', '-p', 'MainPID', '--value', NAME)[0].strip()
                          +'/ns/net').st_ino == os.stat('/proc/self/ns/net').st_ino,
                  'service is confined to test network')
            if (stage/'runtime/caddy').exists():
                webpid = run('systemctl', 'show', '-p', 'MainPID', '--value', 'mypanel-web.service')[0].strip()
                check(os.stat('/proc/'+webpid+'/ns/net').st_ino == os.stat('/proc/self/ns/net').st_ino,
                      'website service is confined to test network')
                check(not any((UNIT.parent/('mypanel-'+kind+'.service')).exists() for kind in ('host','docker','edge')),
                      'privileged managers and optional gateway absent by default')
            check(run('systemctl', 'is-enabled', NAME)[0].strip() == 'enabled', 'enabled')
            verified = run('systemd-analyze', '--man=no', 'verify', *(str(SRC/f.name) for f in services))[0]
            check('mypanel' not in verified.lower(), 'all five unmodified release units verified')
            if verified.strip():
                print('Unrelated systemd diagnostics:', len(verified.splitlines()))
            sign_in(summary)
            out, _ = run('bash', str(ROOT/'app/install'), 'status')
            check('服务运行正常' in out and not any(s in out for s in SECRETS),
                  'installed controller works without source and redacts redirected output')
            print(run(node, 'tests/audit.mjs')[0].strip(), flush=True)
            if mode:
                bench(node, mode, ms)
                return
            before = [sha(ROOT/'etc'/n) for n in ('panel.json', 'server.crt', 'server.key')]
            pid = run('systemctl', 'show', '-p', 'MainPID', '--value', NAME)[0]
            again, _ = install(terminal=True)
            check(SECRETS[0] not in again and before == [sha(ROOT/'etc'/n) for n in
                  ('panel.json', 'server.crt', 'server.key')] and
                  pid == run('systemctl', 'show', '-p', 'MainPID', '--value', NAME)[0],
                  'rerun keeps PID, certificate and credentials')
            start = time.monotonic()
            run('systemctl', 'restart', NAME)
            for _ in range(60):
                if subprocess.run(['bash', 'install', 'status'], cwd=stage, env=ENV,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90).returncode == 0:
                    break
                time.sleep(.1)
            else:
                raise RuntimeError('status failed after restart')
            PLAN.append(('restart_and_status', round((time.monotonic()-start)*1000, 2)))
            install('backup')
            install('reset', expected=1)
            summary, _ = install('reset', terminal=True)
            check(sha(PANEL) != before[0], 'reset changed account')
            sign_in(summary)
            install('renew', '--host', 'panel.example.org')
            check(sha(ROOT/'etc/server.crt') != before[1], 'new certificate')
            install('restore')
            check(sha(PANEL) == before[0] and sha(ROOT/'etc/server.crt') == before[1], 'restore')
            old = sha(stage/'server.mjs')
            pristine = (stage/'server.mjs').read_bytes()
            (stage/'server.mjs').write_text('process.exit(1);\n')
            seal()
            install('upgrade', expected=1)
            install('status')
            check(sha(ROOT/'app/server.mjs') == old and sha(PANEL) == before[0] and
                  not (ROOT/'private/txn').exists(), 'automatic recovery from candidate startup failure')
            (stage/'server.mjs').write_bytes(pristine)
            with (stage/'server.mjs').open('a') as f:
                f.write('\n// test candidate\n')
            install('upgrade', expected=1)
            seal()
            install('upgrade')
            check(sha(ROOT/'app/server.mjs') != old, 'upgrade to verified candidate')
            run('bash', str(ROOT/'app/install'), 'rollback')
            check(sha(ROOT/'app/server.mjs') == old and sha(PANEL) == before[0], 'rollback')
            logs = run('journalctl', '-q', '-u', NAME, '-n', '200', '-o', 'cat', '--no-pager')[0]
            logs += run('journalctl', '-q', '-u', 'mypanel-web.service', '-n', '200', '-o', 'cat', '--no-pager')[0]
            check('HTTPS ready' in logs and not any(secret in logs for secret in SECRETS),
                  'no cleartext credentials, paths, CSRF or session tokens in unit journal')
            install('uninstall')
            check(not UNIT.exists() and not (ROOT/'app').exists() and sha(PANEL) == before[0],
                  'default uninstall retains configuration')
            install('purge', expected=1)
            install()
            check(sha(PANEL) == before[0], 'reinstall retains credentials')
        finally:
            cleanup()
            check(absent(), 'confirmed purge removed unit, account, group and install root')
        print('TIMING ms', json.dumps(dict(PLAN)))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        import traceback
        print('FAIL systemd test at', traceback.extract_tb(exc.__traceback__)[-1].lineno,
              str(exc) if isinstance(exc, RuntimeError) else type(exc).__name__)
        sys.exit(1)
