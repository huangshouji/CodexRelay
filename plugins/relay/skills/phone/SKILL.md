---
name: phone
description: 用户想从 iPhone 通过 Tailscale 继续这台 Mac 上的 Codex 会话、查询手机接力入口或状态、使用备用八位配对码、撤销手机接力授权时使用。仅管理本机 Codex Relay 服务。
---

# 手机接力

在 Mac 上执行与用户意图对应的命令。只询问用法、入口或状态时，优先查状态。用户希望手机接手当前会话时，打开接力二维码，已配对的手机可以复用授权。

## 接力当前会话

用户明确要将当前会话转到手机时，在这个会话里运行以下命令。它会从环境读取当前会话编号，显示对应的二维码，不会签发配对码。

```sh
"$HOME/Library/Application Support/CodexRelay/app/node" "$HOME/Library/Application Support/CodexRelay/app/control.mjs" handoff
```

提供命令输出的链接。请用户用已配对的 iPhone Safari 扫码，或在已配对的主屏幕 Relay 中按标题选择该会话。需要切回 Mac 时，可点会话页右上方的显示器按钮。

## 查入口和状态

```sh
"$HOME/Library/Application Support/CodexRelay/app/node" "$HOME/Library/Application Support/CodexRelay/app/control.mjs" status
```

根据输出简述服务状态。如果返回手机访问地址，将其作为可点击链接提供给用户。提示用户在 iPhone 上连接同一个 Tailscale 网络，在 Safari 中打开链接并选择要继续的会话。若没有可用地址，说明实际故障，不猜测网址。

## 配对管理

用户希望配对 iPhone 或管理设备时，按 pair 技能使用 open_in_codex 在当前会话右侧打开 http://127.0.0.1:17592/ 。由用户核对手机和 Mac 上的数字并自己允许。不要代点授权或抄录数字。

## 备用配对码

仅在用户明确要求使用备用八位配对码时，先查入口，再运行以下命令打开 Mac 上的窗口。

```sh
"$HOME/Library/Application Support/CodexRelay/app/node" "$HOME/Library/Application Support/CodexRelay/app/control.mjs" pair-window
```

请用户直接查看 Mac 窗口，在 iPhone 网页上输入配对码。配对码只能显示在 Mac 窗口中。禁止截屏、读取、转述或将配对码发到聊天中，也不要让用户在聊天中提供配对码。窗口打开不代表设备已经配对。

## 撤销全部设备

仅在用户明确要求撤销所有设备的手机接力授权时运行。用户只要求移除某台设备时，打开配对管理页，让用户点击对应设备的「解除」。

```sh
"$HOME/Library/Application Support/CodexRelay/app/node" "$HOME/Library/Application Support/CodexRelay/app/control.mjs" revoke
```

按命令结果报告是否成功。成功后说明所有设备下次接入都需要重新配对。

## 错误处理

如找不到控制脚本或 Node，请说明缺失的路径。其他失败只报告便于排查的原因。不要读取或展示服务凭证、令牌、浏览器 Cookie 或授权文件，不要自动更改 Tailscale 设置。
