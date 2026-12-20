"""Validate release consistency without unpacking or executing the packages."""
from pathlib import Path, PurePosixPath
import argparse
import hashlib
import posixpath
import re
import sys
import tarfile
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
ALLOWED_MODES = {'install', 'runtime/node', 'runtime/caddy'}
BINARIES = {'runtime/node', 'runtime/caddy'}
RUNTIME = BINARIES | {'runtime/LICENSE', 'runtime/CADDY-LICENSE'}
SERVICES = {'mypanel.service', 'mypanel-web.service', 'mypanel-host.service', 'mypanel-docker.service', 'mypanel-edge.service'}


def check(valid, error):
    if not valid:
        raise ValueError(error)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_documentation(entries):
    links = 0
    headings = {}
    for member in entries:
        if member.endswith('.md'):
            text = entries[member].decode()
            headings[member] = {re.sub(r'[^\w -]', '', h.lower()).strip().replace(' ', '-')
                                for h in re.findall(r'^#{1,6}\s+(.+?)$', text, re.MULTILINE)}
    for member in headings:
        text = entries[member].decode()
        for link in re.findall(r'\[[^]]+\]\(([^)]+)\)', text):
            data = urlsplit(link)
            if data.scheme:
                check(data.scheme == 'https' and data.netloc, 'Unexpected external link in ' + member)
                continue
            target = member if not data.path else posixpath.normpath(
                posixpath.join(posixpath.dirname(member), unquote(data.path)))
            check(not data.netloc and target in entries, 'Missing relative file ' + link + ' in ' + member)
            if data.fragment:
                check(unquote(data.fragment) in headings.get(target, set()), 'Missing heading ' + link + ' in ' + member)
            links += 1
    return links


def check_content(name, data):
    p = PurePosixPath(name)
    check(name == p.as_posix() and not p.is_absolute() and '..' not in p.parts and '\\' not in name, 'Invalid name')
    check(not any(s in ('node_modules', '__pycache__', 'preview', 'history-v1', '.git', 'etc', 'private', '.ssh', 'data')
                  or s.startswith('.') for s in p.parts), 'Unwanted directory in ' + name)
    check(p.suffix.lower() not in ('.key', '.pem', '.crt', '.der', '.p12', '.env', '.log', '.db', '.sqlite',
                                   '.ndjson', '.zip', '.tar', '.gz', '.tgz', '.qcow2', '.iso', '.exe'), 'Unwanted file ' + name)
    if name in BINARIES:
        check(data.startswith(b'\x7fELF\x02\x01') and data[18:20] == b'\x3e\x00', 'Expected x64 ELF ' + name)
        return
    s = data.decode()
    check('\x00' not in s and '\r\n' not in s, 'Nonportable text in ' + name)
    check(not re.search(r'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----\s*[A-Za-z0-9+/=]{40,}', s),
          'Unexpected private material in ' + name)
    check(not re.search(r'(?:https?|ssh)://[^@\s/:]{2,}:[^@\s/]{8,}@', s),
          'Unexpected inline credential in ' + name)
    check(not re.search(r'(?<![a-zA-Z0-9_\\])[A-Z]:[\\/]+[a-z0-9_. -]+[\\/]|\.mypanel-(?:build|qa)-[0-9]{8}', s, re.I),
          'Local build path in ' + name)


def read_package(path, binary):
    blob = path.read_bytes()
    expected = path.with_name(path.name + '.sha256').read_bytes()
    check(expected == (digest(blob) + '  ' + path.name + '\n').encode(), 'Archive checksum disagreement')
    entries = {}
    with tarfile.open(path, 'r:gz') as archive:
        for entry in archive:
            check(entry.isfile() and entry.name.startswith('mypanel/') and entry.uid == entry.gid == entry.mtime == 0,
                  'Unexpected member type or metadata')
            name = entry.name[8:]
            check(name and name not in entries and entry.size <= 256 * 1024**2, 'Unexpected or duplicate member')
            check(entry.mode == (0o755 if name in ALLOWED_MODES else 0o644), 'Unexpected permissions on ' + name)
            data = archive.extractfile(entry).read()
            check_content(name, data)
            entries[name] = data
    check((set(entries) & RUNTIME) == (RUNTIME if binary else set()), 'Unexpected runtime selection')
    inventory = {}
    for line in entries['SHA256SUMS'].decode().splitlines():
        sha, name = line.split('  ', 1)
        check(name in entries and name not in inventory and sha == digest(entries[name]), 'Invalid manifest member ' + name)
        inventory[name] = sha
    excluded = {v for v in entries if v in ('SHA256SUMS', 'README.md') or v.startswith(('tools/', 'tests/', 'docs/'))}
    check(set(inventory) == set(entries) - excluded, 'Manifest membership disagreement')
    check(all(name in inventory for name in SERVICES | {'install', 'mypanel', 'LICENSE', 'NOTICE.md', 'vendor/NOTICE.txt'}),
          'Missing mandatory files')
    check({'README.md', 'tests/bundle.py', 'tests/systemd.py', 'tests/cli-systemd.py', 'tools/package-lock.json',
           'docs/openresty-xray.md', 'tools/edge-deps.py', 'tests/edge-api.mjs', 'tests/edge-linux.mjs',
           'tests/edge-browser.cjs', 'tests/edge-fixture.mjs', 'tests/edge-systemd.py', 'tests/edge-upgrade.py',
           'docs/guide.md', 'docs/scope.md', 'docs/security.md', 'docs/verification.md', 'docs/checks-v2.txt'} <= excluded,
          'Missing documentation, test or build inputs')
    for f in SERVICES:
        prefix = b'/opt/mypanel/app/runtime/' if binary else b'/usr/bin/'
        exe = b'caddy' if f == 'mypanel-web.service' else b'node'
        check(entries[f].count(b'ExecStart=' + prefix + exe + b' ') == 1, 'Unexpected service path ' + f)
    if binary:
        for exe in BINARIES:
            check(inventory[exe].encode() in entries['install'], 'Interpreter digest disagrees with installer')
    links = check_documentation(entries)
    print('PASS', path.name, len(entries), 'files,', len(inventory), 'manifest members,', links, 'local documentation links')
    print('SHA256SUMS', digest(entries['SHA256SUMS']))
    return entries


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('linux_x64', type=Path)
    parser.add_argument('--compare-tree', action='store_true', help='also check adjacent source files')
    args = parser.parse_args()
    source = read_package(args.source, False)
    binary = read_package(args.linux_x64, True)
    check(set(source) | RUNTIME == set(binary), 'Package filenames disagree')
    for f, raw in source.items():
        if args.compare_tree:
            check(raw == (ROOT / f).read_bytes(), 'Source tree mismatch in ' + f)
        if f == 'SHA256SUMS':
            continue
        if f in SERVICES:
            raw = raw.replace(b'ExecStart=/usr/bin/', b'ExecStart=/opt/mypanel/app/runtime/')
        check(raw == binary[f], 'Non-runtime difference in ' + f)
    print('PASS archive pair differs only in runtime, service paths and manifest')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, FileNotFoundError, tarfile.TarError) as exc:
        sys.exit('FAIL ' + str(exc))
