# 构建与回归测试

源码包中已包含浏览器和服务端所需的第三方库。普通安装不需要运行下列维护命令。请在独立的源码副本中构建，勿在 `/opt/mypanel/app` 下开发。

## 构建环境

本次使用 Node.js 24.24.0、Python 3.10+、Bash、OpenSSL 3。维护依赖锁在 `tools/package-lock.json`。构建主程序不需要跑 npm。重新生成第三方库和上游改编代码时，先核对 [NOTICE](../NOTICE.md) 与来源，再使用锁文件。

```bash
# 源码根目录，仅维护者需要
npm ci --prefix tools --ignore-scripts
node tools/vendors.cjs tools
node tools/upstream.cjs /path/to/verified-1Panel-source
```

`tools/vendors.cjs` 打包 SSH、终端、动态码、二维码、图标、YAML、ZIP 与四种数据库客户端并收集许可。`tools/upstream.cjs` 从指定提交转换容量、域名和 CSV 相关函数。生成文件包括 `ui/term.js`、`ui/term.css`、`ui/icons.js`、`ui/reference.js` 与 `vendor` 下的文件。若用其他版本的构建器或不同平台，需复核生成结果。

## 生成发布包

```bash
# 在自己修改且已复核的源码树上更新清单
node tests/manifest.mjs
sha256sum --check --strict SHA256SUMS
bash -n install
shellcheck install
bash install --dry-run --host panel.example.org

python3 -I tests/bundle.py ../mypanel-v2.1.1-source.tar.gz
python3 -I tests/bundle.py ../mypanel-v2.1.1-linux-x64.tar.gz \
  --runtime /path/to/node-v24.24.0-linux-x64.tar.xz \
  --caddy /path/to/caddy_2.11.9_linux_amd64.tar.gz
```

- 对已经收到的发布包只做校验。请勿在校验失败后重新生成清单。
- `lib/release.mjs` 和 `lifecycle.mjs` 定义程序白名单。打包器另加入 README，以及 tests、tools、docs 根层中指定类型的文本文件。开发缓存、截图、历史归档、测试凭据、运行数据和 node_modules 均不打入安装包。
- 离线构建先核对两个上游压缩包的固定 SHA-256，仅提取预期的运行时与许可文件，替换五个服务定义中的运行时路径，重新生成包内清单。`install` 在执行离线运行时之前再次核对二进制摘要。
- 打包器以固定成员顺序、时间、权限和 gzip 头写入 USTAR，随后逐项回读。目标文件必须不存在。同一环境、源码、依赖下可构建两次比较哈希。`.sha256` 中的文件名应与实际包名一致。
- 程序对应源码按 [GPL v3](../LICENSE) 交付。分发时请保留 [NOTICE](../NOTICE.md)、运行时许可、第三方许可和构建脚本。

### 更新一键安装命令

仓库根目录的 `install.sh` 负责下载已发布的 Linux x64 包。包内的 `install` 负责安装和维护。发布新版本后，先从公开下载地址取回附件并与本地构建摘要核对，再更新 `main` 上 `install.sh` 的 `version` 和 `sha`，同步中英文 README 和安装文档中的版本号。不要用尚未发布的包替换线上安装目标。

在 Linux x86_64 上运行以下命令。最后一步会下载并校验发行包，保留解包目录，方便在隔离主机上继续测试。

```bash
bash -n install.sh
bash -n mypanel
shellcheck -x install install.sh mypanel tests/bootstrap.sh
bash tests/bootstrap.sh
bash install.sh --dry-run --host panel.example.org
```

`tests/bootstrap.sh` 从 Git 检出目录运行，模拟多网卡、SSH、无地址、手动填写及误输入的情况。只读取安装脚本定义。发行包内不包含下载脚本。

在全新、可丢弃、无默认路由的 Debian 12 测试虚拟机中，主机名设为 `mypanel-cli-lab`，以 root 从解包的 Linux x64 目录执行 `python3 -I -B tests/cli-systemd.py --isolated`。该脚本会真实安装、修改认证设置、切换 IPv4 和 IPv6、回退配置并卸载测试实例。请勿在业务主机执行。

## 本机回归

```bash
set -e
for name in https lifecycle files operations alerts analytics db-table-unit tasks-target route-unit availability factor usage monitor-start db-backup-unit db-state-unit db-records-unit alert-missing usage-failures file-write-failures snapshot-failures dns-unit edge-api
do
  node "tests/$name.mjs"
done
```

以上脚本在系统临时目录创建独立状态。本地生命周期使用测试系统适配器，实际执行证书签发、本地 HTTPS、校验、切换和异常恢复。`tests/browser.cjs` 另需可用的 Playwright、浏览器二进制和本机 OpenSSL。测试仅绑定回环端口。可通过 `MP_ENGINE=all node tests/browser.cjs` 验证三种引擎，或单独指定 chromium、firefox、webkit。`MYPANEL_BROWSER` 可指向兼容的 Chromium 程序。

用同一 Playwright 环境执行 `MP_ENGINE=all node tests/factor-browser.cjs` 测试动态码启用、登录、再次确认与关闭。若设置 `MP_QR` 为本机 jsQR 1.4.0 模块的绝对路径，还会读取画布像素并解码二维码，核对其密钥与发行方。该工具只用于测试。

通过 `MP_ENGINE=firefox node tests/docker-ui.cjs` 或 `MP_ENGINE=webkit node tests/docker-ui.cjs` 检查容器选择、取消、部分完成和键盘交互。它在空白页面中使用固定状态数据。真实容器与证书切换、可用性检查和故障恢复见 `tests/lab-daily.cjs`。

界面时序问题用 `MP_ENGINE=all node tests/ui-reliability.cjs` 回归。可用 `MP_UI_CASE=UI-02` 等参数只运行其中一个场景。`docker-ui.cjs` 和 `sites-ui.cjs` 每次只接收一个引擎名。

```bash
for engine in chromium firefox webkit
do
  MP_ENGINE=$engine node tests/docker-ui.cjs
  MP_ENGINE=$engine node tests/sites-ui.cjs
done
```

## Linux 隔离系统测试

**只用于可丢弃、没有既有 mypanel 的专用测试环境。** 运行时会实际创建用户和系统单元，安装至 `/opt/mypanel`，执行卸载及清除。单独网络命名空间不能隔离系统用户、磁盘和 systemd。脚本要求干净目标、root、unshare、iproute2、systemd、Python 3.10+、pty、OpenSSL 3。使用已验证的 x86_64 离线包。

```bash
sudo unshare --net python3 -I tests/systemd.py --isolated
sudo unshare --net python3 -I tests/systemd.py --isolated --bench
```

脚本先核对独立回环网络和名称占用，在临时副本中为单元指定相同网络命名空间，再核对正式单元。默认不创建特权辅助服务。检查真实 Linux 采样、静态站点、身份、文件权限、健康、重签、重置、失败恢复、升级、回退及清理。`--bench` 只执行性能采样子集并在退出时清理。运行第二条命令前须确认第一条已成功清理。

## 测试 OpenResty 与 Xray

先用 `node tests/edge-api.mjs` 和 `MP_ENGINE=all node tests/edge-browser.cjs` 在本地验证 API 与页面。后者可设置 `MP_CAPTURE` 输出桌面、表单和深色移动布局等界面示例，使用临时身份和模拟进程数据。仓库的最后 3 张预览来自该夹具。

在相互独立、可丢弃的 Linux 来宾中分别运行真实进程故障演练、systemd 集成和 2.0.1 升级测试。详细条件见[复测脚本](openresty-xray.md#复测脚本)。需要预先准备两个独立程序，`tests/bundle.py` 不把它们打入面板包。工具源码和固定摘要见 [edge-deps.py](../tools/edge-deps.py)。禁止在有业务、现有 Xray 配置或真实节点的系统上执行集成测试。

## 管理功能集成环境

- 更深入的测试使用一次性 Debian 12 QEMU 来宾，主机名 `mypanel-lab`。不少脚本会真实操作 Docker、UFW、SSH、DNS、libvirt 及数据库，**不得在业务服务器运行**。主机名检查只防止误用，无法替代环境隔离。
- `tests/lab.py` 和 `tests/transition.py` 为专用夹具。前者通过伪终端取得临时凭据并保存在来宾 `/run` 下的 0600 文件，供同一测试使用。后者依赖已布置的 WordPress、站点、任务和 v1 安装包。测试结束需清除夹具和整台来宾。
- `tests/sites.mjs` 需要 Caddy 路径。`docker.mjs`、`catalog.mjs`、`deploy.mjs`、`cms.mjs`、`cloud.mjs`、`remote.mjs` 和 `db-table.mjs` 依赖相应镜像和数据集。`host.mjs`、`usage.mjs lab`、`transfer.mjs` 依赖测试账号、测试用户 `example` 的一次性 SSH 密钥、系统组件和本机 DNS 解析服务。
- 在同一专用来宾中，`node tests/db-redis-restore.mjs`、`node tests/db-mongo-restore.mjs` 和 `node tests/compose-lifecycle.mjs` 分别要求已有 `redis:7-alpine`、`mongo:7`、`nginx:alpine` 镜像。脚本创建临时容器、网络或卷，正常完成后自动清理。若进程中断，销毁测试来宾后重新准备。
- `tests/lab-*.cjs` 和 `tests/gallery.cjs` 由 Windows 测试主机通过绑定回环的临时 SSH 转发操作该来宾。`MP_LAB` 指向隔离夹具目录，`MP_LAB_SSH_PORT` 是测试来宾映射到回环地址的 SSH 端口，默认 2222。脚本依赖运行中的测试主机、已知公钥及已有测试资源，不会自动下载或附送测试主机和私钥。测试过程不连接真实云端 DNS 账号。
- `tests/bench-active.mjs` 在带有四个网站、四个数据库实例、八个容器的同一来宾上运行。每轮先强制刷新 Docker 清单，再读一次可复用的概览和主机指标。它会核对返回的对象数量，记录各部分响应时间，不输出登录数据。
- `tests/gallery.cjs` 及 `tests/gallery-details.cjs` 分别生成 20 张主界面和 14 张操作细节截图。第二组中 DNS 记录只写来宾的本地清单，UFW 和 SSH 表单不提交实际变更。预览包独立分发。
- 分项执行结果、性能采样的口径与未验证范围见[验收记录](verification.md)。本次的主机状态和计时只能代表当次环境。

## 同时核对两份发布包

在解压后的源码根目录执行。`--compare-tree` 要求这是同一份未经改动的源码。若只需要对比两种包装，可以省略该参数。

```bash
python3 -I tests/release-check.py ../mypanel-v2.1.1-source.tar.gz ../mypanel-v2.1.1-linux-x64.tar.gz --compare-tree
```

检查器不执行包内文件，逐一核对旁边的 `.sha256`、成员类型和权限、安装清单、运行时格式、单元路径和本地文档链接。再对照两份包的全部同名文件，仅允许服务路径和清单不同。额外检查已知开发目录、本机路径、私钥文本和内嵌凭据的常见格式。此检查不能替代发布来源核验、人工复核和备份。
