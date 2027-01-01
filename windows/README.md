# 在 Windows 上安装 Codex Relay

[功能介绍](../README.md) · [Tailscale 设置](../docs/tailscale.md) · [首次配对](../README.md#首次配对) · [日常管理](#日常管理) · [手动更新](#手动更新) · [停用与卸载](#停用与卸载)

首次安装用登录 Codex 的 Windows 用户打开 PowerShell。已经有「配对管理」的用户可直接[检查更新](../README.md#更新与维护)，不用重复安装。

## 安装前准备

| 组件 | 准备方法 | 检查方法 |
| --- | --- | --- |
| Codex 桌面端和 CLI | 登录桌面端并打开一条本地会话。脚本优先使用桌面版附带的 `codex.exe`。 | 下文的 `-Check` 会检查插件、会话接续和队列协议。 |
| [Node.js](https://nodejs.org/en/download) | 选择 Windows 安装程序，使用 22 或更高版本。安装后重新打开 PowerShell。 | `node --version` |
| Tailscale | 完成[电脑与 iPhone 的安装、登录和 HTTPS 设置](../docs/tailscale.md)。 | `tailscale status` 能看到自己的 iPhone。 |
| Windows 自带的 tar | 升级程序用它检查和解压发布包。 | `tar.exe --version` |

电脑使用 Tailscale 标签身份时，Windows 版本允许手动选择并核对本人控制的无标签 iPhone。普通个人设备请在两端使用同一账号。建议先看[设备登记规则](../docs/tailscale.md#无标签设备是什么意思)。

## 下载与校验

1. 从 [GitHub 最新正式版](https://github.com/huangshouji/CodexRelay/releases/latest) 的 **Assets** 下载 `CodexRelay-v*.zip` 和 `SHA256SUMS`，保留原文件名并放在同一个空文件夹。
2. 打开该文件夹，在地址栏输入 `powershell` 并回车。执行下面的命令，校验通过后会解压到新目录并进入 `windows` 文件夹。

```powershell
& {
    $sum = (Get-Content -LiteralPath .\SHA256SUMS -Raw).Trim()
    if ($sum -notmatch '^([0-9a-fA-F]{64})\s+(CodexRelay-v\d+\.\d+\.\d+\.zip)$') {
        throw 'Unexpected SHA256SUMS format'
    }
    $expected = $Matches[1]
    $zip = $Matches[2]
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) {
        throw 'SHA-256 mismatch'
    }
    Expand-Archive -LiteralPath $zip -DestinationPath . -ErrorAction Stop
    Set-Location -LiteralPath (Join-Path ([IO.Path]::GetFileNameWithoutExtension($zip)) 'windows')
}
```

如有报错，先停止并核对文件来源、文件名和版本。手动解压时请保留整个目录，`windows` 需要使用上一级的 `lib`、`public`、`manager` 和 `plugins`。**以下首次安装步骤在同一个 PowerShell 窗口中按顺序执行，每步成功后再继续。**

## 首次安装

### 1. 检查环境

当前目录应能看到 `prepare.ps1`。以下命令只检查依赖和共享文件，不会配置手机入口。

```powershell
.\prepare.ps1 -Check
```

看到 `Windows, Node.js, Tailscale and Codex protocol checks passed.` 且脚本无报错即可继续。如果提示找不到工具或 Codex 协议不兼容，先看[安装问题](#安装问题)。

### 2. 创建运行目录并注册插件

```powershell
.\prepare.ps1
```

成功后会创建当前用户专属的 `%LOCALAPPDATA%\CodexRelay` 目录，并默认启用登录自启动。若不想自启动，本步改用 `.\prepare.ps1 -NoAutoStart`。已有安装时请勿删除目录，改看[手动更新](#手动更新)。

接下来使用检查通过的 Codex 程序注册本地插件。即使直接输入 `codex` 找不到命令，也可以使用下列方式。

```powershell
$root = Join-Path $env:LOCALAPPDATA 'CodexRelay'
$app = Join-Path $root 'app'
$codex = (Get-Content -LiteralPath "$root\config.json" -Encoding UTF8 -Raw | ConvertFrom-Json).codex
& $codex plugin marketplace add "$app"
& $codex plugin add relay@relay-local
```

若提示 `relay-local` 已存在，先用 `& $codex plugin marketplace list` 核对来源。仅在它已指向本次安装的 `$app` 时跳过添加市场这一步，继续添加插件。不要删除其他项目的市场。

### 3. 登记 iPhone

```powershell
Set-Location -LiteralPath $app
node tailscale-setup.mjs
```

1. 根据设备名和登录名找到自己的 iPhone，输入它前面的序号并回车。Windows 每次登记一部 iPhone。
2. 确认设备归属后，输入大写 `ON` 并回车。直接回车会取消，手机入口仍关闭。
3. 看到「设置已保存」后按回车结束。脚本只会为 Relay 添加私网 HTTPS 端口 `7449`，不覆盖其他服务的转发。如果看到「输入 OFF」说明已有登记，想保留时直接回车。

### 4. 打开配对管理

```powershell
.\start.ps1 -Open
node control.mjs status
```

电脑浏览器应打开[本机管理页](http://127.0.0.1:17592/)。确认管理页有二维码，状态命令显示私网网址。现在按[首次配对](../README.md#首次配对)用 iPhone 扫码，在两端核对 6 位数字，在电脑点「允许配对」。

## 日常管理

以后重新打开 PowerShell，先进入运行目录。已启动时，第二条命令只打开管理页。

```powershell
Set-Location -LiteralPath "$env:LOCALAPPDATA\CodexRelay\app"
.\start.ps1 -Open
```

| 操作 | 在运行目录执行 |
| --- | --- |
| 查看服务、私网入口、有效配对数和自启动状态 | `node control.mjs status` |
| 检查登录自启动 | `node control.mjs autostart status` |
| 启用或关闭登录自启动 | `node control.mjs autostart on` 或 `node control.mjs autostart off` |
| 立即启动或停止服务 | `node control.mjs start` 或 `node control.mjs stop` |
| 使所有浏览器授权失效 | `node control.mjs revoke`，仅移除一条时请在管理页操作 |

配对管理还支持[重命名、调整有效期、解除单台设备](../README.md#管理设备)。手机端操作见[发送、语音、答题和文件预览](../README.md#手机上怎么用)。

## 更换或重新登记 iPhone

1. 先在电脑的配对管理页解除旧浏览器授权。确认新手机已经加入 Tailscale，且电脑能看到它。
2. 在运行目录执行 `node tailscale-setup.mjs`。已有登记时，输入大写 `OFF` 暂停原入口，等待保存并按回车关闭。此时原手机会断开。
3. 再执行一次 `node tailscale-setup.mjs`，核对新手机和账号，输入序号并用 `ON` 确认。如果第一次就出现设备列表，直接进行选择即可。
4. 重新打开管理页扫码配对。若电脑的标签或身份变化，也要重新核对并登记。

## 手动更新

v1.7.0 起优先使用电脑「配对管理」→「检查更新」→「一键升级」。可先阅读发布说明。v1.6.0 及更早版本，或需要更新本机工具路径时，按以下步骤手动更新。

从新发布包完成[下载与校验](#下载与校验)。在**新解压目录的 `windows` 文件夹**中执行，先关闭其他以旧运行目录为当前目录的终端。确认 `relay-local` 仍指向本次安装。若服务已停止，可跳过停止命令。

```powershell
$root = Join-Path $env:LOCALAPPDATA 'CodexRelay'
$app = Join-Path $root 'app'
.\prepare.ps1 -Update -Check
node "$app\control.mjs" stop
.\prepare.ps1 -Update
$codex = (Get-Content -LiteralPath "$root\config.json" -Encoding UTF8 -Raw | ConvertFrom-Json).codex
& $codex plugin add relay@relay-local
& "$app\start.ps1" -Open
```

手动更新会保留配对和 Tailscale 登记，并把旧运行目录和配置备份在当前用户目录。原先未启用登录自启动且希望保持关闭时，安装行使用 `.\prepare.ps1 -Update -NoAutoStart`。完成后到手机首页点「刷新页面」。不要分享配置文件、运行目录或备份。

## 安装问题

| 现象 | 处理方法 |
| --- | --- |
| 找不到 `prepare.ps1` 或提示 `Missing shared file` | 确认从完整发布包解压，进入包含 `prepare.ps1` 的 `windows` 文件夹。 |
| 找不到 Codex 或缺少协议 | 更新 Codex 桌面端。安装了多个版本时，把 `$env:RELAY_CODEX` 设为兼容的 `codex.exe` 绝对路径，再运行检查。`$env:RELAY_TAILSCALE` 同理指向 `tailscale.exe`。 |
| 出现 `Existing Relay directory` | 已创建过运行目录。若中途退出，重新设置 `$root`、`$app` 和 `$codex`，从未完成的步骤继续。正常升级使用 `-Update`。 |
| 脚本执行受组织策略限制 | 保留原有策略，请设备管理员检查脚本来源与允许的执行方式。 |
| 没有可登记的设备、端口冲突或扫码超时 | 查看 [Tailscale 排查表](../docs/tailscale.md#按症状排查)。 |
| 侧栏没有插件 | 在本机浏览器打开管理页。核对插件已注册，等任务结束后退出并重新打开桌面端。 |

## 停用与卸载

临时停用可关闭登录自启动并停止服务。确定不再使用时，按以下顺序清理，避免留下旧授权和私网入口。

1. 在服务仍运行时，通过配对管理解除所有设备。
2. 进入 `%LOCALAPPDATA%\CodexRelay\app`，运行 `node tailscale-setup.mjs`。若询问是否停用，输入 `OFF` 并等设置保存。若已经显示设备列表，直接回车取消即可。
3. 执行 `node control.mjs autostart off`，再执行 `node control.mjs stop`。
4. 使用注册时的 Codex CLI，先用 `codex plugin marketplace list` 核对 `relay-local` 归属，再执行 `codex plugin remove relay@relay-local` 和 `codex plugin marketplace remove relay-local`。若 CLI 不在 PATH 中，使用上文的 `& $codex` 代替 `codex`。
5. 确认不再需要本机授权和备份后，再处理 `%LOCALAPPDATA%\CodexRelay` 和手机站点数据。停用 Relay 不会取消已提交的 Codex 任务。

[返回首页](../README.md) · [安全说明](../SECURITY.md) · [报告问题](https://github.com/huangshouji/CodexRelay/issues)
