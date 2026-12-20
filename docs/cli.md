# mypanel 命令行工具

[安装或升级](install.md) · [操作手册](guide.md) · [安全与备份](security.md)

从 **v2.1.1** 起，安装完成后，在服务器任意目录运行 `mypanel help` 即可查看快捷命令。查看帮助和版本无需管理员权限。以下管理命令以 root 会话为例，普通用户在命令前加 `sudo`。

```bash
mypanel help
mypanel version
mypanel status
mypanel user-info
```

`status` 检查服务和 HTTPS，适合日常巡检。`user-info` 在交互终端显示完整地址、账号、证书指纹和有效期。初始密码只显示一次，忘记密码时运行 `mypanel reset password`。请勿公开终端截图。

## 常用命令

| 想做什么 | 命令 | 说明 |
| --- | --- | --- |
| 查看所有命令 | `mypanel help` | 也支持 `mypanel`、`mypanel -h` 和 `mypanel --help` |
| 查看某组用法 | `mypanel help update` | 等同于 `mypanel update --help`。单独输入 `mypanel update` 或 `mypanel reset` 只会显示帮助 |
| 查看程序版本 | `mypanel version` | 也支持 `-v` 和 `--version` |
| 检查运行状态 | `mypanel status` | 已运行的核心额外检查 HTTPS。停止或未就绪时返回 2 |
| 启动、停止、重启 | `mypanel start`、`mypanel stop`、`mypanel restart` | 默认操作整组已安装服务，会影响托管网站 |
| 查看登录信息 | `mypanel user-info` | 保留末尾斜线。核对证书后再登录 |
| 更改登录信息 | `mypanel update` | 选择地址、端口、账号、密码或允许访问的 IP |
| 重置设置 | `mypanel reset` | 选择要重置的项目，详见下表 |
| 查看监听方式 | `mypanel listen-ip` | 仅显示管理服务的协议和端口 |
| 重签证书 | `mypanel renew` | 可加 `--host` 同时更换管理地址 |
| 创建或恢复身份备份 | `mypanel backup`、`mypanel restore` | 单份本机备份，不含业务数据 |
| 回退程序 | `mypanel rollback` | 切换到上一版程序 |
| 卸载面板 | `mypanel uninstall` | 保留配置和业务数据，移除快捷命令 |

### 单独管理服务

在 `status`、`start`、`stop`、`restart` 后添加组件名。例如 `mypanel status web` 只检查网站服务，`mypanel restart web` 单独重启网站网关。

| 组件 | 范围 |
| --- | --- |
| `all` | 默认值，包括核心和所有已配置组件 |
| `core` | 管理面板。其余单元通过 systemd 与核心关联，停止或重启核心会影响这些服务 |
| `web` | Caddy 网站网关 |
| `docker` | Docker 管理接口。Docker 引擎和业务容器由主机独立运行 |
| `host` | 主机管理接口 |
| `edge` | OpenResty 与 Xray 联动管理服务。业务实例的启停请用面板内的联动页 |

首次使用可选组件需先按[启用管理功能](install.md#启用管理功能)准备依赖，再选择 `mypanel enable-docker`、`mypanel enable-host` 或 `mypanel enable-edge`。对应的撤销命令是 `disable-docker`、`disable-host`、`disable-edge`。单独启动服务不会授予新的管理权限。

## 修改登录设置

```bash
mypanel update --help
```

修改设置会重启管理服务和关联服务，当前登录会话失效。请保留独立 SSH 通道，先核对防火墙和云端安全组，安排好维护时间。

| 命令 | 操作 |
| --- | --- |
| `mypanel update host` | 输入浏览器实际访问的域名或 IP，不填协议、端口或路径。完成后核对新证书指纹 |
| `mypanel update port` | 输入 1024–65535 的空闲 TCP 端口。先对可信管理来源放行新端口，验证新地址后再关闭旧规则 |
| `mypanel update username` | 输入 4–32 位英文字母、数字、下划线或短横线，密码不变 |
| `mypanel update password` | 隐藏输入两次，12–128 位。保留账号，禁止把密码写到命令行 |
| `mypanel update ips 192.0.2.10 192.0.2.11` | 将示例替换成管理客户端的实际来源地址。最多 64 个独立 IP，空格分隔，不接受 CIDR。保留本机回环访问 |

`host`、`port`、`username` 也可直接带值，比如 `mypanel update port 26888`。变更来源限制前，确认浏览器连接到面板时的实际来源。经过自建反向代理时，面板看到的通常是代理地址。面板内的来源限制与主机防火墙、网站访问控制分别生效。

## 重置与恢复

```bash
mypanel help reset
```

| 命令 | 效果 |
| --- | --- |
| `mypanel reset password` | 保留账号并生成新密码，终端只显示一次 |
| `mypanel reset account` | 重新生成账号和密码，保留验证器绑定 |
| `mypanel reset entrance` | 生成新入口，旧 URL 失效。登录仍需随机路径 |
| `mypanel reset domain` | 将登录地址改回当前协议的回环地址并重签证书。监听范围不变，恢复远程访问时请用 `mypanel update host` |
| `mypanel reset https` | 重签自签证书，继续使用 HTTPS |
| `mypanel reset mfa` | 确认后重置账号和密码，再解除验证器绑定。登录后请重新启用两步验证 |
| `mypanel reset ips` | 确认后清除面板来源 IP 限制。请提前确认防火墙规则 |

**如果登录地址误写成了 `https://ipv4:…`**，运行 `mypanel update host` 填入真实域名或 IP，然后用 `mypanel user-info` 核对完整地址。若曾公开账号、密码和路径，立即执行 `mypanel reset account` 和 `mypanel reset entrance`，妥善保存新凭据和新 URL。恢复旧备份可能重新启用旧凭据。

## 切换监听协议

```bash
mypanel listen-ip
mypanel listen-ip --help
```

新装默认使用 IPv4。管理域名已正确配置 AAAA 时，可运行 `mypanel listen-ip ipv6`，恢复 IPv4 使用 `mypanel listen-ip ipv4`。使用 IP 登录时请同时给出与目标协议匹配的新 IP，例如 `mypanel listen-ip ipv6 2001:db8::10`。示例地址须换为实际可达地址，输入 IPv6 时省略方括号。

切换前先确认主机支持目标协议，当前来源限制也允许该协议。切换将重签证书，完成后只监听所选协议。管理面板、代理模式下的管理入口同步切换，独立网站和联动业务端口保持原配置。

## 维护与卸载

- `mypanel backup` 覆盖上一份面板身份快照，包含地址、监听方式、来源限制、入口、账号、密码摘要和证书。网站、数据库、验证器状态和联动私有目录要[另行备份](install.md#备份和恢复)。
- `mypanel restore`、`mypanel rollback` 和 `mypanel uninstall` 都会请求确认，直接回车取消。回退只切换程序，卸载保留数据。旧版不支持快捷命令，回退后可以从保留的新版解包目录执行 `sudo bash install rollback` 再切回来。
- 快捷命令位于 `/usr/local/bin/mypanel`。若提示找不到命令，先检查安装版本和 `PATH`。v2.1.0 及更早版本请先[升级](install.md#升级和回退)。遇到同名非托管文件时，安装器会停止并保留原文件。
- 旧版也可以执行 `sudo bash /opt/mypanel/app/install status` 查看地址和账号，用 `sudo bash /opt/mypanel/app/install reset` 重置账号密码。

命令分组参考 [1Panel 的 1pctl 使用说明](https://1panel.pro/docs/v2/installation/cli/)。服务名称和恢复选项按 mypanel 的单机服务结构设计。
