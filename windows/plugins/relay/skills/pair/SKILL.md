---
name: pair
description: 在这台 Windows 电脑的 Codex 右侧打开「手机接力」配对管理页。适用于配对 iPhone、扫码连接、处理手机请求、查看或解除某个已配对设备。
---

# 配对管理

用户想打开配对管理、添加手机、扫码、查看配对设备或管理访问时，使用 Codex 的 open_in_codex 工具，在当前会话右侧打开管理页。参数如下。

```json
{"placement":"right","target":{"type":"browser","url":"http://127.0.0.1:17592/"}}
```

如果当前客户端没有打开面板的能力，提供 [配对管理](http://127.0.0.1:17592/) 链接，请用户在这台 Windows 电脑上打开。此页面仅供本机使用，不要把管理地址当成 iPhone 的访问地址。

请用户在已登记的 iPhone 上连接 Tailscale，扫描电脑管理页的二维码。手机点「请求配对」，由用户本人核对两端六位数字并在电脑上允许。不要代点允许、抄录数字或索要凭证。解除配对也由用户点击「解除」。

管理页打不开时，请在 PowerShell 中执行以下命令启动已安装的服务。

```powershell
& "$env:LOCALAPPDATA\CodexRelay\app\start.ps1"
```

页面打开并不代表配对成功。不要更改系统证书信任、网络设置或防火墙。
