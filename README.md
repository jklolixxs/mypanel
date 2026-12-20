<p align="center">
  <img src="ui/mark.svg" width="76" height="76" alt="mypanel">
</p>
<h1 align="center">mypanel</h1>
<p align="center"><strong>在一台 Linux 服务器上管理网站、容器、数据库和备份</strong><br>
A self-hosted control panel for a single Linux server.</p>
<p align="center">
  <a href="https://github.com/jklolixxs/mypanel/releases/tag/v2.1.0">下载 v2.1.0</a> ·
  <a href="docs/install.md">安装与维护</a> ·
  <a href="docs/openresty-xray.md">OpenResty 与 Xray</a> ·
  <a href="docs/guide.md">操作手册</a> ·
  <a href="docs/README.en.md">English</a> ·
  <a href="LICENSE">GPL v3</a>
</p>

mypanel 是面向个人 VPS 和单机服务的中文管理面板。打开概览即可查看负载、磁盘、流量和站点响应。点击资源读数进入详情，也可以用 `Ctrl+K` 搜索网站、数据库和常用操作。

<a href="https://github.com/jklolixxs/mypanel/tree/v2.1.0/preview">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/jklolixxs/mypanel/v2.1.0/preview/11-dark.png">
    <img width="100%" alt="mypanel 概览，展示网站、数据库、容器、资源监控和应用状态" src="https://raw.githubusercontent.com/jklolixxs/mypanel/v2.1.0/preview/01-home.png">
  </picture>
</a>

[网站管理](https://github.com/jklolixxs/mypanel/blob/v2.1.0/preview/02-sites.png) · [数据库](https://github.com/jklolixxs/mypanel/blob/v2.1.0/preview/03-database.png) · [应用商店](https://github.com/jklolixxs/mypanel/blob/v2.1.0/preview/06-apps.png) · [手机界面](https://github.com/jklolixxs/mypanel/blob/v2.1.0/preview/12-mobile.png) · [全部 37 张预览](https://github.com/jklolixxs/mypanel/tree/v2.1.0/preview)

**2.1.0 新增 [OpenResty 与 Xray 联动](docs/openresty-xray.md)**。在 **网站 → Xray 联动** 中配置专用实例、校验、启停、查看脱敏事件并回滚到上一版。默认关闭，已有站点继续使用 Caddy。[联动状态](https://github.com/jklolixxs/mypanel/blob/v2.1.0/preview/35-xray.png) · [配置表单](https://github.com/jklolixxs/mypanel/blob/v2.1.0/preview/36-xray-editor.png) · [手机深色模式](https://github.com/jklolixxs/mypanel/blob/v2.1.0/preview/37-xray-mobile.png)

## 快速安装

适用于 **Linux x86_64、glibc、systemd 247+、OpenSSL 3**。离线包内含 Node.js 24.24.0 和 Caddy 2.11.9。安装面板无需 npm 或 Docker。其他环境请先看[依赖和安装条件](docs/install.md#安装到目标-linux-主机)。

> [!IMPORTANT]
> 新装后面板立即监听所有 IPv4 接口。请先限制安全组和防火墙入站访问，保留 SSH 通道。安装后只向可信管理地址开放实际分配的端口。已有实例请按[升级和回退](docs/install.md#升级和回退)操作。

在 VPS 的交互式 Bash 终端中运行下面的命令。按提示输入管理域名或 IPv4 地址。脚本会在当前用户的主目录创建独立目录，下载固定版本，核对 SHA-256 并执行安装预检。最后一步需要 root 权限。

```bash
(
  set -eu
  umask 077
  read -r -p '管理域名或 IPv4 地址（不含协议和端口）> ' host </dev/tty
  test -n "$host"
  work=$(mktemp -d "$HOME/mypanel-v2.1.0.XXXXXXXX")
  cd "$work"
  printf '安装文件保存在 %s\n' "$work"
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

1. 在终端保存完整 HTTPS 地址、随机入口、管理员账号和一次性密码。请勿公开终端输出。
2. 通过 SSH 核对[自签证书指纹](docs/install.md#证书信任)，再打开完整地址登录。只访问根路径会返回 404。
3. 进入 **面板设置 → 安全与会话** 开启[两步验证](docs/guide.md#两步验证)。Docker 管理和主机管理默认关闭，按需[单独启用](docs/install.md#启用管理功能)。

使用 `sudo bash /opt/mypanel/app/install status` 查看安装状态。也可以从[发行页](https://github.com/jklolixxs/mypanel/releases/tag/v2.1.0)下载压缩包和校验文件，再传到离线主机。

需要联动时请先按[部署说明](docs/openresty-xray.md#部署)准备单独的 OpenResty 和 Xray。推荐 Debian 12 amd64。首次应用保持停止，默认只监听本机。业务 TCP 443 需独占，管理入口保持原高端口。

## 可以做什么

| 工作 | 入口与说明 |
| --- | --- |
| 建站与 HTTPS | [静态网站](docs/guide.md#静态网站与模板)、[反向代理](docs/guide.md#反向代理与重定向)、[DNS 和证书](docs/guide.md#dns-与-https)，网站网关使用 Caddy |
| OpenResty 与 Xray | [面板操作](docs/openresty-xray.md#面板操作)、[管理 API](docs/openresty-xray.md#管理-api)、[停止与恢复](docs/openresty-xray.md#停用与恢复) |
| 运行应用 | [应用商店](docs/guide.md#应用商店)、[WordPress](docs/guide.md#wordpress-与-mysql)、[Docker 和 Compose](docs/guide.md#docker-容器与编排) |
| 管理数据 | [MySQL、PostgreSQL、Redis 和 MongoDB](docs/guide.md#数据库与备份)，支持备份、导入与恢复演练 |
| 观察运行情况 | [主机监控、流量和告警](docs/guide.md#监控与告警)、网站可用性、日志与进程 |
| 维护服务器 | [文件和站点快照](docs/guide.md#文件与站点快照)、[计划任务](docs/guide.md#计划任务)、[SSH 终端](docs/guide.md#ssh-终端与多机管理) |

[查看完整功能与限制](docs/scope.md) · [高权限操作和备份范围](docs/security.md) · [故障排查](docs/install.md#故障排查)

## 从 GitHub 拉取源码

```bash
git clone https://github.com/jklolixxs/mypanel.git
cd mypanel
git log -1 --oneline
git tag --list
```

主分支包含最新文档，后续可在源码目录运行 `git pull --ff-only`。要复现发行版，可在干净的克隆中执行 `git switch --detach v2.1.0` 和 `sha256sum --check --strict SHA256SUMS`。源码不含 Linux 运行时，源码安装需提供 `/usr/bin/node` 22.18+，网站服务另需 `/usr/bin/caddy`。面板使用独立的 `/opt/mypanel` 目录，拉取源码不会更新运行中的服务。

## 维护与贡献

- [2.1.0 联动方案与验收](docs/openresty-xray.md) 覆盖 OpenResty 管理代理、Xray 专用实例、配置事务与回退。[对比 v2.0.1 与 v2.1.0](https://github.com/jklolixxs/mypanel/compare/v2.0.1...v2.1.0)。
- [v2.0.1 修复记录](docs/qa-report.md) 包含 31 项修复、提交号和验证结果。[对比 v2.0.0 与 v2.0.1](https://github.com/jklolixxs/mypanel/compare/v2.0.0...v2.0.1)。
- [构建与测试](docs/build.md) 说明如何复测和构建离线包。[贡献指南](https://github.com/jklolixxs/mypanel/blob/main/CONTRIBUTING.md) 和 [安全报告](https://github.com/jklolixxs/mypanel/blob/main/SECURITY.md) 说明如何提交反馈。
- 本项目按 [GNU GPL v3](LICENSE) 分发。部分前端工具函数改编自 [1Panel](https://github.com/1Panel-dev/1Panel)。mypanel 独立维护，具体来源、修改和第三方许可见 [NOTICE](NOTICE.md)。
