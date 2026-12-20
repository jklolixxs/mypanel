# mypanel

[简体中文](../README.md) · [Download v2.1.1](https://github.com/jklolixxs/mypanel/releases/tag/v2.1.1) · [License](../LICENSE)

mypanel is a self-hosted control panel for one Linux server. It provides a Chinese-language web interface for sites, Caddy reverse proxies, TLS certificates, Docker and Compose, MySQL, PostgreSQL, Redis, MongoDB, file management, monitoring and scheduled backups.

[View the dashboard](https://github.com/jklolixxs/mypanel/blob/v2.1.0/preview/01-home.png) · [Browse all screenshots](https://github.com/jklolixxs/mypanel/tree/v2.1.0/preview)

## Install on a fresh server

The offline archive targets x86-64 Linux with glibc, a running systemd 247 or newer, Bash, OpenSSL 3, GNU coreutils, grep, flock, getent, account management tools and an executable `/opt`. The download below needs curl and tar. Node.js and Caddy are bundled. Docker and host management are optional and disabled on first install.

**Restrict inbound connections before installation.** Keep SSH available. The panel starts listening on all IPv4 interfaces on a randomly selected port. Allow only trusted administrators to reach that port.

Run this one line in a private, interactive SSH terminal as root or a user with sudo access. Press Enter to use the detected local IPv4 address, or type a reachable IPv4 address or hostname. Behind NAT, the local address may only be reachable from the private network.

```bash
bash -c "$(curl -fsSL 'https://raw.githubusercontent.com/jklolixxs/mypanel/main/install.sh')"
```

[Read the script](https://raw.githubusercontent.com/jklolixxs/mypanel/main/install.sh) · [Manual or offline installation](install.md#安装到目标-linux-主机) · [Upgrading an existing installation](#source-and-updates)

The command runs the script from `main`. It downloads the v2.1.1 Linux archive, checks the pinned SHA-256 digest and runs a preflight check before installing. If `/opt/mypanel` already exists, installation stops. To inspect the script first, save it locally and review it before running `bash install.sh`.

Save the complete HTTPS address, account name, one-time password and certificate fingerprint in a private place. Compare the certificate fingerprint over your trusted SSH connection before signing in. The random path and trailing slash are required. The root URL returns 404.

```bash
mypanel help
sudo mypanel status
sudo mypanel user-info
sudo openssl x509 -in /opt/mypanel/etc/server.crt -noout -fingerprint -sha256 -dates
```

The [CLI reference](cli.md) covers service control, address changes and recovery. Use `sudo mypanel update host` to correct the address or `sudo mypanel update password` to set a password using a hidden prompt. Only the first login summary shows the generated password.

## Optional OpenResty and Xray integration

Version 2.1.0 adds **网站 → Xray 联动** for status, validated edits, start, stop, restart, event logs and one-version rollback. The optional service manages dedicated REALITY / Vision and XHTTP listeners. It keeps the panel on its original management port and leaves existing Caddy websites in place. TCP 443 must be available. The first configuration is saved in a stopped state and defaults to loopback.

OpenResty and Xray require separate installation and explicit authorization. The [deployment guide](openresty-xray.md#部署) includes a pinned installer for Debian 12 amd64. [View the new page](https://github.com/jklolixxs/mypanel/blob/v2.1.0/preview/35-xray.png).

## Source and updates

If you already have mypanel v2.1.0, back up your panel and business data before running this command. Confirm the upgrade during a maintenance window. It restarts the panel and associated services and keeps the existing address and credentials.

```bash
bash -c "$(curl -fsSL 'https://raw.githubusercontent.com/jklolixxs/mypanel/main/install.sh')" mypanel --upgrade
```

To inspect the source code, run the following commands.

```bash
git clone https://github.com/jklolixxs/mypanel.git
cd mypanel
git switch --detach v2.1.1
sha256sum --check --strict SHA256SUMS
```

The source tree requires `/usr/bin/node` 22.18 or newer for installation and `/usr/bin/caddy` for website management. Pulling changes into a clone leaves the installed service untouched. Before upgrading, back up the panel configuration, sites, databases and volumes separately. Run `sudo bash install upgrade` from a freshly verified release directory. `sudo bash install rollback` switches to the previous program if available. Program rollback does not restore business data.

See the [installation manual](install.md), [operator guide](guide.md), [security model](security.md) and [release checks](build.md) in Chinese. This independent project is distributed under GPL v3. See the [upstream and third-party notices](../NOTICE.md).
