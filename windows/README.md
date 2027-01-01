# Codex Relay · Windows

使用 iPhone 通过 Tailscale Serve 访问 Windows 上的 Codex 会话。管理页只在本机开放，手机端只接受已登记的 iPhone 和账号。已配对的浏览器可以查看会话、提交任务，请先阅读[安全说明](../SECURITY.md)。

## 准备环境

在登录 Codex 的 Windows 账户中使用 PowerShell。需要 Node.js 22 或更高版本、支持会话队列的 Codex CLI、Windows 自带的 `tar.exe` 和 Tailscale CLI。脚本优先查找桌面版附带的 Codex。若有需要，用 `RELAY_CODEX` 和 `RELAY_TAILSCALE` 指定相应可执行文件的完整路径。

电脑和手机应登录同一 Tailscale 账号。请启用 MagicDNS、私网 HTTPS 和 Serve。申请 HTTPS 证书时机器域名可能出现在公开的证书透明度日志中。电脑使用标签身份时无法自动核对同一账号，必须手动确认登记的手机和登录名。

从 [GitHub Releases](https://github.com/huangshouji/CodexRelay/releases/latest) 下载 `CodexRelay-v*.zip` 和 `SHA256SUMS`。用 `Get-FileHash .\CodexRelay-v1.12.1.zip -Algorithm SHA256` 核对摘要后解压完整目录，在 `windows` 目录打开 PowerShell。请保留同级 `lib`、`public`、`manager`、`plugins` 目录。脚本使用其中的共享核心模块与前端资源。

## 首次安装

```powershell
.\prepare.ps1 -Check
.\prepare.ps1
$app = Join-Path $env:LOCALAPPDATA 'CodexRelay\app'
codex plugin marketplace add "$app"
codex plugin add relay@relay-local
Set-Location -LiteralPath $app
node tailscale-setup.mjs
.\start.ps1 -Open
```

- `-Check` 仅检查依赖。安装脚本会在 `%LOCALAPPDATA%\CodexRelay` 创建受权限保护的运行目录。若已有同名市场或已有安装，请使用下面的更新流程。
- 选择自己的无标签 iPhone，核对账号后输入 `ON`。脚本只在端口 7449 空闲时创建专用 Serve 转发。不要启用 Funnel，也不要转发本机的管理端口。若取消设置，手机端保持关闭。
- 在 [本机配对管理页](http://127.0.0.1:17592/) 或 Codex 侧栏扫码。iPhone 连接 Tailscale 后打开网址并请求配对。请在两端核对六位数字，一致时再在电脑上允许。每个浏览器分别授权。
- 重新登录后会自动启动（`prepare.ps1` 默认在当前用户的「启动」文件夹创建 `Codex Relay.lnk`，如需跳过可加 `-NoAutoStart`）。也可随时在运行目录用 `node control.mjs autostart on|off|status` 开关或查看自启动状态，用 `node control.mjs start` 或 `.\start.ps1 -Open` 立即启动。

## 在手机上听写和回答问题

首次升级后请在 Safari 刷新一次，或重新打开主屏幕上的 Relay。之后可点首页「会话」右侧的「刷新页面」载入新版界面。右上角原有图标只刷新列表。点聊天框或题卡旁的麦克风开始中文听写，点「完成」后可以改字，点「取消」恢复原文。浏览器或系统可能在线处理语音。Relay 只在你发送或提交时接收文字。若语音识别不可用，可以用 [iPhone 键盘听写](https://support.apple.com/zh-cn/guide/iphone/-iph2c0651d2/ios)。

最近会话里的 Codex 异步提问支持点选、补充文字或直接自填。所有待答题填完后点「提交回答」。提交成功后显示「已回答」，其他 Relay 页面同步后会收起选项。桌面原生提问可能仍然可见，无需再次作答。命令、文件和系统权限审批仍在电脑端处理。

## 手机直达和自动排队

打开已有的空闲会话，输入文字后直接发送。若电脑已释放该会话，Relay 会让 Codex 在原会话中开始新一轮。手机启动的任务会显示「可直达」，运行期间可继续补充消息或回答题卡，无需手动开启等待。任务结束后释放该会话。手机首页在 CodexRelay 名称下显示运行版本。

在手机点发送或提交回答时，Relay 优先直达。如果电脑仍占用会话，或前面已有消息在等待，Relay 会自动提交到 Codex 原生队列，接收前仍可撤回。需要直接向仍在进行的桌面任务补充信息时，可在该任务中使用 `$relay:phone 等待手机消息`，两分钟内接收一次。如果断线或无法确认是否送达，手机会保留原文。请先核对会话，再重试原消息。

## 编辑已配对设备

在「已配对设备」中找到对应的浏览器，点「编辑」即可修改显示名称和授权有效期。名称留空可恢复原名，原始设备身份不会改变。只改名时选择「保持不变」即可保留原来的到期时间。

新配对默认有效 30 天。可从保存时起设置 1、7、30、90、180 或 365 天，也可按电脑本地时间指定到期日期和时刻。选择「永不过期」并确认后，该配对不再自动到期，仍可改回限时或随时解除。已过期或已解除的设备必须重新配对。同一部手机的 Safari 与主屏幕授权可分别管理。

## 软件更新

从 v1.7.0 起，在本机管理页或 Codex 侧栏点「检查更新」。有新正式版时会显示版本号和该版本的 GitHub 发布说明。处理完待确认的配对请求后点「一键升级」。程序校验发行包并在独立目录准备新版，随后短暂重启服务。插件注册或启动失败时会尝试恢复旧版。手机无权发起更新。

从 v1.8.1 起，服务恢复后，侧栏和本机管理页会自动加载新版界面。编辑设备或确认解除配对时会等操作结束再切换。也可以点右上角「刷新」重新加载界面和配对状态。从更早版本升级时，已打开的旧页面需要重新打开一次。

v1.6.0 及更早版本请手动执行以下命令。打开新版解压目录下的 `windows` 文件夹，确认已有 `relay-local` 市场指向当前安装。先关闭以旧版运行目录为工作目录的终端。v1.7.0 及以上版本可直接一键升级至 v1.12.1。

```powershell
$app = Join-Path $env:LOCALAPPDATA 'CodexRelay\app'
.\prepare.ps1 -Update -Check
node "$app\control.mjs" stop
.\prepare.ps1 -Update
codex plugin add relay@relay-local
& "$app\start.ps1" -Open
```

手动更新保留配对状态、已登记的 Tailscale 设备和 Serve 转发，旧程序和旧配置在同一用户私有目录中单独备份。若原服务已停止，可跳过停止命令。原本已通过 Tailscale 配对的手机无需重新配对。未登记私网设备时，请从运行目录执行 `node tailscale-setup.mjs` 并完成配对。请勿分享运行目录或备份。

## 停用和测试

可在管理页解除单台设备，或从运行目录执行 `node control.mjs revoke` 撤销全部配对。卸载前执行 `node tailscale-setup.mjs` 并输入 `OFF` 停用 Relay 的 Serve 入口，再执行 `node control.mjs autostart off` 关闭登录自启动，最后执行 `node control.mjs stop`。确认插件和市场属于本次安装后，使用 `codex plugin remove relay@relay-local` 和 `codex plugin marketplace remove relay-local` 取消注册。

从源码的 `windows` 目录运行 `npm test`。测试使用模拟设备和临时目录，不需要真实手机。
