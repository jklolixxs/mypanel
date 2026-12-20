# mypanel 2.1.1 · OpenResty 与 Xray 联动

[返回首页](../README.md) · [下载发行包](https://github.com/jklolixxs/mypanel/releases/tag/v2.1.1) · [安装与维护](install.md) · [权限与备份](security.md) · [界面预览](https://github.com/jklolixxs/mypanel/blob/v2.1.1/preview/35-xray.png)

**操作入口为「网站 → Xray 联动」。** 管理员在服务器上一次性安装依赖、授权专用实例，随后通过浏览器查看状态、填表、校验、确认应用、启停、重启、回滚及查日志。默认关闭。首次应用只保存配置，只有另行确认启动才会占用 TCP 443。

## 方案与适用范围

现有程序使用 Node.js、原生 JavaScript 模块和 HTTPS 会话。门户、证书库、静态文件、任务和审计沿用原面板。普通站点继续使用独立的 Caddy。启用联动后，管理端口由独立的 OpenResty 代理，业务侧再运行一个 OpenResty 实例。停掉业务入口不影响管理登录。

| 约束 | 本版处理 |
| --- | --- |
| 部署对象 | 一台受控 Linux 主机，一名可信面板管理员。选用 systemd 动态用户管理专用进程。验证平台为 Debian 12 amd64，未读取线上安装或端口状态 |
| 业务入口 | 一个独立域名、一个 IPv4 TCP 443、两个固定类型的入站，各使用独立 UUID。默认仅本机，面板可选全部 IPv4 接口。未启用 IPv6、UDP 443 或 HTTP/3 |
| 现有服务 | 不导入系统 Xray 配置目录，不接管外部服务，不修改已有节点。仅管理本版生成的 REALITY / Vision 与 XHTTP。若现有网站或进程占用端口，先保留原服务，安排独立环境或受控迁移 |
| 网站与证书 | 可以直接使用内置页，或关联仅监听本机的静态网站、反向代理站。证书来自面板证书库的导入或自签记录。每版保存独立副本，须显式换证 |
| 权限 | 无需 Docker 管理、主机管理或 SSH 终端授权。浏览器没有通往 Xray 管理接口、控制套接字或任意命令执行器的通道 |

## 架构与数据流

```text
管理浏览器
    └─ HTTPS  管理域名与管理端口（新装默认 20000–29999）
        └─ OpenResty 管理代理  mypanel.service
            └─ HTTPS over /run/mypanel-gateway/panel.sock
                └─ Node 面板  路由、会话、CSRF、确认、站点锁、操作审计
                    └─ /run/mypanel-edge/control.sock
                        └─ mypanel-edge.service  校验、版本、进程与事件

IPv4 TCP 443
    └─ Xray  REALITY
        ├─ 通过认证的 Vision  → Xray 出站
        └─ 普通 TLS  → PROXY v1 → OpenResty  127.0.0.1:34443
            ├─ XHTTP 路径及子路径 → 本机明文 HTTP/2 → Xray  127.0.0.1:34081
            └─ 其他路径 → 内置页，或 HTTP → Caddy  127.0.0.1:34101 → 已登记网站
```

上图后三个高端口为示例。REALITY 目标使用 `xver: 1`，OpenResty 在 TLS 前解析 PROXY 头。只信任回环来源，核对 SNI 和 Host，覆盖上游的 `X-Real-IP` 与 `X-Forwarded-For`。XHTTP 使用原路径，区分大小写，匹配完整路径段。网站根路径和形似的其他路径仍交给网站。关联网站保留原站点防护，来源 IP 规则按受信代理传入的地址匹配。主机上的其他本地进程也能访问回环端口，因此不适合不可信用户共享的主机。

### 安装与运行位置

| 对象 | 位置和职责 |
| --- | --- |
| 服务程序 | `/opt/mypanel/app` 按发行清单安装。`mypanel.service` 以非特权账号 `mypanel` 运行 |
| 管理代理 | `/run/mypanel-gateway/panel.conf` 和 `panel.sock`，目录 0700、套接字 0600。使用 `/opt/mypanel/etc/server.crt`、`server.key` |
| 联动授权 | `/opt/mypanel/private/enabled-edge` 与 `private/edge/panel.env` 由安装器维护。工作进程只收到授权标记、管理主机名摘要和保留端口 |
| 业务控制 | `/run/mypanel-edge/control.sock` 为 0660，属组 `mypanel`。服务使用独立动态 UID，仅保留 `CAP_NET_BIND_SERVICE`，禁止直接读取面板身份、数据和其他特权控制接口 |
| 版本与运行状态 | `/var/lib/mypanel-edge` 是 systemd 状态目录，权限 0700。含 `current.json`、`before.json`、运行用 `openresty.conf`、版本确认套接字 `ready.sock` 和 `events.ndjson` |
| 每份版本 | `versions/<版本号>/` 保存 `profile.json`、`xray.json`、`nginx.conf`、`site.crt`、`site.key`。文件 0600，含明文密钥，禁止公开、上传到仓库或放入网站根目录 |
| 业务程序 | `/usr/local/openresty/nginx/sbin/nginx` 与 `/usr/local/bin/xray`。安装器核对版本、普通文件、所有者、父目录与可执行性。工作进程只向自己创建的子进程发送信号 |

## 部署

### 安装或升级面板

1. 先保留独立管理通道并限制防火墙、云安全组的管理来源。备份原面板身份、网站、业务数据和已启用联动的状态目录。管理主机名与业务域名必须不同。确认可以安排管理服务短暂重启。
2. 新装请按[一键安装](install.md#一键安装)操作，记下脚本显示的安装文件目录。已有 2.1.0 或 2.0.1 实例按[升级和回退](install.md#升级和回退)升级。以下命令从已核验的 2.1.1 解包目录 `mypanel/` 执行。已运行的安装目录只保留运行文件，不含维护工具和本文。
3. 在目标机核对时钟、程序版本与端口。以下是只读检查，`ss` 的进程和地址输出只供本机查看。实际提交前面板会再次检查冲突。管理端口、业务 443、两个回环端口和可选网站端口必须互不相同。

```bash
sha256sum --check --strict --quiet SHA256SUMS
bash install --dry-run
sudo bash /opt/mypanel/app/install status
sudo ss -lntp '( sport = :443 or sport = :34443 or sport = :34081 or sport = :34101 )'
```

### 准备可选依赖

发行包自带的 Node.js 和 Caddy 支持原有面板。**OpenResty 和 Xray 单独安装**。本版验证了 [OpenResty 1.31.9.1](https://openresty.org/en/download.html) 和 [Xray-core 26.11.9](https://github.com/XTLS/Xray-core/releases/tag/v26.11.9)。安装器接受不低于这两个版本且功能兼容的程序。其他构建还需支持 TLS、HTTP/2 上游和 realip 等指令，并通过实际配置测试。

**全新 Debian 12 amd64** 可使用 [固定版本工具](../tools/edge-deps.py)。需要 Python 3.10+、curl、系统 CA 和 dpkg-deb。下载阶段可在另一台可信的联网 Linux 主机执行，再将整个 `edge-packages` 目录传至离线目标机。将解包目录及工具保存在管理员独占的可信位置。

```bash
set -e
umask 077
python3 -I tools/edge-deps.py fetch ./edge-packages
python3 -I tools/edge-deps.py verify ./edge-packages
sudo python3 -I tools/edge-deps.py install ./edge-packages
```

工具从 [OpenResty 软件仓库](https://openresty.org/en/linux-packages.html) 和 Xray 官方发行页下载，校验 5 个文件的内置 SHA-256。安装时再核对私有副本，仅提取所需程序、库和许可，不运行软件包维护脚本，不启用上游的独立服务。若 `/usr/local/openresty` 或 `/usr/local/bin/xray` 已存在会拒绝覆盖。已有兼容安装可直接核查。工具安装的文件不受 apt 自动更新管理，后续升级须另行评估与维护。

### 授权

```bash
/usr/local/openresty/nginx/sbin/nginx -V
/usr/local/bin/xray version
sudo bash /opt/mypanel/app/install enable-edge
sudo systemctl is-active mypanel.service mypanel-edge.service
```

保持原管理地址、随机入口、证书与账号。切换会使已有登录失效。安装器验证管理端 HTTPS、代理标识和控制接口，失败尝试恢复先前的管理方式。启用后重新登录，在 **网站 → Xray 联动** 查看管理入口是否显示 **OpenResty**。新实例应显示 **待配置**。如果管理代理无法启动或退出，面板尝试在原端口恢复内置 HTTPS，页面会标明降级状态。不要把管理端口或回环高端口开放给普通网站访客。

## 面板操作

### 首次配置

1. 在 **网站 → 证书** 导入业务域名的 PEM 证书链和匹配的无口令私钥。隔离验收可选 **自签证书**。面板校验私钥匹配、有效期与域名 SAN。自签证书需要客户端单独信任。
2. 可选一个已有的本机来源。进入 **网站 → 网站 → 创建网站**，选择静态网站或反向代理，填入相同域名、HTTP 和独立高端口，勾选 **只监听本机 127.0.0.1，供 OpenResty 转发**。发布后先做 **本机检查**。暂时没有网站可直接使用内置欢迎页。
3. 在 **网站 → Xray 联动 → 创建联动配置** 设置下表字段。新生成的 UUID、Short ID 和路径请逐项保存至可信密码管理器。服务端保存后不再回显，丢失时需要更新对应客户端。
4. 点击 **校验配置**。失败会保留本次表单以便修正，已运行的服务保持原状。成功后复核域名、证书、监听范围、来源和端口。勾选已保存新凭据，点击 **确认应用配置**。取消确认不会创建生效版本。
5. 首次应用显示 **已停止**。点击 **启动 → 确认启动**，核对两项进程、启动时间、入口和运行日志。在 **当前配置** 查看或复制 REALITY 公钥。
6. 先完成本机验收。需要对外提供服务时，通过 **编辑配置** 主动选择 **全部 IPv4 接口**。会使公网监听生效的操作还要求在确认框中输入目标域名。根据实际业务单独配置 DNS、来源限制和 TCP 443 放行规则。面板不会代改防火墙。

| 表单 | 约束及默认行为 |
| --- | --- |
| 网站域名、HTTPS 证书 | 独立的 ASCII 域名，使用同一个 REALITY 服务名和 XHTTP Host。证书只能按库内记录选择，不能指定服务器路径 |
| TCP 443 监听范围 | `local` 为 `127.0.0.1`，`public` 为 `0.0.0.0`。二者都需要 443 可用。联动实例独占此端口 |
| 网站来源 | 内置欢迎页或已启用、同域名、仅本机 HTTP 高端口的站点。外部 URL 和任意端口不能作为联动来源直接提交 |
| OpenResty 与 XHTTP 回环端口 | 表单预填 34443 与 34081，范围 1024–65535，均固定绑定 `127.0.0.1` |
| Vision UUID、XHTTP UUID | 首次各填一个不同的标准 UUID，可在浏览器生成。编辑时留空沿用 |
| Short ID、XHTTP 路径 | Short ID 为 2–16 位偶数长度十六进制。路径以 `/` 开头，最长 160 字符，不接受根路径、尾斜线、查询串和通配符。保留不与网站业务重叠的前缀 |
| REALITY 私钥 | 初次留空由服务生成，后续留空保留。手填采用 32 字节密钥的规范无填充 base64url 表示。只返回公钥 |
| XHTTP 解密参数 | 首次留空为 `none`，之后留空保留原值。自定义值只接受模板支持的形式并由固定版本 Xray 复核。需要清除自定义值时明确填写 `none` |
| Xray 日志级别 | 默认 `warning`，也可选 `error`。关闭访问明细，显示脱敏分类事件 |

### 日常维护

- **换证**  在证书库新增或更新证书后，到联动页选择新记录、校验并重新应用。对照实际指纹和有效期。仅换证且 Xray 配置完全相同时，只重载业务 OpenResty，保留 Xray 进程。该入口不跟随 Caddy 自动续签。原有自动 HTTPS 站若仍占用 443，必须先妥善安排迁移。
- **变更来源**  当前关联的网站受保护。先在联动页切换到其他来源或内置页，再停用、删除或改动原站的地址。站点内容、路径代理和防护规则仍在网站页管理。取消联动授权期间如果删除了原站，再次授权后需要重选来源。
- **启停和重启**  停止会关闭两个入站和关联的 HTTPS 入口，管理端口及原 Caddy 站点仍独立运行。重启会中断 Xray 连接并重新加载 OpenResty。已停止时应用或回滚配置仍保持停止。
- **版本和日志**  在 **查看差异** 比较可见字段。**回滚到上一版** 连同凭据、业务证书和来源引用一起切换，网站内容不随之恢复。运行日志可按组件筛选与手动刷新，最多 120 条。**日志审计 → 面板日志** 另存操作请求和结果。
- **告警**  面板约每分钟检查一次。管理代理降级、控制接口失联、进程异常、备份索引恢复、日志故障和网站来源异常可在站内查看。采样缺失时保留上一条未恢复的告警。服务异常不会触发对其他实例的切换。

### 状态含义

| 状态值 | 页面 | 判断与操作 |
| --- | --- | --- |
| `disabled` | 尚未启用联动 | 仍使用原管理方式。按需准备程序并授权 |
| `empty` | 待配置 | 已授权，尚无生效版本。先选择证书并创建 |
| `stopped` | 已停止 | 配置已经提交，业务进程均未运行。核对后手动启动 |
| `running` | 运行中 | 两个托管子进程都存活。启动和变更时已做端口与本机 TLS 检查。公网可达性仍须另验 |
| `busy` | 操作中 | 正在校验或切换，禁止并发变更。等待结果后刷新 |
| `degraded` | 运行异常 | 实际进程状态与预期不一致或恢复未确认。先看日志，排除冲突，再选择重启、停止或回滚 |
| HTTP 503 | 暂时无法确认 | 控制服务、权限或依赖异常。页面提示上次状态或本机排查入口，不能据此推断已停机 |

打开联动页后约每 12 秒刷新状态，弹窗操作期间暂停。后台刷新不会延长登录时限。读取当前配置失败时仍可停止可识别的运行实例。若上一版也不可读，先保全私有目录，再用可信备份修复或重新填入完整配置。

## 管理 API

全部操作沿用 `POST /<随机入口>/api/action`。浏览器经原面板登录，发送 HTTPS 会话 Cookie、同源 `Origin`、`X-Mypanel: 1`、`X-CSRF-Token` 和 JSON。成功响应为 `{"result":...}`，错误通过 HTTP 状态和可安全显示的消息返回。下例只读。

```json
{"op":"xray.status","input":{}}
```

| `op` | `input` | 结果和权限 |
| --- | --- | --- |
| `xray.status` | 空对象 | 管理员只读。状态、预期运行值、版本、修订号、进程 PID、启动时间和管理代理状态 |
| `xray.config` | 空对象 | 管理员只读。脱敏当前版、上一版、证书指纹、候选证书与网站、关联异常 |
| `xray.logs` | 空对象 | 管理员只读。时间、来源、分类、说明与结果 |
| `xray.validate` | `revision, config` | 近期身份验证。返回配置、证书、Xray、OpenResty、端口五项检查结果，不切换 |
| `xray.prepare` | `action, revision`，应用时带原 `config` | 近期身份验证。生成本次确认用的 `ticket, expires` |
| `xray.apply` | `revision, config, ticket` | 二次确认。再次校验并提交，保留原运行意图 |
| `xray.start` | `revision, ticket` | 二次确认。启动已停止的专用实例 |
| `xray.stop` | `revision, ticket` | 二次确认。停止托管进程并更新启动意图 |
| `xray.restart` | `revision, ticket` | 二次确认。重新验证配置后重启 |
| `xray.rollback` | `revision, ticket` | 二次确认。验证上一版和绑定条件，交换两个版本 |

`revision` 是服务器提供的 24 位十六进制修订号，配置或运行意图成功改变后更新。`prepare.action` 只接受 `apply`、`start`、`stop`、`restart`、`rollback`。确认票据仅保留摘要，绑定同一会话、动作、修订号和提交内容，60 秒内单次有效。重新准备会替换该会话的旧票据。过期或提交失败应重新读取状态并确认。页面实际调用顺序可见 [ui/xray.js](../ui/xray.js)。

```js
// 页面调用顺序示意。config 来自表单。确认和重新验证由面板对话框处理。
const { revision } = await api('xray.status')
await api('xray.validate', { revision, config })
const args = { revision, config }
const { ticket } = await api('xray.prepare', { action: 'apply', ...args })
// 仅在管理员复核并点击确认后调用
await api('xray.apply', { ...args, ticket })
```

允许的可见配置为 `domain, bind, webPort, xhttpPort, certId, originSite, loglevel`。只写字段为 `visionId, xhttpId, shortId, privateKey, decryption, path`。不接收完整 Xray JSON、OpenResty 片段、脚本、执行参数、用户指定的文件名或 TLS 私钥路径。配置对象序列化后上限为 16 KiB。

## 关键配置与实现

### 管理代理

[管理代理模板](../lib/panel-proxy.mjs) 保留原 URI 和 Host。面板继续负责随机路径、静态资源白名单、ETag、CSP、登录、API 与超时。下面摘录代理位置的关键指令，实际程序还检查请求体、TLS 和目录权限。

```nginx
location / {
    proxy_pass https://unix:/run/mypanel-gateway/panel.sock:;
    proxy_ssl_name localhost;
    proxy_ssl_server_name on;
    proxy_ssl_verify on;
    proxy_ssl_trusted_certificate /opt/mypanel/etc/server.crt;
    proxy_set_header Host $http_host;
    proxy_set_header Origin $http_origin;
    proxy_set_header Cookie $http_cookie;
    proxy_set_header Authorization $http_authorization;
    proxy_set_header X-Mypanel $http_x_mypanel;
    proxy_set_header X-CSRF-Token $http_x_csrf_token;
    proxy_set_header X-Mypanel-Peer $remote_addr;
    proxy_set_header X-Mypanel-TLS $ssl_protocol;
    proxy_connect_timeout 4s;
    proxy_read_timeout 335s;
    proxy_send_timeout 30s;
    proxy_request_buffering off;
    proxy_buffering off;
    proxy_next_upstream off;
}
```

仅在管理代理模式且请求来自私有 Unix 套接字时使用代理提供的来源地址和 TLS 信息。内置 HTTPS 模式只看实际连接。请求体上限沿用 5,850,000 字节。管理操作在 Node 端的套接字超时为 325 秒。当前面板采用 HTTPS 请求与轮询，日志按需刷新，没有新增常驻 WebSocket 或外网日志端点。普通业务网站代理保留 HTTP/1.1 Upgrade 转发。

### 业务入口

[业务模板](../lib/edge-profile.mjs) 生成完整的 Xray 配置和业务 OpenResty 配置。以下为省略证书、进程及目录声明的路由示意。`portal.test` 和示例路径只用于隔离测试，不能将这一段直接替换生成文件。

```nginx
listen 127.0.0.1:34443 ssl proxy_protocol;
http2 on;
server_name portal.test;
set_real_ip_from 127.0.0.1;
real_ip_header proxy_protocol;
if ($ssl_server_name != $host) { return 421; }
if ($host != portal.test) { return 421; }

location ~ ^/example-path(/|$) {
    proxy_pass http://127.0.0.1:34081;
    proxy_http_version 2;
    proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_request_buffering off;
    proxy_buffering off;
    proxy_read_timeout 300s;
    proxy_send_timeout 300s;
    client_max_body_size 0;
}
```

XHTTP 路由支持长连接和流式请求，上例中的 `client_max_body_size 0` 仅作用于该路径。保护业务容量时应另设网络资源限制。普通网站请求沿用关联站点的请求体、方法、地址及路径策略。参见 [HTTP 上游版本与缓冲](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_http_version) 和 [PROXY 地址解析](https://nginx.org/en/docs/http/ngx_http_realip_module.html)。

### 校验、备份与切换

[进程控制器](../lib/edge-runtime.mjs) 通过 `spawn` 和参数数组启动固定程序，`shell: false`。示例中的 `g.dir` 是服务新建的私有目录。程序不读取其他配置目录，不执行浏览器提供的命令。

```js
const checks = [
  ['/usr/local/bin/xray', ['run', '-test', '-c', join(g.dir, 'xray.json')]],
  ['/usr/local/openresty/nginx/sbin/nginx', ['-t', '-p', root + '/', '-c', join(g.dir, 'nginx.conf')]],
]
```

1. **准备候选版**  面板在网站锁内核对来源、证书记录及指纹，工作进程复核字段、身份、端口、证书与密钥。以随机版本号建立私有目录，同目录临时文件写入、同步并原子重命名。当前版本保持不变。
2. **验证**  顺序运行两项检查，单项上限 9.5 秒，标准输出上限 64 KiB。核对当前进程的监听归属，预检新增端口。单独校验会删除候选目录。应用时重新完成校验，不复用浏览器的校验结论。
3. **备份**  原子更新 `before.json` 并同步目录，保留当前版的完整文件。业务服务仅在已启动时切换。停止状态的首次保存和后续编辑都不会悄悄开放端口。
4. **运行中切换**  再次检查候选配置，原子替换业务 `openresty.conf`，向受管主进程发送 [SIGHUP](https://nginx.org/en/docs/control.html)。若 Xray 配置改变，停止原有 Xray 进程并用新版本启动。信号返回成功仅代表已发送。
5. **确认与提交**  核对业务 OpenResty 持有目标端口且私有 `/generation` 返回新版本号，再核对 Xray 的两处监听归属。本机经 443 做 TLS 1.3 握手，检查证书指纹与 ALPN `h2`。成功才替换 `current.json` 并同步目录。正常保留当前版和上一版。
6. **失败处理**  校验失败不改生效版本。切换失败恢复旧指针、配置文件和运行意图，重新验证旧服务。若旧证书失效、端口被第三方占用或存储故障使恢复无法确认，显示运行异常和 503，保留相关版本供检查。进程切换期间可能短暂中断连接。
7. **意外重启**  正常重启读取已提交版本和运行意图，重新校验后恢复。撤销再授权后保留配置并保持停止。提交索引无法读取时尝试使用上次备份索引，仍保持停止。两份索引均不可用时停止操作，需由管理员检查私有目录与备份。

管理代理独立生成候选配置，先做 `nginx -t`（6 秒）再原子替换和启动。业务重载不会操作管理代理。管理代理切换由安装器完成，保留原 HTTPS 方式作为恢复入口。

## 安全与错误处理

- 登录有效期上限 8 小时，默认空闲 15 分钟。校验、准备和控制均要求最近 5 分钟内通过身份验证。逾期按现有流程重新输入管理密码，已启用两步验证时还需新的动态码。
- 每个会话每分钟最多 90 次联动读取、30 次联动校验和变更请求，准备确认计入后者。面板全局最多 12 个并发管理动作。站点、证书与联动共用网站变更锁，服务端再做并发互斥和修订号比较。
- 本机读取一般限时 5 秒，变更 RPC 为 155 秒。加载确认、Xray 监听、TLS 握手分别设有约 6、5.5、4.8 秒的检查窗口。进程停止先 TERM，超过 3 秒再向受管进程组发送 KILL，另等 1.8 秒。超时后先刷新状态，避免重复提交。
- 请求和结果记录操作名、时间、结果与掩码来源。关键命令的请求审计无法写入时拒绝派发。联动事件和面板审计各自按约 2 MiB 轮转并保留一个旧文件。子进程输出只映射成有限的错误分类，不回传原始地址、请求、凭据、路径或密钥。
- 启用业务实例会允许经认证的客户端使用这台主机的 IPv4 出站。模板带有本机、私有地址等目标限制。正式部署应另按业务范围配置网络隔离和出站策略。

| HTTP | 典型情形 | 处理 |
| --- | --- | --- |
| 400 / 413 | 未知字段、格式错误或请求过大 | 按表单限制修正。不要提交原始配置文件 |
| 401 / 403 / 428 | 未登录、同源或 CSRF 检查失败、权限不足、需再次确认身份 | 用原管理地址重新验证。端口权限不足时检查服务能力和系统策略 |
| 404 | 非白名单操作或错误入口 | 核对管理地址与版本，使用内置页面 |
| 409 | 修订号过期、确认票据失效、并发操作、端口或网站冲突、无可回滚版本 | 刷新版本和日志，修复冲突后重新校验确认 |
| 422 | 证书不匹配、过期或程序配置测试失败 | 检查域名、证书链、密钥和程序版本 |
| 429 | 超过会话或并发限额 | 停止连续提交，等当前请求完成或下一计数窗口 |
| 500 / 502 / 503 / 504 | 本机错误、启动失败、接口不可用、权限或审计故障、重载超时 | 先看版本与恢复事件，再检查磁盘、服务和端口。禁止凭超时判断操作失败并直接重发 |

## 停用与恢复

**配置回滚** 在面板 **网站 → Xray 联动** 中先点 **查看差异**，关闭对比后再点 **回滚到上一版**。若上一版的相关网站被删除、证书过期或端口已被占用，检查会拒绝切换。修复原条件或重新创建一版配置。不能通过一次回滚恢复网站文件和数据库。

**停用组件** 先在面板停止联动，确认原站与数据备份，再在可信终端执行下列命令。停用会撤销控制服务和管理代理，保留版本。重新启用需要重新登录并手动启动业务。

```bash
sudo bash /opt/mypanel/app/install disable-edge
sudo bash /opt/mypanel/app/install status
```

**程序回退** 回退至 2.0.1 等不识别联动的版本前，先停用联动，再移除所有仅本机网站的配置，包括已停用的网站。保留站点文件和备份。旧版不能表达仅回环监听，2.1.1 会阻止不兼容的回退。使用保留的 2.1.1 解包目录执行 `sudo bash install rollback`。另见[升级和回退](install.md#升级和回退)。

**备份范围** `install backup` 只处理面板身份和管理证书。请在维护窗口停止写入，按[一致性备份](security.md#备份范围)保存面板数据，同时保全 systemd 状态目录的实际内容和授权文件。Debian 12 上 `/var/lib/mypanel-edge` 指向 `/var/lib/private/mypanel-edge`，只保存链接不能恢复私钥。备份需加密、限权并试还原。普通卸载保留数据和授权，复装可能按原运行意图恢复。确认清除会移除联动私有状态，不卸载 `/usr/local` 下的依赖程序。

**故障排查** 先看面板日志、版本和端口。只有页面不可用或提示人工检查时才需要服务器控制台。请勿转发原始日志、进程环境、安装摘要或私有目录。

```bash
sudo systemctl is-active mypanel.service mypanel-edge.service
sudo systemctl is-active mypanel-web.service  # 关联 Caddy 网站时
sudo journalctl -q -u mypanel.service -u mypanel-edge.service -n 40 --no-pager
sudo ss -lntp '( sport = :443 or sport = :34443 or sport = :34081 )'
```

## 验证与验收

### 本机验收

在可信终端使用真实业务域名替换示例，保持入口为 **仅本机**。自签环境先从证书页下载公钥证书并核对指纹，以 `portal.crt` 为例。公网受信证书可改用系统信任库。避免禁用证书验证。常规 TLS 请求应进入网站。两个回环高端口不提供独立公网访问。

```bash
curl --noproxy '*' --resolve portal.test:443:127.0.0.1 \
  --cacert ./portal.crt --fail --show-error https://portal.test/
```

### 复测脚本

在干净源码或解包目录执行。前两项使用临时 HTTPS 环境与受控进程替身，浏览器测试需要 Playwright 和对应浏览器。真实服务测试必须另用**无既有安装、无外部网络、用完销毁的专用 Linux 虚拟机**。服务测试会实际安装、卸载和清除测试实例。禁止在业务主机执行。

```bash
node tests/edge-api.mjs
MP_ENGINE=all node tests/edge-browser.cjs
```

| 测试文件 | 环境和覆盖 |
| --- | --- |
| [tests/edge-api.mjs](../tests/edge-api.mjs) | 真实 HTTPS 会话、同源校验、CSRF、限流、确认过期与重复、站点锁与关联、审计不可写、告警与恢复 |
| [tests/file-write-failures.mjs](../tests/file-write-failures.mjs) | 原子重命名被拒绝时保留原文件，仅 Windows 开发环境对同一路径短暂占用做有限重试。Linux 仍直接报错 |
| [tests/edge-browser.cjs](../tests/edge-browser.cjs) | Chromium、Firefox、WebKit，表单校验、取消确认、凭据保留、启停、回滚、损坏版本、深色模式与 320–1440 像素布局 |
| [tests/edge-linux.mjs](../tests/edge-linux.mjs) | 一次性 Linux 来宾，非 root 且有绑定回环 443 的权限。运行 `node tests/edge-linux.mjs --isolated`，需要 OpenSSL 和两个真实程序。覆盖语法检查、并发、端口竞态、回滚、异常退出和损坏恢复。权限错误另用故障注入 |
| [tests/edge-systemd.py](../tests/edge-systemd.py) | 新 Debian 12 amd64 虚拟机，主机名 `mypanel-edge-lab`，仅有 `lo`。预装指定依赖，在离线发行包解包目录以 root 运行 `python3 -I tests/edge-systemd.py --isolated`。包含真实 API、TLS、网站、两种客户端流量、并发、系统权限、证书重载与清除 |
| [tests/systemd.py](../tests/systemd.py) | 另一台全新来宾内独立运行。验证默认安装、原路由、监控、网站、身份重置、失败恢复和卸载。详见[构建与回归](build.md) |
| [tests/edge-upgrade.py](../tests/edge-upgrade.py) | 与联动集成测试相同的全新独立环境。运行 `python3 -I tests/edge-upgrade.py --isolated /mnt/mypanel-v2.0.1-linux-x64.tar.gz`，使用固定摘要的上一发行包，覆盖地址保留、降级保护、丢失依赖和保留重装 |

**本次实测** 使用 Debian 12、Node.js 24.24.0、Caddy 2.11.9、OpenResty 1.31.9.1、Xray 26.11.9。独立 systemd 测试通过 41 项默认安装检查与 25 项联动检查。测试域名和凭据临时生成，网站、Vision 和 XHTTP 在无外网来宾内共同访问受控测试服务。另在无默认路由、只向测试宿主的回环端口转发管理流量的来宾中，三种浏览器均通过 HTTP/2 操作真实服务。复测了从 2.0.1 升级和回退、管理代理缺失后的 HTTPS 恢复，以及停用再授权。

**未覆盖** 生产 VPS 端口、真实用户配置、公开 DNS、外部证书签发、跨公网连通性、私有客户端参数、长期负载和跨机器恢复。验证时只使用专用配置。不要在既有实例或其他节点上运行上述服务测试。

### 上线验收清单

- [ ] 管理域名、业务域名和端口独立。管理入口只允许可信来源，保留 SSH 恢复通道，核对证书和两步验证。
- [ ] 管理面板原路径、静态资源、登录、业务页面正常。未登录或缺少 CSRF 的管理请求被拒绝。
- [ ] 未配置、停止、运行和忙碌状态与实际一致。错误域名、非法字段、占用端口及失效确认均不会替换当前版本。
- [ ] 取消确认无副作用。首次应用后保持停止，启动后网站、Vision 与 XHTTP 均符合预期。
- [ ] 更新后能对比和回滚。模拟重载失败只在测试机执行，核对旧版本、证书与实际响应均恢复。
- [ ] 重启、停止和日志查看可用，停止业务后仍能访问管理页。运行事件及审计不包含原始凭据和路径。
- [ ] 备份覆盖联动版本和私钥，已在隔离环境检查恢复方案。对外开放前复核 DNS、证书链、网络边界和客户端一致性。

## 文件变更清单

| 目录或文件 | 改动 |
| --- | --- |
| [ui/xray.js](../ui/xray.js)、[ui/sites.js](../ui/sites.js)、[ui/workspace.js](../ui/workspace.js)、[ui/workspace.css](../ui/workspace.css)、[ui/extras.js](../ui/extras.js) | 联动页面、导航和搜索、仅本机网站、证书关联、审计名称与响应式布局 |
| [server.mjs](../server.mjs)、[transport.mjs](../transport.mjs)、[panel.mjs](../panel.mjs)、[lib/panel-proxy.mjs](../lib/panel-proxy.mjs) | 管理代理、私有套接字、可信请求来源、原路由、会话清理和代理故障恢复 |
| [lib/manage.mjs](../lib/manage.mjs)、[lib/edge-api.mjs](../lib/edge-api.mjs)、[lib/sites.mjs](../lib/sites.mjs) | 操作白名单、授权和确认、证书与来源保护、网站锁、审计、告警 |
| [lib/edge-profile.mjs](../lib/edge-profile.mjs)、[lib/edge-runtime.mjs](../lib/edge-runtime.mjs)、[lib/edge.mjs](../lib/edge.mjs) | 模板、字段和证书检查、双进程生命周期、重载验证、备份与事务 |
| [manager.mjs](../manager.mjs)、[lib/base.mjs](../lib/base.mjs)、[lib/worker.mjs](../lib/worker.mjs)、[lib/edge-service.mjs](../lib/edge-service.mjs) | 本地受限 RPC、非 root 服务入口、并发和超时 |
| [mypanel-edge.service](../mypanel-edge.service)、[mypanel.service](../mypanel.service)、[mypanel-web.service](../mypanel-web.service) | 服务账户、监听范围、目录和套接字隔离 |
| [install](../install)、[cli.mjs](../cli.mjs)、[lifecycle.mjs](../lifecycle.mjs)、[lib/release.mjs](../lib/release.mjs)、[SHA256SUMS](../SHA256SUMS) | 授权开关、启动检查、旧版本兼容性、安装清单 |
| [tools/edge-deps.py](../tools/edge-deps.py)、[tests/bundle.py](../tests/bundle.py)、[tests/release-check.py](../tests/release-check.py) | 依赖下载验证、离线打包、发行一致性检查 |
| [测试夹具](../tests/edge-fixture.mjs)、上表测试脚本、[界面预览](https://github.com/jklolixxs/mypanel/tree/v2.1.1/preview) | 临时数据、故障演练、浏览器、Linux 集成测试及界面示例 |
