# 安装与维护 mypanel 2.1.1

[下载发行包](https://github.com/jklolixxs/mypanel/releases/tag/v2.1.1) · [VPS 快速安装](../README.md#快速安装) · [命令行工具](cli.md) · [操作手册](guide.md) · [安全与备份](security.md)

**公网风险**  服务从首次启动就监听 `0.0.0.0`。请先在安全组和主机防火墙收紧入站规则，保留现有 SSH 通道，安装后仅对可信管理来源放行选中的单个 TCP 端口。脚本不会修改防火墙、现有站点或 Docker。随机入口和端口不能替代身份验证及访问控制。

## 一键安装

适用于首次安装的 Linux x86_64 服务器。先确认[系统依赖](#安装到目标-linux-主机)，并准备好 curl、系统 CA 证书、tar 和 gzip。使用 root 或有 sudo 权限的账号登录 SSH，在可信的交互式终端运行以下命令。

```bash
bash -c "$(curl -fsSL 'https://raw.githubusercontent.com/jklolixxs/mypanel/main/install.sh')"
```

[查看脚本原文](https://raw.githubusercontent.com/jklolixxs/mypanel/main/install.sh) · [查看提交历史](https://github.com/jklolixxs/mypanel/commits/main/install.sh)

1. **直接回车使用显示的本机 IPv4**，或输入浏览器能访问的域名或 IPv4，去掉协议、端口和路径。请勿输入字面值 `IPv4`。如果没有可用的默认地址，必须手动填写。
2. 脚本在主目录下创建私有目录，下载 v2.1.1 Linux x64 发行包，核对固定的 SHA-256 后解包。预检通过才会调用包内的 `install`。请记下终端显示的目录，后续使用可选工具时进入其中的 `mypanel/`。
3. 保存终端显示的完整 HTTPS 地址、账号、一次性密码和证书指纹。通过 SSH [核对指纹](#证书信任)后再登录，保留随机路径和末尾斜线。请勿重定向输出或公开终端截图。

脚本优先选择 SSH 连接在服务器一侧使用的本机 IPv4，再查询路由选择的源地址，最后检查其他网卡。地址检测仅使用本机信息。只有内网地址的云服务器，可能需要手动输入已映射的公网 IPv4 或域名。管理地址用于登录 URL、证书和主机名校验，不改变监听范围。

安装完成时会看到如下三行。下面是示例，请使用终端实际显示的值。

```text
面板地址  https://192.0.2.10:26888/随机入口/
面板账号  <安装时生成>
面板密码  <仅显示一次>
```

登录信息填错时，使用 `sudo mypanel update host` 修正地址，无需重新安装。运行 `mypanel help` 查看[完整命令手册](cli.md)。

如果已有 `/opt/mypanel`，一键安装会停止。已有实例请看[升级和回退](#升级和回退)。Docker 管理、主机管理及 OpenResty 与 Xray 联动均需[另行启用](#启用管理功能)。

### 先审阅再执行

上面的一行命令会直接执行 GitHub `main` 分支的脚本。内置摘要校验的是发行包。若需先审阅脚本，在新的私有目录中下载并查看文件。

```bash
curl -fsSL 'https://raw.githubusercontent.com/jklolixxs/mypanel/main/install.sh' -o install.sh
cat install.sh
```

确认内容可信后，在同一目录运行 `bash install.sh`。只想验证安装包和参数时，运行 `bash install.sh --dry-run`。预检会下载并解包，保留安装文件，不创建系统用户或启动服务。

## 安装到目标 Linux 主机

手动或离线安装推荐使用 `mypanel-v2.1.1-linux-x64.tar.gz` 和同名 `.sha256`。包内有固定版本的 Node.js 24.24.0 与 Caddy 2.11.9，可离线安装面板，无需 npm 或全局 Node。目标为 x86_64 Linux，要求能运行随包的 glibc 二进制。安装应用和数据库时，主机上的 Docker 要有可用镜像或可连接镜像仓库。

- 基本依赖包括运行中的 systemd 247+、Bash、OpenSSL 3、GNU coreutils、grep、flock、getent、系统用户管理工具、`/usr/sbin/nologin` 和可信、可执行的 `/opt`。
- `mypanel-v2.1.1-source.tar.gz` 不带 Linux 运行时。使用源码安装时需系统提供 `/usr/bin/node` 22.18 或更高版本。网站管理需要兼容的 `/usr/bin/caddy`，建议与离线包使用同一版本。缺少 Caddy 时源码版不启用网站服务。
- 新装默认启动 HTTPS 管理服务和独立的网站服务。没有站点时 Caddy 只监听本机 Unix 套接字。脚本不会自动安装 Docker，也不接管已有网站、数据库或 Web 服务。升级 v1 请直接查看[升级和回退](#升级和回退)。

1. 使用可信渠道传输压缩包和摘要，在管理员独占的新目录核对摘要。将摘要与另一个可信来源的发布值比对，同一来源的摘要只能检出文件损坏。
2. 使用以下命令检查与安装。示例中的 `panel.example.org` 必须先换成你实际使用的管理域名或单个 IPv4，域名须指向这台主机。命令中的 `sudo` 在 root 会话可省略。

```bash
set -e
sha256sum -c mypanel-v2.1.1-linux-x64.tar.gz.sha256
tar -xzf mypanel-v2.1.1-linux-x64.tar.gz
cd mypanel
bash install --dry-run --host panel.example.org
sudo bash install --host panel.example.org
```

任何一步失败都应停止。安装包及解包目录必须禁止其他用户写入。dry-run 检查文件、参数及运行时，实际安装还会校验系统、权限、同名资源、端口和服务。可用 `bash install --help` 查看选项。

3. 在可信、未录屏和未开启终端日志的交互终端查看完整 HTTPS 地址、账号、一次性密码和证书指纹。证书有效期可用 `sudo mypanel user-info` 查看。立刻把凭据保存到密码管理器。不要用 tee、脚本跟踪、进程参数或命令历史传入密码。管道或重定向安装不会打印访问参数，之后须在交互终端执行 `sudo mypanel reset account`。
4. 核对证书后，用浏览器打开摘要中的完整地址，保留随机路径和末尾斜线。根路径、未知主机和错误路径返回空 404。仅支持 HTTPS，明文连接会被拒绝。首次进入查看安全引导，确认防火墙和证书。登录后按 `Ctrl+K` 或点击放大镜[查找功能或资源](guide.md#快速查找)，离开时退出登录。

手动执行包内的 `bash install` 并省略 `--host` 时，摘要使用 `127.0.0.1`，适合服务器本地访问。可通过同端口的安全隧道使用此地址。仍监听全部 IPv4。直接远程访问前要用 `renew --host` 写入真实管理地址，再核对新指纹。只接受本机地址、localhost 和配置的访问主机及实际端口。不要与不受信任的其他 HTTPS 应用共用同一主机名。

## 启用管理功能

**OpenResty 与 Xray 联动默认关闭。** 发行包内含可选组件的安装工具，两项程序需另行准备。请按[联动部署说明](openresty-xray.md#部署)检查平台、端口与版本。授权后管理入口改由独立 OpenResty 代理，原端口和路径不变，需重新登录。首次业务配置和后续控制在 **网站 → Xray 联动** 完成，不需要授权 Docker 或主机管理。

在首次安装和 v1 升级后，主机与 Docker 管理默认关闭。建议先在 **面板设置 → 安全与会话** 启用[验证器两步验证](guide.md#两步验证)，核对时钟并测试第二次登录。下面的命令在可信 SSH 终端执行，按需选用。启用后，浏览器内的管理员能修改对应资源。**Docker 管理和主机管理均属于高权限操作**。请先限制管理端口的访问来源。按需使用 SSH 终端无需启用这两项服务。

```bash
# 在已经安装并启动 Docker Engine 的机器上启用容器、应用和数据库管理
sudo bash /opt/mypanel/app/install enable-docker

# 需要管理主机、UFW、SSH 限制、系统服务或 libvirt 时启用
sudo bash /opt/mypanel/app/install enable-host
```

Docker 需要 `/usr/bin/docker`、`/var/run/docker.sock`。编排需要 `docker compose` 插件。UFW、OpenSSH、systemd-resolved、SMART、libvirt 等功能按主机实际组件可用。进入 **面板设置 → 安全与会话** 查看连接状态。撤销对应权限用 `disable-docker` 或 `disable-host`。撤销不会停止独立运行的容器和虚拟机，依赖这些权限的计划任务可能失败。

想先熟悉界面，可在首次登录后依次完成三项检查。

| 去哪里 | 检查什么 | 正常结果 |
| --- | --- | --- |
| **概览** | 主机名、发行版、CPU、内存及网卡走势 | 与目标主机一致。至少等待两次采样再核对速率 |
| **网站 → 网站** | 在受控网络中创建测试静态站点，打开站点名称，执行 **本机检查** | 显示 HTTP 200。用测试域名访问时能看到默认页 |
| **容器 → 概览** | 在开启 Docker 管理后查看引擎版本与运行数 | 与该主机的 `sudo docker version`、`sudo docker ps` 一致。未开启时页面显示授权提示 |

首次建站可从 **网站 → 网站 → 创建网站** 选择静态网站，填写独立域名与可用端口。使用 **文件** 修改 `sites/站点名/index.html` 或发布 ZIP。给应用绑定域名时，将本机高端口设为反向代理目标。请先核对域名解析、监听端口与安全组，再开启 HTTPS。具体步骤见[静态网站与模板](guide.md#静态网站与模板)和[应用商店](guide.md#应用商店)。

## 日常操作

```bash
mypanel help
sudo mypanel status
sudo mypanel user-info
```

`mypanel status` 查看服务状态，`mypanel user-info` 在可信终端显示地址、账号和证书信息。两者均不会重新显示密码。详见[命令行工具](cli.md)。下表中的原始安装器命令在已有实例中仍然可用，旧版可直接按表操作。

|操作|在可信终端执行|效果|
|---|---|---|
|重置账号和密码|`sudo bash /opt/mypanel/app/install reset`|换账号、密码及盐，保持端口和路径。仅本次显示密码|
|验证器丢失|`sudo bash /opt/mypanel/app/install reset --clear-totp`|仅在可信终端执行。更换账号密码并解除验证器绑定。普通 reset 保留动态码|
|重签|`sudo bash /opt/mypanel/app/install renew`|保留访问主机，生成新证书与私钥|
|调整 SAN 与访问主机|`sudo bash /opt/mypanel/app/install renew --host panel.example.org`|先替换示例域名，重签后旧指纹作废|
|备份|`sudo bash /opt/mypanel/app/install backup`|覆盖上一个本机面板身份与证书配置快照，不含网站和业务数据|
|恢复|`sudo bash /opt/mypanel/app/install restore`|恢复备份时的账号、密码哈希、端口、路径、证书和私钥|
|升级|`sudo bash install upgrade`|从已校验的新版本解包目录切换程序并保留前一版|
|回退|`sudo bash /opt/mypanel/app/install rollback`|先验证旧程序，再交换当前与上一程序版本|

已安装时重置、重签、恢复、升级和回退会重启面板及关联服务，当前会话随之失效。维护前请给网站安排短暂停机。账号重置只接受终端输出。服务重启不会重新生成证书、入口和密码。会话默认空闲 15 分钟或登录满 8 小时后过期。空闲时间可调到 3–15 分钟，自动采样不延长会话。写操作在上次验证超过 5 分钟后需再次输入管理密码，已启用两步验证时还需新的动态码。概览默认每 3 秒刷新，也可改为手动。首次引导仅在当前浏览器本地记住关闭状态。

### 备份和恢复

启用联动时还需单独备份 [Xray 与 OpenResty 的私有状态目录](openresty-xray.md#停用与恢复)。它在安装目录之外，含版本与密钥。程序回退、面板身份备份和站点快照均不能替代该备份。

**区分面板身份、站点内容和业务数据。** 两步验证绑定单独位于 `data/authenticator.json`，不随下述配置备份切换。 `install backup` 只保存 `/opt/mypanel/etc` 中的面板身份、证书与可选上游许可清单。输出目录为 `/opt/mypanel/private/backup`，由 root 独享，会覆盖上一次快照。请通过已有的受控加密渠道保存快照和可信安装包。不得将其放入公开网站或源码。

- 静态站点可在 **面板设置 → 快照** 创建、下载和导入快照。恢复到新目录，核对后再发布。
- 托管数据库逐库创建并下载备份。使用 **备份管理** 导入可信文件，恢复到新库或空的 Redis 逻辑库。先在隔离环境试还原。
- 配置、站点文件、证书、任务及应用私有记录分布在 `etc`、`data` 和 `private`。整机备份请另做[一致性备份](security.md#备份范围)。Docker 命名卷、虚拟机磁盘和系统设置还需各自备份。

恢复前保证上一次快照可信、证书有效，必要时另行保存当前状态。原机器直接执行 restore。若需在新主机恢复，先限制网络并安装同版本，在安全维护窗口停服务，将可信备份中的 `panel.json`、`server.crt`、`server.key` 和原有可选 `upstreams.json` 恢复到 `/opt/mypanel/private/backup`，目录 root:root 0700、文件 root:root 0600，无符号链接，再执行 restore。核对访问主机、绑定端口和证书。旧密码可能重新生效，按需立即 reset 和 renew。此步骤只恢复管理身份，跨主机整机迁移未实测。

### 升级和回退

**从 v2.1.0 在线升级**　保留旧安装包，先完成[面板和业务备份](#备份和恢复)。在维护窗口内，使用以下命令并输入 `y` 确认。升级会短暂重启面板和关联服务，保留账号、密码、端口、路径和管理地址。

```bash
bash -c "$(curl -fsSL 'https://raw.githubusercontent.com/jklolixxs/mypanel/main/install.sh')" mypanel --upgrade
```

升级完成后运行 `mypanel version` 与 `sudo mypanel status`。如果旧地址是 `https://ipv4:…`，请执行 `sudo mypanel update host` 输入实际可访问的地址，再核对新指纹。若曾分享登录信息，请按[重置与恢复](cli.md#重置与恢复)更换账号、密码和入口。

**手动升级**　支持从 mypanel 2.1.0、2.0.1、2.0.0 或 v1 升级。完成备份后，在全新目录解压和校验 2.1.1 包。不要手动覆盖 `app`，也不要从已安装目录运行 upgrade。

**回退前**　v2.1.0 及更早的版本需要 IPv4、20000–29999 的管理端口和 16 位账号，无法保留面板来源 IP 限制。配置不兼容时程序会拒绝切换。请先在防火墙落实等效的管理来源限制，再评估是否需要调整设置。切回旧版后快捷命令会随版本移除。

回退至不支持联动的程序前，先完成[停用与恢复](openresty-xray.md#停用与恢复)。保留的仅本机网站配置必须先移除，以免旧版将回环站点公开。请始终从 2.1.1 解包目录执行跨版本回退。

```bash
# 从已验证的 v2 解包目录 mypanel 执行
set -e
sudo bash /opt/mypanel/app/install backup
bash install --dry-run
sudo bash install upgrade
sudo bash install status
```

程序、单元与运行时一起切换，保留地址、密码、证书和数据。启动检查不通过时自动尝试恢复。上一程序存于 `private/previous`，后续升级会替换该槽位。手动回退请在保留的 **v2 解包目录** 运行 `sudo bash install rollback`。如已启用两步验证，先收紧网络访问并在安全与会话中解除绑定。v2 控制器会阻止在已绑定时直接切回不识别动态码的版本。回退至 v1 会关闭 v2 的网站和管理服务，保留管理数据，独立容器仍可能运行。重新切回 v2 仍请使用 v2 包的 rollback 命令。程序回退不会撤销数据库写入、外部服务或主机设置。

### 卸载

启用联动后，普通卸载会停止专用进程并保留授权及版本。若复装时不希望自动恢复原有运行意图，请提前在面板中停止联动并执行 `disable-edge`。确认清除还会删除本机联动状态目录。独立安装的 OpenResty 和 Xray 程序保留。

从保存的可信解包目录执行，确保需要的备份已经转移到目录外。

```bash
sudo bash install uninstall
```

卸载会停止面板和托管网站，移除程序、单元和旧程序版本，保留系统账号、配置、证书、站点内容、应用记录和本机备份。Docker 容器与虚拟机继续独立运行。复装运行 `sudo bash install`，会沿用原参数和已启用的管理授权。若不想保留这些授权，先在卸载前运行相应的停用命令。保留卸载后仍可从解包目录执行 status、backup、restore 和 renew。确认不再需要任何本机数据时，才从解包目录执行以下不可逆操作。

```bash
sudo bash install purge --confirm-delete-mypanel
```

清除会删除整个 `/opt/mypanel`、本机备份和专用账号及组。若仍有容器挂载该目录，清除会被拒绝。先迁移业务资源，必要时重装面板后处理相关实例。清除不会代为删除 Docker 命名卷或匿名卷、外部容器、虚拟机、修改过的系统设置、系统日志或异地备份。卷的核对方法见[清理资源](guide.md#清理资源与配置镜像加速)。请自行核对和撤销不再需要的防火墙、SSH 和主机配置。

## 证书信任

首次安装和每次重签生成有效期 365 天的自签 EC P-256 叶证书。SAN 包含 localhost、127.0.0.1 和可选访问主机。未自动续期，请在到期前执行 renew。通过独立可信的 SSH 连接运行以下命令，然后与浏览器证书详情中的 SHA-256、SAN 和有效期比对。指纹不一致时不要输入凭据。

```bash
sudo openssl x509 -in /opt/mypanel/etc/server.crt -noout -fingerprint -sha256 -dates -ext subjectAltName
```

仅将 `server.crt` 经可信渠道导出到管理客户端。若客户端支持按站点信任叶证书，在浏览器证书管理中为相应站点导入并核对指纹，或为该站点添加已核实的例外。部分平台不支持导入自签叶证书，请使用支持按站点信任的管理浏览器。避免全局关闭验证或将它当作通用 CA。重新签发后移除旧例外再核对。切勿发送 `server.key` 或整份配置给浏览器。

## 故障排查

|现象|检查与处理|
|---|---|
|脚本拒绝安装|检查 Linux 与 PID 1、systemd 版本、OpenSSL 和解包执行权限。已有同名用户、目录、外部服务或覆盖文件时，先人工核对归属。不要删除未知资源|
|校验失败|停用该包，重新从可信来源取得完整包和摘要。不要重新生成清单来掩盖失败|
|服务未就绪|查看 `sudo systemctl status mypanel.service` 与 `sudo journalctl -u mypanel.service -n 30 --no-pager`。检查目录权限、磁盘空间与时间。用 `sudo ss -lntp` 在安全终端核对冲突。首次选端口失败可解决冲突后重试，已有实例保持原端口|
|安装被打断|从原可信包重跑。下次管理操作先处理未提交事务。若仍有冲突，保留 `private/txn`、旧文件与备份，人工确认后继续。不要直接删除状态目录|
|连接超时或 404|在服务器运行 status，核对完整地址、DNS、端口和路径大小写。核查安全组、主机防火墙及管理来源。不要用 HTTP 或未知别名|
|登录失败或 429|等待一分钟后重试，确认浏览器启用 Cookie 和 JavaScript。只能用安装或重置时保存的密码。必要时在终端 reset|
|自签证书警告|对照 SSH 指纹和 SAN，检查证书时间及系统时钟。过期可 renew。证书或私钥丢失、错配应从可信的完好备份 restore|

[完整操作手册](guide.md) · [验证证据与限制](verification.md) · [GPL v3](../LICENSE) · [1Panel 与第三方许可](../NOTICE.md)
