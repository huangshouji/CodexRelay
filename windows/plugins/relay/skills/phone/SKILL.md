---
name: phone
description: 在 Windows 电脑上使用 iPhone 经本地局域网或已配置的 Tailscale 接续当前 Codex 会话，查询手机接力状态或撤销全部配对。
---

# 手机接力

使用 Windows PowerShell。先检查服务，只在用户明确要求接力当前会话时调用 handoff。二维码和接力链接不含凭证，未配对的手机仍需电脑端核对。

```powershell
$relay = "$env:LOCALAPPDATA\CodexRelay\app"
& (Get-Content -LiteralPath "$relay\node.txt" -First 1) "$relay\control.mjs" status
```

接力当前会话时将末尾的 status 改为 handoff。只提供命令输出的可用链接。局域网模式下让用户用连接到可信局域网的 iPhone 扫码，首次连接须核对证书指纹。Tailscale 模式下让用户在登记的 iPhone 上连接私网后再扫码。未启用的入口不要猜测网址。

配对或解除某台设备时使用 pair 技能打开本机 http://127.0.0.1:17592/ 。不得代点授权或转述配对数字，不读取设备凭证或授权文件。只有用户明确要求撤销所有配对时，才将 status 换成 revoke。不要自行更改网络、证书信任、Tailscale 或防火墙设置。
