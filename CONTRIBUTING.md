# 参与维护 · Contributing

欢迎用中文或英文提交 [Issue](https://github.com/huangshouji/CodexRelay/issues) 和 Pull Request。涉及隐私、越权、认证或凭证的问题请走[私密报告](SECURITY.md)。

Contributions in English and Chinese are welcome. Fork the repository, use a focused branch and run `npm run check` with Node.js 22 or later. Use synthetic data. Include test results, compatibility impact and migration notes in your pull request. Please read the security policy before filing a report.

## 开发和验证

```sh
git clone https://github.com/huangshouji/CodexRelay.git
cd CodexRelay
npm run check
```

无需安装 npm 依赖。快速检查覆盖脚本语法、插件清单、授权、来源校验、队列防重、状态迁移和独立页面协议。测试使用临时目录、模拟设备及回环端口。

具备 Swift、Tailscale CLI 和兼容 Codex CLI 的 Mac 可继续执行以下检查。

- `npm run smoke` 在临时 HOME 中编译二维码程序、注册本地插件、重复安装并从插件缓存读取独立页面。它不注册真实登录项、不修改 Tailscale 转发、不连接真实手机。
- `npm run doctor` 读取本机配置，检查 Codex 协议、Tailscale 和端口。它不会执行安装。
- 若改动实际安装或发送流程，请使用独立测试环境，核对旧的 Serve 路由、升级前后的配对、拒绝未知请求、任务防重和卸载清理。禁止把真实设备信息或会话提交到仓库。

## 代码导航

| 目录或文件 | 职责 |
| --- | --- |
| `public/` | iPhone 网页与本地状态 |
| `manager/`、`windows/manager/` | 桌面配对管理界面，两个平台共享交互脚本 |
| `plugins/relay/` | 插件清单、技能、MCP 侧栏入口与页面通信 |
| `lib/http.mjs`、`lib/manager.mjs` | 手机、本机及管理接口 |
| `lib/state.mjs` | 授权、会话凭证摘要与消息回执 |
| `lib/rpc.mjs`、`lib/threads.mjs` | Codex 协议、会话筛选和原生队列 |
| `lib/releases.mjs`、`lib/updates.mjs`、`lib/upgrade-worker.mjs` | GitHub 版本检查、进度与本地升级回退 |
| `install.mjs`、`scripts/setup.mjs`、`Pair.swift` | 环境检查、安装、升级及二维码 |
| `test/` | 自动化回归测试 |

## 更新用户指南

[项目首页](README.md) 解释功能与手机端操作。[Windows 指南](windows/README.md) 和 [Mac 指南](docs/macos.md) 分别维护安装、更新和卸载步骤。[Tailscale 指南](docs/tailscale.md) 汇总两端共用的网络设置。修改操作流程时，同步核对 [英文说明](README.en.md) 和 [安全说明](SECURITY.md)。命令示例应说明当前目录，并使用虚构的设备和文件名。

## 提交与发布

1. Fork 后创建分支，每个 PR 聚焦一个改动。附复现步骤、测试结果和兼容性说明。界面截图使用虚构数据。提交贡献即同意按本项目的 MIT 许可证授权。
2. 发布时同步更新根目录和 `windows/` 下的 `package.json`、`plugins/relay/.codex-plugin/plugin.json`、`manager/index.html` 中的 `relay-version` 及 `CHANGELOG.md`。记录是否需要重新配对及能否回退。在 Windows 上另行执行 `npm --prefix windows test`。两个平台共享 `lib/releases.mjs` 与 `lib/update-core.mjs`，修改打包路径时请同时测试两端的升级流程。
3. 在干净的发布提交上执行 `npm run check` 和 `npm run smoke`。创建与版本对应的标签，执行 `npm run package`，解压检查后将 ZIP 和 SHA256SUMS 随 GitHub Release 发布。只从已审查的 Git 提交制作发行包。

## 持续集成

[GitHub Actions 示例](examples/tests.yml) 可供维护者在具备工作流写入权限的仓库中选用。将其复制到 `.github/workflows/tests.yml` 并提交后，主分支和 PR 会在 Node.js 22、24 上执行 `npm run check`。此示例只申请源码读取权限，不需要会话、真实设备或任何私网凭证。macOS 安装验证另行运行。

## 保持在线升级兼容

线上更新读取 [GitHub 最新正式版](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)。沿用 `v主版本.次版本.补丁` 标签和打包命令生成的文件名，先把 ZIP 与 SHA256SUMS 上传到草稿，再发布为最新正式版。GitHub 自动生成的源码压缩包不能代替这两件资产。修改运行目录布局时需同步检查旧版升级器的文件清单。若需要不兼容的迁移，请在发布前设计恢复流程。
