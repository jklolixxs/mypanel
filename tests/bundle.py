"""Reproducible release packager. Uses the Python standard library only."""
import argparse
import gzip
import hashlib
import io
from pathlib import Path
import tarfile

ROOT = Path(__file__).resolve().parent.parent
NODE = 'node-v24.24.0-linux-x64'
ARCHIVE = 'e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17'
CADDY = '5b8cb7faf8726a2028ad96a66e54e6e81e8f361bc6175e5d22bbd997cc5177fb'
CORE = [line.split('  ', 1)[1] for line in (ROOT/'SHA256SUMS').read_text().splitlines()]
if any(not (ROOT/p).resolve().is_relative_to(ROOT) or (ROOT/p).is_symlink() for p in CORE):
    raise ValueError('Expected only local regular files')
EXTRAS = ['README.md'] + sorted(p.relative_to(ROOT).as_posix() for folder in ('tests', 'tools', 'docs')
    for p in (ROOT/folder).glob('*') if not p.is_symlink() and p.is_file() and
    p.suffix in ('.py', '.md', '.txt', '.json', '.cjs', '.mjs', '.sh'))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def sums(files):
    return ''.join(digest(data)+'  '+name+'\n' for name, data in files.items()).encode()


def package(output, runtime=None, caddy=None):
    files = {f: (ROOT/f).read_bytes() for f in CORE}
    if sums(files) != (ROOT/'SHA256SUMS').read_bytes():
        raise ValueError('Source checksum mismatch')
    if runtime:
        if digest(runtime.read_bytes()) != ARCHIVE:
            raise ValueError('Runtime checksum mismatch')
        with tarfile.open(runtime, 'r:xz') as node:
            for dest, src in [('runtime/node', 'bin/node'), ('runtime/LICENSE', 'LICENSE')]:
                member = node.getmember(NODE + '/' + src)
                if not member.isfile():
                    raise ValueError('Invalid runtime')
                files[dest] = node.extractfile(member).read()
        if not caddy or digest(caddy.read_bytes()) != CADDY:
            raise ValueError('Missing Caddy or checksum mismatch')
        with tarfile.open(caddy, 'r:gz') as web:
            for dest, src in [('runtime/caddy', 'caddy'), ('runtime/CADDY-LICENSE', 'LICENSE')]:
                member = web.getmember(src)
                if not member.isfile():
                    raise ValueError('Invalid Caddy distribution')
                files[dest] = web.extractfile(member).read()
        for service in ('mypanel', 'mypanel-docker', 'mypanel-host', 'mypanel-web', 'mypanel-edge'):
            name = service+'.service'
            files[name] = files[name].replace(b'ExecStart=/usr/bin/', b'ExecStart=/opt/mypanel/app/runtime/')
    files['SHA256SUMS'] = sums(files)
    for extra in EXTRAS:
        files[extra] = (ROOT/extra).read_bytes()
    with output.open('xb') as out, gzip.GzipFile(filename='', fileobj=out, mode='wb',
                                                mtime=0, compresslevel=6) as gz:
        with tarfile.open(fileobj=gz, mode='w', format=tarfile.USTAR_FORMAT) as tar:
            for name, data in files.items():
                info = tarfile.TarInfo('mypanel/'+name)
                info.size = len(data)
                info.mode = 0o755 if name in ('install', 'runtime/node', 'runtime/caddy') else 0o644
                tar.addfile(info, io.BytesIO(data))
    with tarfile.open(output, 'r:gz') as tar:
        if tar.getnames() != ['mypanel/'+name for name in files]:
            raise ValueError('Unexpected archive contents')
        for entry in tar:
            if not entry.isfile() or tar.extractfile(entry).read() != files[entry.name[8:]]:
                raise ValueError('Archive readback failed')
    checksum = digest(output.read_bytes())+'  '+output.name+'\n'
    output.with_name(output.name+'.sha256').write_bytes(checksum.encode())
    print(checksum, end='')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('output', type=Path)
    parser.add_argument('--runtime', type=Path)
    parser.add_argument('--caddy', type=Path)
    args = parser.parse_args()
    package(args.output, args.runtime, args.caddy)
