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

valid_ipv4() {
  local part
  [[ $1 =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
  local -a parts
  IFS=. read -r -a parts <<< "$1"
  for part in "${parts[@]}"; do
    [[ $part != 0?* ]] && (( 10#$part <= 255 )) || return 1
  done
  (( parts[0] > 0 && parts[0] < 224 ))
}

valid_host() {
  local label
  local -a labels
  [[ $1 =~ ^[a-zA-Z0-9.-]{1,253}$ && $1 != *. ]] || return 1
  case ${1,,} in ipv4|ipv6|ip) return 1 ;; esac
  if [[ $1 =~ ^[0-9.]+$ ]]; then valid_ipv4 "$1"; return; fi
  IFS=. read -r -a labels <<< "$1"
  for label in "${labels[@]}"; do
    [[ $label =~ ^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$ ]] || return 1
  done
  [[ ! ${labels[-1]} =~ ^[0-9]+$ ]]
}

local_ipv4() {
  local ssh_ip='' route_ip='' line dev family cidr addr
  local -a candidates=()
  read -r _ _ ssh_ip _ <<< "${SSH_CONNECTION:-}"
  if command -v ip >/dev/null; then
    # Query the kernel's source address selection without sending a packet.
    line=$(ip -4 route get 192.0.2.1 2>/dev/null) || line=''
    if [[ $line =~ [[:space:]]src[[:space:]]+([0-9.]+) ]]; then route_ip=${BASH_REMATCH[1]}; fi
    while read -r _ dev family cidr _; do
      [[ $family == inet ]] || continue
      case $dev in lo|docker*|veth*|virbr*|br-*|cni*|flannel*) continue ;; esac
      candidates+=("${cidr%/*}")
    done < <(ip -o -4 addr show up scope global 2>/dev/null)
  elif command -v hostname >/dev/null; then
    read -r -a candidates <<< "$(hostname -I 2>/dev/null || true)"
  fi
  local first='' routed=''
  for addr in "${candidates[@]}"; do
    valid_ipv4 "$addr" && [[ $addr != 127.* && $addr != 169.254.* ]] || continue
    if [[ $addr == "$ssh_ip" ]]; then printf '%s' "$addr"; return; fi
    if [[ $addr == "$route_ip" ]]; then routed=$addr; fi
    if [[ -z $first ]]; then first=$addr; fi
  done
  printf '%s' "${routed:-$first}"
}

prompt_host() {
  local detected prompt input
  detected=$(local_ipv4)
  if [[ -n $detected ]]; then
    if [[ $detected =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.) ]]; then
      echo '检测到内网地址。如需从公网访问，请填写可访问的公网 IP 或域名。' >&2
    fi
    prompt="管理地址 [回车使用本机 IPv4 $detected，或输入其他 IP / 域名] > "
  else
    echo '未检测到可用的本机 IPv4。' >&2
    prompt='请输入服务器的 IPv4 地址或管理域名 > '
  fi
  while true; do
    read -r -p "$prompt" input || return 1
    input=${input:-$detected}
    if valid_host "$input"; then printf '%s' "$input"; return; fi
    echo '请填写实际的 IPv4 地址或域名，不能填写“IPv4”、协议、端口或路径。' >&2
  done
}

main() {
  local version=v2.1.1
  local sha=0564b2bb10aa4e737ca2844860d3c7eeffdcd58f3ef959f8df1c60eb488a8a40
  local file="mypanel-$version-linux-x64.tar.gz"
  local url="https://github.com/jklolixxs/mypanel/releases/download/$version/$file"
  local dry=0 upgrade=0 host='' work cmd reply
  local -a elevate=()

  case ${1:-} in
    --help|-h) echo 'bash install.sh [--dry-run] [--host DNS_OR_IPV4] | --upgrade'; return ;;
    --upgrade) upgrade=1; shift ;;
    --dry-run) dry=1; shift ;;
  esac
  if (( $# )); then
    [[ $upgrade == 0 && $# == 2 && $1 == --host && -n ${2:-} ]] || die '用法 / Usage: bash install.sh [--dry-run] [--host DNS_OR_IPV4] | --upgrade'
    host=$2
  fi

  [[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || die '需要 Linux x86_64。'
  if (( ! dry )); then
    if (( upgrade )); then
      [[ -d /opt/mypanel && ! -L /opt/mypanel ]] || die '未找到可升级的 /opt/mypanel。'
    elif [[ -e /opt/mypanel || -L /opt/mypanel ]]; then
      echo '检测到 /opt/mypanel，已跳过安装，原配置保持不变。' >&2
      echo '查看登录地址   sudo bash /opt/mypanel/app/install status' >&2
      echo '更改地址时请用 renew --host，升级与恢复请参阅以下文档。' >&2
      echo 'https://github.com/jklolixxs/mypanel/blob/main/docs/install.md' >&2
      exit 1
    fi
    [[ -d /run/systemd/system && -d /opt ]] || die '需要运行中的 systemd 和 /opt。'
    [[ -t 0 && -t 1 ]] || die '请在可信的交互式终端运行，以便查看一次性登录信息。'
    if (( EUID != 0 )); then
      command -v sudo >/dev/null || die '请使用 root 或安装 sudo。'
      elevate=(sudo)
    fi
    if (( upgrade )); then
      echo "即将升级至 $version。保留现有登录信息和配置，面板及关联服务会短暂重启。"
      read -r -p '已备份并确认升级？[y/N] ' reply || die '已取消。'
      [[ $reply == y || $reply == Y ]] || die '已取消。'
    else
      echo '面板启动后监听所有 IPv4 接口。请先限制防火墙和安全组，保留 SSH 通道。'
    fi
  fi
  for cmd in curl mktemp tar gzip sha256sum openssl grep; do
    command -v "$cmd" >/dev/null || die "缺少 $cmd。"
  done
  if (( ! upgrade )); then
    if [[ -z $host ]]; then
      [[ -t 0 ]] || die '请在交互式终端输入管理地址，或指定 --host。'
      host=$(prompt_host) || die '已取消。'
    fi
    valid_host "$host" || die '请填写实际的 IPv4 地址或管理域名，不含协议、端口或路径。'
  fi

  work=$(mktemp -d -- "${HOME:?}/mypanel-$version.XXXXXXXX")
  cd -- "$work"
  printf '安装文件保存在 %s\n' "$work"
  printf '[mypanel %(%F %T)T] 正在下载 %s …\n' -1 "$version"
  curl -q -fsSL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 -o "$file" "$url"
  printf '[mypanel %(%F %T)T] 正在校验并解压安装包 …\n' -1
  printf '%s  %s\n' "$sha" "$file" | sha256sum --check --strict --status - || die 'SHA-256 校验失败，未解包。'
  tar -xzf "$file"
  cd mypanel
  if (( upgrade )); then
    bash install --dry-run >/dev/null
    "${elevate[@]}" bash install upgrade
    echo '升级完成。运行 mypanel help 查看快捷命令。'
    return
  fi
  if (( dry )); then
    bash install --dry-run --host "$host"
    return
  fi
  bash install --dry-run --host "$host" >/dev/null
  printf '[mypanel %(%F %T)T] 预检通过，正在安装并检查 HTTPS 服务 …\n' -1
  "${elevate[@]}" bash install --bootstrap --host "$host"
}

main "$@"
