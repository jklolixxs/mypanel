# mypanel · M0 需求与决策

> 此页归档 mypanel v1 的开发和测试记录。部署 v2 请查看[当前安装说明](../../README.md)。

2026-12-20 从 GitHub 官方仓库锁定 [1Panel-dev/installer v2 提交 c84e024](https://github.com/1Panel-dev/installer/tree/c84e02468287f620afac81690f59071a282fa919)，提交时间 12 月 14 日 11:11:01 UTC。以提交标识脚本版本，未推断对应产品版本。仓库 [LICENSE](https://github.com/1Panel-dev/installer/blob/c84e02468287f620afac81690f59071a282fa919/LICENSE) 与仓库元数据显示 GPL-3.0。仅作只读对照，未执行上游脚本，未把上游实现复制到项目或随包分发。

|文件|SHA-256|复核的机制|
|---|---|---|
|[install.sh](https://github.com/1Panel-dev/installer/blob/c84e02468287f620afac81690f59071a282fa919/install.sh)|3faa744fd158283470b48b3a971dc98cc390c7f291d4287b170416ae862dd28f|Check_Root、Set_Dir、Set_Port、Set_Entrance、Set_Username、Set_Password、Check_Ready、Show_Result|
|[quick_start.sh](https://github.com/1Panel-dev/installer/blob/c84e02468287f620afac81690f59071a282fa919/quick_start.sh)|3b13af12a3af0df082e14583d3dbd268076b17a72d30f36bdd5a1fb2ec5af0e6|按架构选包、SHA-256 核对|

保留安装前检查、端口占用处理、入口与账号生成、启动验证和摘要的体验。自行实现密码学随机抽样、scrypt、TLS 健康检查和限权运行。面板无 Docker 依赖，不修改防火墙，不接受命令行传密码。

|要求|实现决策|验证|
|---|---|---|
|mypanel 命名、/opt/mypanel|同名账户、目录、服务，离线安装|检查单元、清单和磁盘权限|
|随机端口、0.0.0.0|加密随机抽样，IPv4 预绑定|冲突重试、真实监听、健康探测|
|随机入口及静态资源|精确前缀和相对资源，关闭访问日志|错误路径、资源类型、敏感值检查|
|随机账号密码|一次终端展示，scrypt，管理端重置|重装不变、重置换值和会话失效|
|自签、强制 HTTPS|OpenSSL SAN，纯 TLS 套接字|证书校验、明文拒绝、重签|
|降权与认证|systemd 沙箱、限速、短会话、CSRF|权限、登录/退出和拒绝测试|
|安装与回退|本地校验、事务、备份、保留卸载、明确清除|故障恢复、幂等、升级及恢复演练|
|界面美化|中文登录与主机概览，响应式布局|桌面、手机、空值和错误反馈|
|性能优化|静态预处理、采样复用、控制日志量|可复现对照计时和大小记录|
|交付与限制|运维手册、缺陷记录、核验清单、白名单打包|按文档复核与包内容检查|

单机单管理账号，管理界面只读展示主机与当前会话，变更操作由本机管理员执行。选择 Linux + systemd、Bash、Node.js 内置 HTTPS/crypto 和 OpenSSL CLI。离线包不联网安装依赖。安装验证环境为 Ubuntu 26.04.1 x86_64 + systemd 259，Windows 只做开发检查。逐阶段先核对可用环境内的验收项，失败先修复再推进。

M0 核对完成。所有需求类别均有实施与检查对应项，已复核参考脚本和目标环境。

## Linux 适配与运行时来源

安装测试使用 Ubuntu 26.04.1 LTS、systemd 259、OpenSSL 3.5.5，无系统 Node。选择提供 Linux x86_64 离线包和不附带运行时的源码包，保留 Node 自身与第三方许可证。测试机上没有安装全局依赖。

2026-12-20 03:26 UTC 核验 [Node.js 24.24.0 官方目录](https://nodejs.org/dist/v24.24.0/)。对照 [SHASUMS256.txt](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt) 及 [分离签名](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.sig)，用 [Node 发布公钥环](https://github.com/nodejs/release-keys/blob/aa9c60e03ede6da1e133786ee621a6083b3a5e71/gpg-only-active-keys/pubring.kbx) 执行 gpgv，退出 0，签名指纹 `5BE8A3F6C8A5C01D106C0AD820B1A390B168D356`。两次独立下载的官方 x64 存档与签名清单一致。

|核对对象|SHA-256|
|---|---|
|[node-v24.24.0-linux-x64.tar.xz](https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.xz)|e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17|
|runtime/node|33a44002e9325102d5c6b62ded489d780fa5de598991538bc3c83187718ce48f|
|runtime/LICENSE|0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b|

不从原仓库分发 1Panel 文件。Node.js 只带原封的可执行文件及上游许可文件。以后更换 Node 必须重新核对官方签名，更新打包器与安装器固定摘要，再发布新包。不会留后台更新任务。
