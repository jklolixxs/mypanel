"""Fetch or provision the optional, version-pinned Debian 12 amd64 programs.

The browser cannot invoke this tool. No maintainer scripts or system units from the
archives are installed. Existing binaries, services and configuration stay untouched.
"""
import argparse
import hashlib
import os
from pathlib import Path
import platform
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile

BASE = 'https://openresty.org/package/debian/pool/openresty/o/'
PACKAGES = {
    'openresty-zlib.deb': (
        BASE+'openresty-zlib/openresty-zlib_1.3.2-2~bookworm1_amd64.deb',
        '5c0f0f756218a1f5b926694f910f648707c13b7249a7b68a71a31aa77cbf17ea'),
    'openresty-openssl3.deb': (
        BASE+'openresty-openssl3/openresty-openssl3_3.5.9-1~bookworm1_amd64.deb',
        '716e5df5beb0e17b7ae95215971faf24c9466b78dc3c9dcbc0c6543859dcaa46'),
    'openresty-pcre2.deb': (
        BASE+'openresty-pcre2/openresty-pcre2_10.49-1~bookworm1_amd64.deb',
        '0173dc831e4763b7946c8edbd2e6b1a8e3901bdf8c49658c9b448c53f9c23960'),
    'openresty.deb': (
        BASE+'openresty/openresty_1.31.9.1-1~bookworm1_amd64.deb',
        'c4455c2ed79371992773e12691f9ee1c5312fdc218c061bd1f94ee5dc9da72ee'),
    'xray.zip': (
        'https://github.com/XTLS/Xray-core/releases/download/v26.11.9/Xray-linux-64.zip',
        'b651f7e1d9966ee2c1b1ee1bf8b52c72771824d3065dce96bbc8bcc19ed95f82'),
}
LOCAL = Path('/usr/local')
WEB = LOCAL / 'openresty'
BIN = LOCAL / 'bin'
XRAY = BIN / 'xray'
ENV = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}


def require(ok, why):
    if not ok:
        raise ValueError(why)


def verify(path, sha):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_size < 64*1024**2, 'Invalid file ' + path.name)
    require(hashlib.sha256(path.read_bytes()).hexdigest() == sha, 'Checksum mismatch for ' + path.name)


def fetch(directory):
    # A nonempty folder can be resumed. Never replace a pre-existing file with different contents.
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        for name, (url, sha) in PACKAGES.items():
            dest = directory / name
            if not os.path.lexists(dest):
                source = Path(tmp, name)
                subprocess.run(['curl', '-q', '-fsSL', '--proto', '=https', '--proto-redir', '=https',
                                '--retry', '3', '--max-time', '180', '--max-filesize', '67108864',
                                '--output', str(source), url], check=True, timeout=760)
                verify(source, sha)
                os.link(source, dest)
            verify(dest, sha)
            print('OK', name)


def trusted(directory):
    info = directory.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not (info.st_mode & 0o022),
            'Expected a root-owned directory without group or other write access: ' + str(directory))


def install(directory):
    require(sys.platform == 'linux' and os.geteuid() == 0 and platform.machine() == 'x86_64',
            'Requires root on Debian 12 amd64')
    release = platform.freedesktop_os_release()
    require((release.get('ID'), release.get('VERSION_ID')) == ('debian', '12'), 'Requires Debian 12')
    for path in (Path('/usr'), LOCAL, BIN):
        trusted(path)
    require(not os.path.lexists(WEB) and not os.path.lexists(XRAY),
            'Existing OpenResty or Xray path. No changes made. Check the installed versions manually.')
    with tempfile.TemporaryDirectory(prefix='.mypanel-install-', dir=LOCAL) as tmp:
        tmp = Path(tmp)
        # Work only on private, verified copies. dpkg-deb must never extract a package into /.
        for name, (_, sha) in PACKAGES.items():
            source, staged = directory / name, tmp / name
            fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, 'rb') as stream:
                require(stat.S_ISREG(os.fstat(fd).st_mode), 'Expected a regular file')
                raw = stream.read(64 * 1024**2)
            require(len(raw) < 64 * 1024**2 and hashlib.sha256(raw).hexdigest() == sha, 'Invalid ' + name)
            staged.write_bytes(raw)
        destination = tmp / 'tree'
        for name in PACKAGES:
            if name.endswith('.deb'):
                subprocess.run(['/usr/bin/dpkg-deb', '-x', str(tmp/name), str(destination)],
                               cwd=tmp, env=ENV, check=True, timeout=60)
        web = destination/'usr/local/openresty'
        require((web/'nginx/sbin/nginx').is_file(), 'Missing nginx executable')
        notices = web/'mypanel-notices'
        shutil.copytree(destination/'usr/share/doc', notices)
        with zipfile.ZipFile(tmp/'xray.zip') as archive:
            (tmp/'xray').write_bytes(archive.read('xray'))
            (notices/'Xray-LICENSE').write_bytes(archive.read('LICENSE'))
        (tmp/'xray').chmod(0o755)
        for p in [web, *web.rglob('*')]:
            if not p.is_symlink():
                p.chmod(0o755 if p.is_dir() or p.stat().st_mode & 0o111 else 0o644)
        # Claim both names without following or replacing existing entries.
        WEB.mkdir(mode=0o755)
        try:
            web.rename(WEB)
            os.link(tmp/'xray', XRAY)
        except BaseException:
            if not web.exists():
                WEB.rename(web)
            else:
                WEB.rmdir()
            raise
    print('Installed the pinned programs. No system service was started.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['fetch', 'verify', 'install'])
    parser.add_argument('directory', type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    if args.action == 'fetch':
        fetch(args.directory)
    elif args.action == 'verify':
        for name, (_, sha) in PACKAGES.items():
            verify(args.directory/name, sha)
            print('OK', name)
    else:
        install(args.directory)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        sys.exit('edge-deps: ' + str(error))
