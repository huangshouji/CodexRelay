# Codex Relay

[Windows 安装与升级指南](windows/README.md) · Windows 和 macOS 均通过 Tailscale 接力，支持查看新版更新内容和一键升级。以下说明适用于 macOS。

[下载最新版](https://github.com/huangshouji/CodexRelay/releases/latest) · [English](README.en.md) · [更新记录](CHANGELOG.md) · [参与开发](CONTRIBUTING.md) · [报告安全问题](SECURITY.md)

在 Mac 上开始一项 Codex 任务，出门后用 iPhone 查看进度、补充指令，回到电脑再继续。手机通过 Tailscale 访问自己的 Mac，消息进入原会话队列，项目文件和执行环境留在 Mac 上。

这是社区维护的独立项目，界面为简体中文。每个人在自己的 Mac 上安装和配对。仓库提供插件、后台服务与移动网页源码，不包含 Codex、Tailscale、用户账号或预配对的设备。

> **配对意味着授权。** 已配对浏览器可以查看当前账号的本地交互会话，并以原会话权限提交任务。仅在本人控制的设备上使用。请先阅读[权限边界](SECURITY.md)。

## 安装

需要一台已登录桌面端的 Mac、一部 iPhone，以及下列组件。

- 支持插件和原生会话队列的 Codex CLI。优先选用 ChatGPT 或 Codex 桌面端内置版本。队列使用实验接口，安装前会检查本机协议。
- [Node.js](https://nodejs.org/) 22 或更高版本，以及可运行 `swiftc` 的 Xcode 或 Command Line Tools。项目无第三方 npm 运行依赖。
- 两端使用同一 Tailscale 账号，设备无标签。Mac 可执行 `tailscale status`，网络启用 [MagicDNS 和 HTTPS](https://tailscale.com/docs/how-to/set-up-https-certificates)，允许使用 [Serve](https://tailscale.com/docs/features/tailscale-serve)。申请证书时设备的完整域名会出现在公开的证书透明度日志中，请提前检查机器名称。

从 [Releases](https://github.com/huangshouji/CodexRelay/releases/latest) 下载 `CodexRelay-v*.zip` 和 `SHA256SUMS`，在下载目录运行 `shasum -a 256 -c SHA256SUMS`。解压后在项目目录运行下列命令，也可以依次打开「检查环境.command」和「安装.command」。

```sh
npm run doctor
node install.mjs
npm run status
```

请使用当前登录用户执行，无需 sudo 或 npm install。环境检查不会更改登录项和转发。安装会编译二维码窗口、登记本地插件、启用登录自启动，并在 Tailscale 私网增加 HTTPS 端口 7449。若端口已有其他用途，安装会停止。

如果自动检测到的工具不兼容，可在运行检查和安装前通过环境变量 `RELAY_CODEX`、`RELAY_TAILSCALE` 指定相应可执行文件的绝对路径。`.command` 文件还支持 `RELAY_NODE`。

## 首次使用

1. 保持 Mac 登录、联网、唤醒，打开 ChatGPT 桌面端并登录 Codex。Mac 和 iPhone 使用同一个 Tailscale 账号。
2. 点击 Mac 上 Codex 左侧的 **配对管理**。若侧栏没有该入口，可在 Mac 上打开[本机管理页](http://127.0.0.1:17592/)。页面直接显示二维码和已配对设备，无需发消息。管理页仅供 Mac 本机使用。
3. 打开 iPhone 的 Tailscale，扫码进入 Safari。要独立图标时，先在分享菜单选择「添加到主屏幕」，然后从图标启动 Relay。Safari 与主屏幕 Web App 可能分别保存授权。
4. 在手机上点「请求配对」。核对两端显示的 6 位数字，确认一致且是本人发起的请求后，在 Mac 上点「允许配对」。手机将自动进入会话列表。核对数字无需输入，3 分钟后请求失效，未获允许的请求不能查看会话。
5. 在列表搜索标题、首条消息或路径，或按工作目录筛选。点进已有会话发送文字。Mac 和 iPhone 浏览的是同一条记录。

如果需要备用方式，在 Mac 双击 **配对.command**，在手机展开「使用备用配对码」，输入窗口中的 8 位一次性配对码。配对码有效 5 分钟，最多尝试 5 次。打开新窗口时原码失效。

## 日常切换

- **Mac → iPhone**　在对应 Codex 会话中说「用 $relay:phone 把当前会话接到手机」。插件会在 Mac 显示直达本会话的二维码和链接，使用已配对的 Safari 打开。手机也可以直接从列表选择。安装时已打开的 Codex 会话可能需要新开会话或重启桌面端才能发现新插件。
- **iPhone → Mac**　点会话顶部的显示器图标并确认，ChatGPT 桌面端会收到打开原会话的请求。注意这可能将对话显示在 Mac 屏幕上。
- **消息排队**　Mac 正在工作时，消息等待当前轮结束。还没开始的 Relay 消息可点「撤回」。队列被桌面接收后就无法从这里取消。断网后请先核对状态，再使用原消息的「重试」。同一请求编号有 7 天防重记录，重新输入一条相同的消息会生成新编号。
- **历史和状态**　网页在前台约每 3 秒刷新详情、每 10 秒刷新列表。列表最多显示 2000 条本地未归档交互会话，每页详情包含 20 轮摘要。最近的运行状态根据已保存的轮次推断，异常退出后可能暂时不准。置顶、草稿和待确认记录只存在当前浏览器。
- **适用范围**　当前版本接续已有会话，支持文本、代码块、复制和历史翻页。工具原始输出、推理、附件原件和部分轮内消息不显示。新建、审批、正在执行的任务中断和文件审查请在 Mac 操作。主机休眠、关机、注销、应用等待授权或私网断开时，无法保证立即处理。空闲会话排队约 14 秒仍未开始，Relay 会尝试在后台用桌面链接打开它。

## 管理

侧栏图标使用 [OpenAI 的全局应用入口](https://developers.openai.com/plugins/build/extensions#sidebar-apps)。插件只注册一个全局入口，不操作侧栏中的会话。更新插件后若暂未看到入口，在手头任务结束后退出并重新打开桌面端。入口的位置和显示由客户端管理。也可以在这台 Mac 上直接访问下方本机网页。

[管理页](http://127.0.0.1:17592/)显示待处理的请求、已配对的设备和浏览器、最近使用时间及过期时间。点「解除」可单独撤销一条授权，多条授权时也可以选择「全部解除」。同一台 iPhone 的 Safari 和主屏幕版可能各占一条。已提交的任务不受影响。

| Mac 文件 | 用途 |
| --- | --- |
| 检查环境.command | 检查工具、协议、私网及端口 |
| 配对.command | 弹出二维码和新的配对码 |
| 状态.command | 查看服务、设备数量、配对数和私网地址 |
| 撤销配对.command | 立即使所有 Relay 登录及未用配对码失效，不取消已提交的任务 |
| 安装.command | 安装或更新服务、扫描同账号 iOS 设备、登记插件并开启登录自启动 |
| 卸载.command | 关闭本服务，移除本机凭证、插件和本服务的独立转发。保留项目源码、Codex 历史和已有任务 |

手机端点设备名称 →「解除配对」可以退出当前浏览器。设备丢失时请先用 Mac 撤销配对，再从 Tailscale 移除设备。远程撤销不能擦除离线手机已有的本地数据。

## 在配对管理页更新

从 v1.5.0 起，Mac 的[配对管理](http://127.0.0.1:17592/)和 Codex 侧栏应用会在主机名旁显示当前版本。打开页面不会自动请求 GitHub。

1. 点击 **检查更新**。Relay 查询 [GitHub 上最新的正式版](https://github.com/huangshouji/CodexRelay/releases/latest)，只接受高于当前版本的稳定版本。从 v1.7.0 起，发现新版本会同时显示该版本的 GitHub 发布说明。检查结果可用于升级 15 分钟。
2. 有新版时，确认页面显示的目标版本。若有待确认的配对请求，请先处理，再点击 **一键升级**。页面会显示下载、校验、构建和重启进度。
3. 服务恢复后页面自动重连。重新打开管理页可使用新界面。若 Codex 仍显示旧界面，请在手头任务结束后重新打开桌面端。

升级只替换运行副本并重新登记插件，保留配对状态、原设备列表、手机网址、登录项和 Tailscale 转发。重启时会暂时断开连接，未使用的备用码会失效。新版本注册或启动失败时，升级程序会尝试恢复上一版。若显示自动恢复未完成，请用原版安装包重新安装。

需要 Mac 能访问 GitHub、具备原安装所需的 Node.js、Swift 和 Codex CLI。此功能使用固定的上游仓库，下载与校验规则见[安全说明](SECURITY.md)。iPhone 无法执行软件升级。

## 手动升级与卸载

首次从 v1.4.0 或更早版本升级时，使用下方手动流程。需要刷新已登记设备或工具路径时也可以重新安装。

从发布页下载目标版本，核对校验和，解压到新目录。待当前操作完成后在新目录重新运行环境检查和安装。服务会短暂重启，待确认的请求及未使用的备用码会失效。同一 Tailscale 账号、Mac 私网域名和设备标识下，已保存的有效授权可继续使用。切换 Tailscale 账号或主机域名后需要重新配对。

升级前先看更新记录。若新版本不兼容且旧版支持当前状态格式，可用旧版源码重新安装。请勿为升级先卸载，卸载会清除授权。要彻底停用服务，执行 `node install.mjs remove`，然后在手机上清除该站点数据。

## 安全和运行方式

配对设备能读取当前账号的本地会话并以原会话权限提交任务。仅配对本人掌控的设备。不要将配对码、登录凭证或含有私密对话的截图发送到聊天。

- [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) 在私网提供 HTTPS。独立端口 7449 转发到本机回环地址 127.0.0.1 的 17591 端口。安装脚本不启用 Funnel，也不重置其他转发。
- 后端校验 Host、Tailscale 用户、登记设备地址、来源及配对凭证。访问仅限此 Mac 与安装时检测到的同账号 iOS 设备。配对凭证有效 30 天，保存在对应浏览器源下，服务端保存摘要并限制设备。
- 管理页仅监听 127.0.0.1 的 17592 端口，使用 lsof 核对浏览器连接所属的 macOS 用户，拒绝代理转发和跨站操作。不要把管理端口加入 Tailscale Serve 或其他代理。二维码只含手机私网入口。备用码签发和命令行管理通过当前用户的本地 Unix 套接字提供。
- 服务用 [Codex App Server](https://developers.openai.com/codex/app-server/) 的标准输入输出接口查询历史和操作队列。只允许固定的方法，网页不接收任意 RPC、命令或文件路径。不会复制登录密钥、直接修改 Codex 数据库或自动批准请求。Codex 本身按原有账号和模型设置处理消息。
- [插件](https://developers.openai.com/plugins/build/plugins)名为 relay@relay-local，技能为 `$relay:pair` 和 `$relay:phone`。独立页面由插件内的 relay_pairing 通过标准输入输出提供。配对工具仅向应用开放，页面通过本机管理接口读取状态、处理设备配对和更新软件。页面不向聊天发送消息，不读取或修改会话。
- 登录项位于 ~/Library/LaunchAgents/local.codex.relay.plist，运行副本和授权状态保存在 ~/Library/Application Support/CodexRelay/。安装后可移动源码目录。更改源文件后运行「安装.command」更新副本。
- 本项目的开发验证环境为 macOS、ChatGPT 内置 Codex CLI 0.180.0-alpha.5.1、Tailscale CLI 1.106.7、Homebrew Node.js 23 和 Swift 编译器。没有 npm 运行依赖。在本目录执行 npm test 运行隔离测试。队列依赖实验接口，桌面端升级后若不兼容，应重新验证。

## 故障排查

- **无法打开网址**　双击「状态.command」核对网址，检查两端是否已连接 Tailscale 和能否解析设备域名。若使用代理，让这台 Mac 的具体 ts.net 域名走 Tailscale 直连。
- **提示设备不匹配**　确认 iPhone 的 Tailscale 账号。若刚刚加入、移除后重新加入或换了新手机，连接后重新运行「安装.command」刷新设备列表，再配对。
- **长时间排队**　检查 Mac 桌面端登录状态，点显示器按钮打开原会话，查看是否在等待你确认操作。不要连续复制发送同一条指令。
- **无法配对**　确认 Mac 的「配对管理」页已打开，刷新手机页面后重新请求。若看到旧版的 8 位码界面，请重新加载页面。备用配对码过期或尝试次数用完后，双击「配对.command」重新获取。使用普通 Safari 标签页或主屏幕图标，允许网站存储。请勿将配对码写入网址。

## 共同维护

欢迎提交 [Issue](https://github.com/huangshouji/CodexRelay/issues) 或 Pull Request。开发、验证和发布步骤见[贡献指南](CONTRIBUTING.md)。本项目采用 [MIT 许可证](LICENSE)。OpenAI、ChatGPT、Codex 和 Tailscale 等名称归各自权利人所有。
