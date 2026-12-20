#!/bin/bash
# Run from a repository checkout with Bash. No network or machine changes.
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
# Load the standalone definitions without invoking the bootstrap.
# shellcheck source=install.sh
source <(sed '/^main "\$@"$/d' install.sh)

ip() {
  if [[ $* == '-4 route get 192.0.2.1' ]]; then
    echo "192.0.2.1 via 10.20.0.1 dev eth0 src $source_ip"
  elif [[ $* == '-o -4 addr show up scope global' ]]; then
    printf '%s\n' "$interfaces"
  else
    return 1
  fi
}

interfaces='1: lo inet 127.0.0.1/8 scope host lo
2: docker0 inet 172.17.0.1/16 scope global docker0
3: ens3 inet 10.20.0.12/24 scope global ens3
4: ens4 inet 192.0.2.10/24 scope global ens4'
source_ip=192.0.2.10
export SSH_CONNECTION='198.51.100.12 48200 10.20.0.12 22'
[[ $(local_ipv4) == '10.20.0.12' ]]
[[ $(prompt_host 2>/dev/null <<< '') == '10.20.0.12' ]]
SSH_CONNECTION='10.20.0.12 48200 203.0.113.5 22'
[[ $(local_ipv4) == '192.0.2.10' ]]
SSH_CONNECTION=''
source_ip=''
[[ $(local_ipv4) == '10.20.0.12' ]]
[[ $(prompt_host 2>/dev/null <<< 'panel.example.org') == 'panel.example.org' ]]
[[ $(prompt_host 2>/dev/null <<< $'IPv4\n\n') == '10.20.0.12' ]]
echo 'PASS SSH address, route selection, interface fallback, Enter and manual override'

interfaces='1: lo inet 127.0.0.1/8 scope host lo
2: veth1234 inet 172.18.0.1/24 scope global veth1234
3: eth0 inet 169.254.0.3/16 scope link eth0'
[[ -z $(local_ipv4) ]]
[[ $(prompt_host 2>/dev/null <<< $'\nipv4\n198.51.100.2') == '198.51.100.2' ]]
echo 'PASS no usable address requires an explicit value'
for host in IPv4 ipv4 Ip ipV6 0.0.0.0 01.2.3.4 10.0.0.256 256.1.2.3 1.2.3 224.0.0.7 10..0.4 https://panel.test panel.test:80 'x.test/abc' '-bad.host' 'bad-.host' '.invalid' 'test..org'; do
  if valid_host "$host"; then echo "FAIL $host"; exit 1; fi
done
for host in localhost panel.test abc-123.example.org 127.0.0.1 192.0.2.1 10.1.0.14; do
  valid_host "$host" || { echo "FAIL $host"; exit 1; }
done
echo 'PASS validation of explicit addresses and placeholder rejection'
