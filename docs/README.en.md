# mypanel

[简体中文](../README.md) · [Download v2.1.0](https://github.com/jklolixxs/mypanel/releases/tag/v2.1.0) · [License](../LICENSE)

mypanel is a self-hosted control panel for one Linux server. It provides a Chinese-language web interface for sites, Caddy reverse proxies, TLS certificates, Docker and Compose, MySQL, PostgreSQL, Redis, MongoDB, file management, monitoring and scheduled backups.

[View the dashboard](https://github.com/jklolixxs/mypanel/blob/v2.1.0/preview/01-home.png) · [Browse all screenshots](https://github.com/jklolixxs/mypanel/tree/v2.1.0/preview)

## Optional OpenResty and Xray integration

Version 2.1.0 adds **网站 → Xray 联动** for status, validated edits, start, stop, restart, event logs and one-version rollback. The optional service manages dedicated REALITY / Vision and XHTTP listeners. It keeps the panel on its original management port and leaves existing Caddy websites in place. TCP 443 must be available. The first configuration is saved in a stopped state and defaults to loopback.

OpenResty and Xray require separate installation and explicit authorization. The [deployment guide](openresty-xray.md#部署) includes a pinned installer for Debian 12 amd64. [View the new page](https://github.com/jklolixxs/mypanel/blob/v2.1.0/preview/35-xray.png).

## Install on a fresh server

The offline archive targets x86-64 Linux with glibc, a running systemd 247 or newer, Bash, OpenSSL 3, GNU coreutils, grep, flock, getent, account management tools and an executable `/opt`. The download below needs curl and tar. Node.js and Caddy are bundled. Docker and host management are optional and disabled on first install.

**Restrict inbound connections before installation.** Keep SSH available. The panel starts listening on all IPv4 interfaces on a randomly selected port. Allow only trusted administrators to reach that port.

Replace `panel.example.org` with your management hostname or IPv4 address. Run these commands from a private interactive Bash session. The example assumes a fresh installation and a user with sudo access.

```bash
(
  set -eu
  umask 077
  host=panel.example.org
  test "$host" != panel.example.org || { echo 'Set host to your management hostname or IPv4 first.'; exit 1; }
  work=$(mktemp -d "$HOME/mypanel-v2.1.0.XXXXXXXX")
  cd "$work"
  printf 'Installer directory: %s\n' "$work"
  file=mypanel-v2.1.0-linux-x64.tar.gz
  url=https://github.com/jklolixxs/mypanel/releases/download/v2.1.0
  curl -fL --proto '=https' --proto-redir '=https' --retry 3 -o "$file" "$url/$file"
  curl -fL --proto '=https' --proto-redir '=https' --retry 3 -o "$file.sha256" "$url/$file.sha256"
  sha=$(awk -v name="$file" '$2 == name { print $1 }' "$file.sha256")
  [[ "$sha" =~ ^[0-9a-f]{64}$ ]]
  printf '%s  %s\n' "$sha" "$file" | sha256sum --check --strict -
  tar -xzf "$file"
  cd mypanel
  bash install --dry-run --host "$host"
  if [ "$(id -u)" -eq 0 ]; then
    bash install --host "$host"
  else
    sudo bash install --host "$host"
  fi
)
```

Save the complete HTTPS address, account name, one-time password and certificate fingerprint in a private place. Compare the certificate fingerprint over your trusted SSH connection before signing in. The random path and trailing slash are required. The root URL returns 404.

```bash
sudo bash /opt/mypanel/app/install status
sudo openssl x509 -in /opt/mypanel/etc/server.crt -noout -fingerprint -sha256 -dates
```

## Source and updates

```bash
git clone https://github.com/jklolixxs/mypanel.git
cd mypanel
git switch --detach v2.1.0
sha256sum --check --strict SHA256SUMS
```

The source tree requires `/usr/bin/node` 22.18 or newer for installation and `/usr/bin/caddy` for website management. Pulling changes into a clone leaves the installed service untouched. Before upgrading, back up the panel configuration, sites, databases and volumes separately. Run `sudo bash install upgrade` from a freshly verified release directory. `sudo bash install rollback` switches to the previous program if available. Program rollback does not restore business data.

See the [installation manual](install.md), [operator guide](guide.md), [security model](security.md) and [release checks](build.md) in Chinese. This independent project is distributed under GPL v3. See the [upstream and third-party notices](../NOTICE.md).
