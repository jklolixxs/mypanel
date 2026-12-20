# 参与 mypanel 开发

欢迎补充文档、报告可复现的问题或提交修复。安全问题请走[私密报告渠道](SECURITY.md)。普通问题可以在 [Issues](https://github.com/jklolixxs/mypanel/issues) 搜索后创建，附上面板版本、安装方式、发行版、预期结果、实际结果和最短复现步骤。

## 本地开发

从自己的 GitHub 副本创建分支，在独立目录开发。建议使用 Node.js 24、Python 3.10+、Bash 和 OpenSSL 3。主程序已包含打包后的依赖，重新生成第三方组件时再按[构建说明](docs/build.md)使用锁文件。

```bash
git switch -c fix/example
node tests/monitor-start.mjs
node tests/dns-unit.mjs
git diff --check
```

按修改范围选择[回归用例](docs/build.md#本机回归)。若修改程序白名单内的文件，先检查差异，再运行 `node tests/manifest.mjs`，将更新的 `SHA256SUMS` 与程序变更一起提交。验证收到的发行包时请保留原始清单。

```bash
sha256sum --check --strict SHA256SUMS
bash -n install
bash install --dry-run --host panel.example.org
```

完整安装、数据库恢复、Docker 和主机测试会实际改写系统。请只在可丢弃的隔离来宾中运行，具体条件见[系统测试](docs/build.md#linux-隔离系统测试)。

## 提交改动

- 一个提交解决一个问题。缺陷修复请附回归用例，说明原版如何失败、改动后如何验证。
- 涉及安装、备份、数据格式和服务切换时列出兼容性、故障影响和回退方法。
- 发布前检查 `git diff --cached` 和拟推送的全部提交。示例请使用 `example.org`、`.test` 或文档保留地址。请勿附带真实域名、终端录屏、访问入口、凭据、运行目录、私有配置或备份。
- 保留上游版权和许可。依赖变化请一并检查 [NOTICE](NOTICE.md)、锁文件和打包输出。

本项目使用 [GNU GPL v3](LICENSE)。提交的代码需允许依照项目许可分发。
