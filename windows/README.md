# Codex Relay · Windows 预览版

本目录包含 Windows 运行程序、插件和测试。手机可通过局域网 HTTPS 或 Tailscale Serve 接续电脑上的 Codex 会话。一次启用一个入口，两种入口分别配对。根目录的 macOS 安装包和自动升级流程不适用于 Windows。

## 首次安装

从 [GitHub Releases](https://github.com/huangshouji/CodexRelay/releases/latest) 下载 `CodexRelay-v*.zip` 和 `SHA256SUMS`。在下载目录中用 `Get-FileHash .\CodexRelay-v1.6.0.zip -Algorithm SHA256` 核对摘要后解压。已配对的浏览器能读取本地会话并提交任务，请先阅读[安全说明](../SECURITY.md)。

在 Windows 中以日常使用 Codex 的账户打开 PowerShell。准备 Node.js 22 或更高版本、OpenSSL（建议 3.x）和支持实验性队列协议的 Codex CLI。脚本会查找桌面版附带的 Codex 和 PATH 中的程序。也可在当前 PowerShell 中通过 `RELAY_CODEX`、`RELAY_OPENSSL` 和 `RELAY_TAILSCALE` 环境变量指定可执行文件完整路径。

1. 进入源码的 `windows` 目录。运行 `Get-NetIPConfiguration`，找到有默认网关的物理网卡。把下面的示例地址替换为该网卡的私网 IPv4 地址。`-Check` 只检查依赖和网络。

   ```powershell
   .\prepare.ps1 -LanIP 192.168.42.10 -Check
   .\prepare.ps1 -LanIP 192.168.42.10
   ```

   默认只接受同子网连接。若手机位于可互通的另一个可信子网，可在准备时加 `-AllowRouted192`，允许来自 `192.168.0.0/16` 的设备请求配对。该选项要求电脑地址也在此范围内。脚本不会更改路由、防火墙或系统信任设置。

2. 脚本在 `%LOCALAPPDATA%\CodexRelay` 内创建有访问权限限制的配置、证书、私钥和运行目录，遇到已有安装会停止。确认 Codex 中没有其他名为 `relay-local` 的市场后，注册插件并启动程序。

   ```powershell
   $app = Join-Path $env:LOCALAPPDATA 'CodexRelay\app'
   codex plugin marketplace add "$app"
   codex plugin add relay@relay-local
   Set-Location -LiteralPath $app
   .\start.ps1 -Open
   node control.mjs status
   ```

   重新登录 Windows 后，可在运行目录再次执行 `.\start.ps1 -Open`。脚本不自动添加登录项。管理页仅供本机用户访问，地址为 `http://127.0.0.1:17592/`。请勿转发管理端口或分享运行目录。

## 配对与切换入口

- **局域网**　默认使用所选网卡的 HTTPS 端口 7450。程序核对网卡、地址和网关，网络变化时可能暂停入口。使用 iPhone 扫管理页二维码，核对证书 SHA-256 指纹。若 Safari 无法核对或指纹不一致，请停止连接。无需安装根证书。
- **Tailscale**　电脑和 iPhone 均连接 Tailscale，电脑已启用私网 HTTPS。在运行目录执行 `node tailscale-setup.mjs`，选定自己的无标签 iPhone，输入 `ON`。使用标签身份的电脑无法自动核对同账号，请仔细核对登录名和设备。程序会绑定所选设备和账号，在空闲的 7449 端口配置 Serve，并暂停局域网入口。机器域名可能出现在公开证书透明度日志中。再次运行并输入 `OFF` 可停用该入口并恢复局域网模式。
- **确认**　在手机上请求配对，核对手机与电脑显示的六位数字，确认一致后在电脑上允许。配对有效期为 30 天，可随时在管理页解除。不要批准陌生请求。

## 停用和测试

卸载前，先按需在管理页解除配对，或运行 `node control.mjs revoke` 撤销全部配对。若已启用 Tailscale，请先按上文关闭 Relay 的 Serve 入口，再执行 `node control.mjs stop`。确认插件和市场属于本次安装后，可使用 `codex plugin remove relay@relay-local` 和 `codex plugin marketplace remove relay-local` 取消注册。运行目录和配置需单独处理。

在源码的 `windows` 目录执行 `npm test`。测试使用临时证书，不需要已配对的手机。
