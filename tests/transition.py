"""Destructive lifecycle exercises only for the same isolated QEMU guest as lab.py."""
from pathlib import Path
import importlib.util
import json
import sys
import os
import socket
import subprocess
import time

assert socket.gethostname() == 'mypanel-lab' and os.geteuid() == 0
spec = importlib.util.spec_from_file_location("lab", Path(__file__).parent/'lab.py')
lab = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lab)
root, secret = lab.root, lab.secret
run, check = lab.checks.run, lab.checks.check
source=lab.checks.SRC
def active(service):
    return subprocess.run(['systemctl','is-active','--quiet',service+'.service'],check=False).returncode==0
def states(v2,aux=False):
    assert active('mypanel')
    assert active('mypanel-web')==v2
    for name in ('host','docker'):
        assert active('mypanel-'+name)==aux
    check(True, 'core, web, docker and host activation states')
def site():
    response=run('curl','--max-time','60','--noproxy','*','-fsS','-H','Host: blog.test:18552','http://127.0.0.1:18552/')[0]
    check("城市日记" in response,'proxied WordPress site retained')
def members():
    files=['data/state/sites.json','data/state/tasks.json','private/docker/state/databases.json','private/docker/state/applications.json','private/docker/state/backups.json','etc/server.crt','data/files/sites/landing/index.html']
    return {k:lab.checks.sha(root/k) for k in files}
def lifecycle():
    lab.verify()
    states(True,True);site()
    for name in ('docker','host'):
        lab.install('disable-'+name)
        assert not active('mypanel-'+name)
        assert not Path('/run/mypanel-'+name+'/control.sock').exists()
    states(True,False);site()
    lab.enable()
    states(True,True)
    current=members()
    lab.install('uninstall')
    check(not (root/'app').exists() and not active('mypanel') and not active('mypanel-web'),'normal uninstall removed all services')
    check(current==members(),'uninstall retains the website root, records, backups and certificate')
    out=lab.install('purge','--confirm-delete-mypanel',expected=1)
    assert '仍有容器挂载' in out and members()==current
    check(True,'purge refuses to orphan mounted resources')
    lab.install()
    lab.verify()
    if not active('mypanel-docker'):lab.enable()
    states(True,True);site()
    check(current==members(),'reinstall retains CMS, tasks, certificate, DB, files and backup index')
def enroll():
    node=str(source/'runtime/node')
    run(node,'tests/factor-live.mjs','enable')
    factor=root/'data'/'authenticator.json'
    check(factor.is_file() and factor.stat().st_mode&0o777==0o600,'two-step enrollment on Linux stores a private file')
    state=lab.checks.sha(factor)
    out=lab.install('reset',terminal=True)
    assert state==lab.checks.sha(factor)
    code=lab.re.search(r'密码只显示本次，请保存到密码管理器  ([\w-]{32})',out)
    assert code
    secret.write_text(json.dumps({'password':code[1]}))
    run(node,'tests/factor-live.mjs','required')
    check(True,'ordinary account reset retains two-step login')
    return state

def recover_login():
    lab.install('reset','--clear-totp',expected=1)
    assert (root/'data/authenticator.json').exists()
    lab.save(lab.install('reset','--clear-totp',terminal=True))
    check(not (root/'data/authenticator.json').exists(),'explicit recovery requires terminal, rotates credentials and clears enrollment')

def migrate():
    assert not root.exists() and not secret.exists()
    old=Path('/root/legacy/mypanel')
    summary,_=run('bash','install',terminal=True,cwd=old)
    lab.save(summary)
    states(False);lab.verify()
    lab.install('upgrade')
    states(True);lab.verify()
    state=enroll()
    lab.install('rollback',expected=1)
    assert lab.checks.sha(root/'data/authenticator.json')==state
    states(True)
    check(True,'downgrade to a build without two-step login refused while bound')
    recover_login()
    note=root/'data'/'state'/'memo.json'
    token={'content':'v2-rollback-preserves-this'}
    run('runuser','--user','mypanel','--','/bin/sh','-c','umask 077; printf "%s" \'{"content":"v2-rollback-preserves-this"}\' > /opt/mypanel/data/state/memo.json')
    digest=lab.checks.sha(root/'etc/server.crt')
    lab.install('rollback')
    states(False);lab.verify()
    assert not (root/'app/lib').exists()
    assert lab.checks.sha(root/'etc/server.crt')==digest
    assert json.loads(note.read_text())==token
    check(True,'v2 to v1 rollback, data and HTTPS certificate retained')
    lab.install('rollback')
    states(True);lab.verify()
    assert json.loads(note.read_text())==token
    assert lab.checks.sha(root/'etc/server.crt')==digest
    check(True,'v1 to v2 roll forward restores management and same credential')
    lab.install('uninstall')
    lab.install('purge','--confirm-delete-mypanel')
    secret.unlink()
    assert not root.exists()
if __name__=='__main__':
    {'reinstall':lifecycle,'v1':migrate}[sys.argv[1]]()
