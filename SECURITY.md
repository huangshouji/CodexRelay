# 安全说明 · Security

[私密报告漏洞 / Report a vulnerability privately](https://github.com/huangshouji/CodexRelay/security/advisories/new)

请在私密报告里说明版本、最小复现步骤、受影响的权限和预期行为。请使用虚构数据，勿在公开 Issue、PR、截图或附件中放入账号、会话内容、主机名、二维码、令牌或运行目录。维护优先针对最新发行版。

Use the private report link above for sensitive findings. Include affected versions, impact and a minimal reproduction with synthetic data. Keep device identifiers, credentials and chat contents out of public reports.

## 适用场景

单人使用的可信 Mac，配合本人控制的 iPhone。手机可见本地未归档交互会话中的文字、工作目录和排队消息。提交的指令在原会话的权限范围内运行，可能修改文件、访问网络或产生用量费用。不要在共用账号、不可信多用户主机或公开网络上部署。

## 访问边界

- 手机通过 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) 的 HTTPS 端口 7449 连接。后端只监听 127.0.0.1:17591，检查身份头和设备地址，另需浏览器授权。本机进程可能自行构造代理头，因此还必须信任本机环境。
- 管理端位于 127.0.0.1:17592，检查回环地址、连接所属用户、来源和操作类型。同一 macOS 用户下运行的进程属于可信边界。禁止把管理端口、Unix 套接字或手机后端直接转发给外部网络。不要开启 Funnel。
- 配对时核对两端的数字，或使用 5 分钟内有效的备用码。已配对浏览器在站点本地存储保存最长 30 天有效的访问凭证，Mac 保存摘要。共享解锁后的浏览器可能授予他人访问权。手机与 Mac 上的本地数据均需妥善保护。
- 私有运行目录位于 `~/Library/Application Support/CodexRelay/`，其中可能包含设备与账号信息、消息回执和授权摘要。发布时只用项目 Git 标签打包。不要分发已安装的副本。
- 变更 Codex 登录账号前，先在 Mac 解除所有配对并清除手机端相关站点数据。Relay 的确认对象是设备与浏览器，切换 Codex 账号可能改变它们能看到的会话。

## 手机遗失或疑似凭证泄露

在 Mac 上从管理页解除设备，或执行 `node control.mjs revoke` 使所有配对失效。从 Tailscale 移除遗失的设备，并检查已进入 Codex 队列的任务。撤销授权无法取消已提交的任务或擦除手机本地数据。
