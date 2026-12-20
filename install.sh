#!/usr/bin/env bash
# Standalone GitHub bootstrap. The release's own "install" handles system changes.
set +x
set -euo pipefail
umask 077
unset CDPATH TAR_OPTIONS
if (( EUID == 0 )); then export PATH=/usr/sbin:/usr/bin:/sbin:/bin; fi

die() {
  printf 'mypanel: %s\n' "$*" >&2
  exit 1
}

main() {
  local version=v2.1.0
  local sha=fe75fa38f7509513184104f8007c3704766de103f919969271a1079abd9390be
  local file="mypanel-$version-linux-x64.tar.gz"
  local url="https://github.com/jklolixxs/mypanel/releases/download/$version/$file"
  local dry=0 host='' work cmd
  local -a elevate=()

  case ${1:-} in
    --help|-h) echo 'bash install.sh [--dry-run] [--host DNS_OR_IPV4]'; return ;;
    --dry-run) dry=1; shift ;;
  esac
  if (( $# )); then
    [[ $# == 2 && $1 == --host && -n ${2:-} ]] || die '用法 / Usage: bash install.sh [--dry-run] [--host DNS_OR_IPV4]'
    host=$2
  fi

  [[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || die '需要 Linux x86_64。'
  if (( ! dry )); then
    [[ ! -e /opt/mypanel && ! -L /opt/mypanel ]] || die '已有 /opt/mypanel，已停止。升级或恢复请参阅 https://github.com/jklolixxs/mypanel/blob/main/docs/install.md'
    [[ -d /run/systemd/system && -d /opt ]] || die '需要运行中的 systemd 和 /opt。'
    [[ -t 0 && -t 1 ]] || die '请在可信的交互式终端运行，以便查看一次性登录信息。'
    if (( EUID != 0 )); then
      command -v sudo >/dev/null || die '请使用 root 或安装 sudo。'
      elevate=(sudo)
    fi
    echo '面板启动后监听所有 IPv4 接口。请先限制防火墙和安全组，保留 SSH 通道。'
  fi
  for cmd in curl mktemp tar gzip sha256sum openssl grep; do
    command -v "$cmd" >/dev/null || die "缺少 $cmd。"
  done
  if [[ -z $host ]]; then
    [[ -t 0 ]] || die '请在交互式终端输入管理地址，或指定 --host。'
    read -r -p '管理域名或 IPv4 / Hostname or IPv4 (example: panel.example.org)> ' host || die '已取消。'
  fi
  [[ $host =~ ^[a-zA-Z0-9.-]{1,253}$ ]] || die '请填写管理域名或 IPv4，不含协议、端口或路径。'

  work=$(mktemp -d -- "${HOME:?}/mypanel-$version.XXXXXXXX")
  cd -- "$work"
  printf 'mypanel %s · 安装文件保存在 %s\n' "$version" "$work"
  curl -q -fL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 -o "$file" "$url"
  printf '%s  %s\n' "$sha" "$file" | sha256sum --check --strict - || die 'SHA-256 校验失败，未解包。'
  tar -xzf "$file"
  cd mypanel
  bash install --dry-run --host "$host"
  if (( ! dry )); then
    "${elevate[@]}" bash install --host "$host"
  fi
}

main "$@"
