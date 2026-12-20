# mypanel · 阶段门禁与复测

> 此页归档 mypanel v1 的开发和测试记录。部署 v2 请查看[当前安装说明](../../README.md)。

## M0 → M1

已核对上游版本、许可与运行时签名。见 [参考记录](00-baseline.md) 和 [安全检查清单](01-security.md)。保守决策为单机单管理员、只读主机信息、离线依赖和 CLI 管理，测试不开放外部网络。

## M2 → M3

2026-12-20，最初在 Windows 的 Git Bash 5.3、Node 24.24.0 和 OpenSSL 3.5.9 进行语法、非 Linux 拒绝、dry-run 和隔离回归。测试替身只接管系统账号与 systemd 操作，文件、密码哈希、端口与 TLS 实际运行。初次 28 项通过后开始 M3。

为没有系统 Node.js 的主机增加离线运行时。实机验证使用 Ubuntu 26.04.1、systemd 259、OpenSSL 3.5.5、Node 24.24.0。ShellCheck 0.11.0 来自 Ubuntu 软件源，与 apt 索引中记录的 SHA-256 核对后解至临时目录。原版单元用 systemd-analyze 校验，真实启动的测试副本仅额外加入 NetworkNamespacePath，指向只有 lo 的新网络命名空间。保留生产端口选择、0.0.0.0、真实 /opt/mypanel、系统用户、systemd 和权限。不改测试机防火墙和业务配置。每次测试先拒绝任何已有同名资源，结束后先卸载再明确清除。

第一轮实机检查发现临时传输归档继承了 Windows 可写模式。原实例已清理，修正传输文件模式及正式包权限，重新校验。随后完整安装、重跑、重启、配置维护、升级回退、卸载全部通过。已核对 mypanel 在 Unit 段设置 StartLimitIntervalSec。后续每次涉及 M2 的改动均重跑回归。

## M3 界面决策

以服务器管理员核对资源、证书和当前会话为主要任务。配色为深海蓝 #102c4b、墨色 #182f49、航道蓝 #1559c6、水绿 #00796b、雾白 #f1f5fa 和纸白 #ffffff。正文用系统中文黑体，编号和指纹用等宽字。数值对齐使用等宽数字。键盘焦点清晰，窄屏收成单列。

    登录 [品牌 / 机架接线图] [账号 / 密码 / 登录]
    桌面 [品牌   主机概览   安全与会话      退出]
         [主机名          状态与手动更新]
         [资源用量及占比     运行环境]
    手机 [品牌                  退出]
         [主机概览    安全与会话]
         [主机、资源、环境依序排列]

初案为多张数字卡片。复核单机任务后改为同一组带分母的资源读数和一列环境参数，避免虚构历史趋势。图形重点留给登录页的原创机架图。

桌面及窄屏通过 Playwright 和Chromium 159 验证。视口为 1440×940、820×1050、390×844、320×680。实测登录、拒绝反馈、清空错误密码、显示密码、证书页、退出与刷新，模拟空数据和断网再恢复。人工检查 1440 与 390 宽截图，缩小了移动页顶部被裁切的插图。浏览器使用临时配置，仅在隔离测试上下文中允许自签证书。TLS 套件单独验证信任以及不受信时拒绝连接。

## M4 和 M5 复测

### 常规检查

在可信包根目录中运行。Node 命令示例使用 Linux 离线包中的运行时，源码目录替换为受维护的 node。测试不需要 npm 依赖，浏览器套件单独需要 Playwright 和 Chromium。脚本不会联网安装这些工具。

```bash
sha256sum --check --strict SHA256SUMS
bash -n install
shellcheck install
bash install --dry-run --host panel.example.org
./runtime/node tests/lifecycle.mjs
./runtime/node tests/https.mjs
```

上两套 Node 回归仅使用临时目录。测试服务监听本地回环，端口预检会短暂绑定 IPv4 全部接口再关闭。测试机复测把这些用例也放进独立网络命名空间。浏览器测试可用 `node tests/browser.cjs`，由 Playwright 使用本机 Chromium，或通过 `MYPANEL_BROWSER` 传浏览器可执行文件路径。测试不使用现有用户配置文件。勿开启会记录请求或表单的跟踪器。

### 已安装实例的只读核对

在保存的同版本解包目录执行 `sudo ./runtime/node tests/audit.mjs`，源码包改用 `sudo /usr/bin/node tests/audit.mjs`。此脚本不会登录或变更应用数据，需要 ss、journalctl、systemctl 和可读的 /proc。检查服务进程、监听、权限、HTTPS 证书及脱敏样本。

### 完整安装及基准

仅适合没有任何同名资源、允许创建和移除测试账号与服务的隔离 Linux 测试机。测试会真正操作系统目录与 systemd，结束时移除新建的测试安装。须有 Python 3.10+、util-linux、iproute2、systemd-analyze、journalctl、/root 和创建网络命名空间的能力。不要在已有安装的机器执行，脚本会先检查并拒绝。不要手动把测试单元用于生产。使用 root 独占且可执行的解包目录。

```bash
sudo unshare --net python3 -I tests/systemd.py --isolated
sudo unshare --net python3 -I tests/systemd.py --isolated --bench-before
sudo unshare --net python3 -I tests/systemd.py --isolated --bench-after
```

测试通过匿名管道和伪终端在内存中读取临时摘要，输出只含检查名和汇总数据。基准脚本按需在临时副本中套用 tests/baseline.json 中保存的原实现，保留相同认证、TLS、资源和测试单元隔离。建议交替顺序、各测三次。每次都要看到清除检查成功。中断强杀可能导致测试残留，应先从可信解包目录确认同名安装归属，再按手册保留卸载，确认只含测试数据后才能清除。

### 构建及可审计交付

使用干净源码包而非带运行时的包重建。核对过官方签名和摘要的 Node 归档放在源码目录外。Python 打包器只读取固定清单，校验源码摘要、Node 存档摘要并逐文件回读成品。将输出写到未占用的新路径，归档内使用固定所有者、模式和时间。维护者若主动修改源码，审阅更改后才可运行 `node tests/manifest.mjs` 更新清单。

```bash
python3 -I tests/bundle.py ../mypanel-source.tar.gz
python3 -I tests/bundle.py ../mypanel-linux-x64.tar.gz --runtime ../node-v24.24.0-linux-x64.tar.xz
```

最终以 [验收与限制](03-acceptance.md) 和 [计时数据](bench.json) 为准。
