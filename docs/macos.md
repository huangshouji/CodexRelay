# 在 Mac 上安装 Codex Relay

[功能介绍](../README.md) · [设置 Tailscale](tailscale.md) · [首次配对](../README.md#首次配对) · [手动更新与换机](#手动更新与换机) · [卸载](#卸载)

使用登录 Codex 的普通 macOS 用户完成安装。Relay 会注册桌面插件、编译本机二维码窗口、创建登录启动项，并在 Tailscale 私网启用专用的 HTTPS 入口。

## 安装前准备

1. 打开 ChatGPT 或 Codex 桌面端，登录 Codex 并创建一条本地会话。安装脚本优先使用桌面端附带的 Codex CLI，并检查它是否支持 Relay 需要的插件、会话和队列接口。
2. 安装 [Node.js](https://nodejs.org/en/download) 22 或更新版本。重新打开终端，运行 `node --version` 查看版本。
3. 在终端运行 `swiftc --version`。若缺少 Swift 编译器，执行下方命令，按系统提示安装 [Apple 命令行工具](https://developer.apple.com/documentation/xcode/installing-the-command-line-tools/)。已有可用的 Xcode 时可跳过。

```sh
xcode-select --install
```

4. 按 [Tailscale 指南](tailscale.md) 连接两端并启用 MagicDNS 和 HTTPS。Mac 和 iPhone 都需使用同一 Tailscale 个人账号且不带 Tailscale 身份标签。安装时会登记同账号下可见的无标签 iOS 设备，每个浏览器仍须单独授权。

## 下载与校验

从 [GitHub 最新正式版](https://github.com/huangshouji/CodexRelay/releases/latest) 的 **Assets** 下载同一版本的 `CodexRelay-v*.zip` 和 `SHA256SUMS`。保留原文件名，将两者放入同一文件夹。在该文件夹打开终端并执行以下命令。

```sh
shasum -a 256 -c SHA256SUMS
```

输出中应显示对应 ZIP 文件名和 `OK`。如果校验失败，停止安装，重新核对下载来源和版本。校验通过后解压，打开包含 `install.mjs` 和 `安装.command` 的根目录。

## 首次安装

以下两种方式任选其一。无需 `sudo`，也无需 `npm install`。

| 顺序 | 双击文件 | 在解压根目录用终端执行 | 预期结果 |
| --- | --- | --- | --- |
| 1 | `检查环境.command` | `npm run doctor` | 检查工具、Codex 协议、Tailscale、端口和插件源，显示同账号 iOS 设备数量。 |
| 2 | `安装.command` | `node install.mjs` | 编译二维码窗口、启用登录自启动和私网入口，并注册 `relay@relay-local`。 |
| 3 | `状态.command` | `npm run status` | 显示已登记的 iOS 设备数、有效配对数和手机 HTTPS 网址。 |

**如果检查显示 0 台 iOS 设备**，先让 iPhone 加入对应私网，再运行检查。仅在 Mac 安装 Tailscale 无法登记手机。检查过程不会修改服务、配对或转发。

能看到手机入口后，打开 Codex 侧栏的「配对管理」或 [Mac 本机管理页](http://127.0.0.1:17592/)，按[首次配对](../README.md#首次配对)扫码并核对 6 位数字。

### 备用配对码

日常优先用 6 位数字核对。需要手动输入时，在 Mac 双击 `配对.command`，手机在配对页展开「使用备用配对码」，输入窗口中的 **8 位一次性配对码**。

备用码有效 5 分钟，最多尝试 5 次。打开新的配对码窗口会使旧码失效。不要把配对码写进网址、发到会话或贴在反馈截图里。备用码同样要求手机能通过 Tailscale 访问这台 Mac。

## 日常管理

- **接力与设备**　[手机使用指南](../README.md#手机上怎么用)介绍消息、题卡、语音和附件。[管理设备](../README.md#管理设备)说明如何调整授权，或只解除某一台设备。
- **检查服务**　双击 `状态.command`。需要排查启动失败时，在本机查看 `~/Library/Application Support/CodexRelay/errors.log`，不要公开完整日志。
- **撤销所有授权**　双击 `撤销配对.command`，或在解压根目录执行 `node control.mjs revoke`。现有登录和未用配对码会失效，不会取消已提交的任务。
- **登录启动**　安装脚本使用当前用户的 `~/Library/LaunchAgents/local.codex.relay.plist`。运行副本、授权和配置在 `~/Library/Application Support/CodexRelay/`。安装后可移动源码目录，建议保留原安装包以便恢复或卸载。

## 手动更新与换机

从 v1.5.0 起，优先在电脑「配对管理」中[检查更新并一键升级](../README.md#更新与维护)。从 v1.4.0 或早期版本升级、换 iPhone、重新登记设备或更改工具路径时，可按下面的流程重新安装。

1. 换机前在电脑管理页解除旧浏览器的配对。让新 iPhone 连接 Tailscale，在 Mac 执行 `tailscale status` 核对身份。
2. 下载并校验正式版，解压到新目录。等正在处理的任务完成后，依次运行环境检查、安装和状态检查。不要先执行卸载。
3. 查看登记数量，使用新手机扫码配对。原有有效授权在同一 Tailscale 账号、Mac 域名和设备身份下可继续使用。切换账号或域名会清除旧的配对状态。重启服务时，待确认请求和未用备用码会失效。

## 安装问题

| 现象 | 如何处理 |
| --- | --- |
| 找不到 `node` 或 `swiftc` | 重新打开终端确认版本。`.command` 文件可通过 `RELAY_NODE` 指定 Node.js 可执行文件的绝对路径。 |
| Codex 协议不兼容 | 更新桌面端。若有多个版本，可在终端设定 `RELAY_CODEX` 后重新运行检查和安装。 |
| 终端找不到 `tailscale` | 使用 [Mac 命令行集成](tailscale.md#macos) 或通过 `RELAY_TAILSCALE` 指定可执行文件的绝对路径。 |
| 检查提示端口冲突或私网异常 | 保留原有转发，参见 [Tailscale 按症状排查](tailscale.md#按症状排查)。 |
| 侧栏暂时未出现 | 先用本机浏览器进入管理页。等工作结束再退出并重新打开桌面端。 |
| 管理页打不开 | 检查使用的是同一 macOS 用户，确认 `状态.command` 正常且浏览器直连 `127.0.0.1`。若服务未启动，重新运行安装。 |

## 卸载

确定要移除 Relay 时，保持 Tailscale 可用，在解压根目录双击 `卸载.command`，或运行以下命令。

```sh
node install.mjs remove
```

卸载会停止服务、清除授权、移除本插件及其登录项，并移除仍归 Relay 所有的专用 Serve 转发。配置已变更的转发会原样保留。Codex 历史和已提交的任务不受影响。最后在 iPhone 上清除相关站点数据。

[返回首页](../README.md) · [安全说明](../SECURITY.md) · [报告问题](https://github.com/huangshouji/CodexRelay/issues)
