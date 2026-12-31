---
name: pair
description: 在这台 Mac 的 Codex 右侧打开「手机接力」配对管理页。适用于配对 iPhone、扫码连接、处理手机请求、查看或解除某个已配对设备。
---

# 配对管理

用户想打开配对管理、添加手机、扫码、查看配对设备或管理访问时，使用 Codex 的 open_in_codex 工具，在当前会话右侧打开管理页。参数如下。

```json
{"placement":"right","target":{"type":"browser","url":"http://127.0.0.1:17592/"}}
```

如果当前客户端没有打开面板的能力，提供 [配对管理](http://127.0.0.1:17592/) 链接，请用户在这台 Mac 上打开。此页面仅供 Mac 本机使用，不要把管理地址当成 iPhone 的访问地址。

新配对时，请用户打开手机的 Tailscale，扫描页面中的二维码，在手机点「请求配对」，本人核对两端的数字后在 Mac 上点「允许配对」。如果要使用主屏幕版，先在 Safari 中添加到主屏幕，从主屏幕图标打开后再发起请求。由用户本人核对并选择是否允许。不要提取或转述数字，不能代点允许，也不要在聊天里索要凭证。解除授权也让用户在页面中点对应设备的「解除」。

页面打开不表示配对成功。若页面无法打开，用下方命令检查服务。

```sh
"$HOME/Library/Application Support/CodexRelay/app/node" "$HOME/Library/Application Support/CodexRelay/app/control.mjs" status
```

只在用户明确需要备用八位码时使用 phone 技能中的配对窗口。
