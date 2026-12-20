# mypanel 2.0 上游与分发说明

本版在已有 mypanel 基础上改编了 1Panel 的部分代码。mypanel 2.0 的应用源码按 GNU GPL v3 分发，完整许可见 [LICENSE](LICENSE)。本项目独立维护，未获得或暗示官方背书。未包含商业版代码或授权机制。所有第三方项目均保留各自的版权和许可。

## 1Panel

2026-12-20 核对了[官方演示](https://demo.1panel.cn/)和 [1Panel-dev/1Panel 源码树](https://github.com/1Panel-dev/1Panel/tree/0cbe8518c6dfa3e2918d7d44e16f47f41df6dd52)，分支 dev-v2，提交 0cbe8518c6dfa3e2918d7d44e16f47f41df6dd52。取得的 codeload tar.gz 摘要为 5a577c911b8a1f4b296988b287618a9e02b3d2b5a5c4a685d726bbc1609eecbb。版权归原作者 FIT2CLOUD 及贡献者所有。[上游许可](https://github.com/1Panel-dev/1Panel/blob/0cbe8518c6dfa3e2918d7d44e16f47f41df6dd52/LICENSE)。

* [容量换算](https://github.com/1Panel-dev/1Panel/blob/0cbe8518c6dfa3e2918d7d44e16f47f41df6dd52/frontend/src/utils/size.ts)、[域名规范化与证书通配符匹配](https://github.com/1Panel-dev/1Panel/blob/0cbe8518c6dfa3e2918d7d44e16f47f41df6dd52/frontend/src/utils/ssl-domain.ts)、[监测 CSV 转义](https://github.com/1Panel-dev/1Panel/blob/0cbe8518c6dfa3e2918d7d44e16f47f41df6dd52/frontend/src/utils/monitor-export.ts) 于 2026-12-20 选取、移除类型、替换日期依赖并导出为 ui/reference.js。工具见 tools/upstream.cjs。复核参考了其 host、container、website、database 和 home 的视图层级及采样逻辑。
* 没有运行 1Panel 的安装器、核心服务和 agent。后端采用本项目的会话、采样、管理接口和 Linux 隔离方式。界面保留了所需的导航层级和概览布局，重新设计了图标、交互、图表和编辑流程。

## 第三方程序

* 应用图标选自 [Simple Icons](https://github.com/simple-icons/simple-icons/tree/16.41.0)，按 CC0-1.0 分发，仅用于标识对应软件。名称、标识及商标归各自所有者所有。
* 动态码采用 [OTPAuth 9.6.0](https://github.com/hectorm/otpauth)，本机二维码编码采用 [QR Code Generator 2.0.4](https://github.com/kazuhikoarase/qrcode-generator)，均采用 MIT 许可。二维码库的版权头和许可附在 tools/QR-LICENSE.txt 和 vendor/NOTICE.txt。
* SSH2、YAML、xterm.js、Lucide 等随包库的版本和许可见 [vendor/NOTICE.txt](vendor/NOTICE.txt)。已提供构建脚本、包清单及锁文件。Node.js 24.24.0 离线运行时及其组件许可位于 runtime/LICENSE。
* Linux x64 离线包另带 [Caddy v2.11.9](https://github.com/caddyserver/caddy/releases/tag/v2.11.9) 官方可执行文件，未经修改，详见 runtime/CADDY-LICENSE。发行包 caddy_2.11.9_linux_amd64.tar.gz 的 SHA-256 为 5b8cb7faf8726a2028ad96a66e54e6e81e8f361bc6175e5d22bbd997cc5177fb。Caddy 产品和名称属于其原作者。Docker、Compose、libvirt、OpenSSH、UFW 及应用镜像需由使用者自行提供或选择安装，不随源码分发。

二次分发请保留声明、版权、许可和相应源码，包括用于构建和安装的脚本。
