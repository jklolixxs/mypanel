"""Disposable mypanel-lab VM only. Never place generated credentials in test output."""
from pathlib import Path
import importlib.util
import os
import sys
import json
import re
import socket
import subprocess
import time
import secrets

if socket.gethostname() != 'mypanel-lab' or os.geteuid() != 0:
    raise RuntimeError("Use your isolated mypanel-lab VM only")
spec = importlib.util.spec_from_file_location('checks', Path(__file__).parent/'systemd.py')
checks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checks)
root = Path('/opt/mypanel')
secret = Path('/run/mypanel-lab.json')
os.umask(0o077)
def install(*args, **opts):
    out, ms = checks.run('bash', 'install', *args, **opts)
    print('PASS', args[0] if args else 'install', round(ms/1000,2), 's', flush=True)
    return out
def save(summary):
    c = checks.cfg()
    code = re.search(r'密码只显示本次，请保存到密码管理器  ([\w-]{32})', summary)
    checks.sign_in(summary)
    data = dict(user=c['auth']['user'], password=code[1], port=c['port'], entry=c['entry'])
    secret.write_text(json.dumps(data))
    secret.chmod(0o600)
def enable():
    for key in ('docker','host'):
        install('enable-'+key)
    print('PASS both optional local interfaces available', flush=True)
def verify():
    c = checks.cfg()
    data = json.loads(secret.read_text())
    assert c['entry']==data['entry'] and c['auth']['user']==data['user'] and c['port']==data['port']
    msg="密码只显示本次，请保存到密码管理器  "+data['password']+" "+c['entry']+" "+c['auth']['user']+" "+str(c['port'])
    checks.sign_in(msg)
    print('PASS unchanged address and credentials', flush=True)
if __name__=='__main__':
    op=sys.argv[1]
    if op=='install':
        assert not root.exists() and not secret.exists()
        save(install(terminal=True))
        enable()
    elif op=='upgrade':
        install('upgrade')
        verify()
    elif op=='rollback':
        install('rollback')
        verify()
    elif op=='enable':
        enable()
    elif op=='reset':
        save(install('reset',terminal=True))
    elif op=='verify':
        verify()
    elif op=='purge':
        verify()
        install('uninstall')
        install('purge','--confirm-delete-mypanel')
        secret.unlink()
        assert not root.exists() and not list(Path('/etc/systemd/system').glob('mypanel*.service'))
        print('PASS remove temporary panel',flush=True)
