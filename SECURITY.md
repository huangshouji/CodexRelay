# 安全说明 · Security

[私密报告漏洞 / Report a vulnerability privately](https://github.com/huangshouji/CodexRelay/security/advisories/new)

请在私密报告里说明版本、最小复现步骤、受影响的权限和预期行为。请使用虚构数据，勿在公开 Issue、PR、截图或附件中放入账号、会话内容、主机名、二维码、令牌或运行目录。维护优先针对最新发行版。

Use the private report link above for sensitive findings. Include affected versions, impact and a minimal reproduction with synthetic data. Keep device identifiers, credentials and chat contents out of public reports.

## 适用场景

单人使用的可信 Mac 或 Windows 电脑，配合本人控制的 iPhone。手机可见本地未归档交互会话中的文字、工作目录和排队消息。提交的指令在原会话的权限范围内运行，可能修改文件、访问网络或产生用量费用。不要在共用账号、不可信多用户主机或公开网络上部署。

## 语音输入和提问

- 在手机页面主动点麦克风并确认后，浏览器才会请求语音识别。浏览器或系统可能把音频发送给其识别服务。Relay 不上传或保存音频。识别后的消息文字按普通草稿处理，提交前请检查内容。
- 题卡回答沿用已有会话的访问校验和桌面消息队列。服务端会重新读取对应会话，检查题目和回答状态。发布、删除等意图仍可能由原会话执行，请核对选项后再提交。命令和文件权限审批仍需在电脑上操作。

## Windows 的访问边界

- 手机只能经 Tailscale Serve 的 HTTPS 端口 7449 连接。仅登记本人控制的无标签 iPhone。电脑有标签时，需手动核对所选设备与账号。配对还需要本人核对六位数字并授权。
- 只在回环地址监听 17591 和 17592 端口。管理页检查当前 Windows 用户、来源和操作类型。本机进程可能自行构造代理头，请勿共用账户或手动转发服务端口。不要启用 Funnel。
- 保护好 `%LOCALAPPDATA%\CodexRelay`，其中包含设备配置、授权摘要和可能存在的升级备份。设备遗失或切换 Codex 账号时，请在电脑上撤销配对并检查队列中的任务。

## macOS 的访问边界

- 手机通过 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) 的 HTTPS 端口 7449 连接。后端只监听 127.0.0.1:17591，检查身份头和设备地址，另需浏览器授权。本机进程可能自行构造代理头，因此还必须信任本机环境。
- 管理端位于 127.0.0.1:17592，检查回环地址、连接所属用户、来源和操作类型。同一 macOS 用户下运行的进程属于可信边界。禁止把管理端口、Unix 套接字或手机后端直接转发给外部网络。不要开启 Funnel。
- 配对时核对两端的数字，或使用 5 分钟内有效的备用码。已配对浏览器在站点本地存储保存访问凭证，Mac 保存摘要。共享解锁后的浏览器可能授予他人访问权。手机与 Mac 上的本地数据均需妥善保护。
- 私有运行目录位于 `~/Library/Application Support/CodexRelay/`，其中可能包含设备与账号信息、消息回执和授权摘要。发布时只用项目 Git 标签打包。不要分发已安装的副本。
- 变更 Codex 登录账号前，先在 Mac 解除所有配对并清除手机端相关站点数据。Relay 的确认对象是设备与浏览器，切换 Codex 账号可能改变它们能看到的会话。

## 配对授权期限

Windows 与 macOS 的新配对默认有效 30 天。只有电脑端管理页可编辑名称和有效期，手机端无法延长自己的授权。选择「永不过期」将取消这条配对的自动到期时间，仍须通过设备、账号和浏览器凭证校验。请只在本人长期控制的设备上启用。设备转交或遗失时请立即解除配对。重命名不会更改 Tailscale 的设备名和身份。

## 手机遗失或疑似凭证泄露

在 Mac 上从管理页解除设备，或执行 `node control.mjs revoke` 使所有配对失效。从 Tailscale 移除遗失的设备，并检查已进入 Codex 队列的任务。撤销授权无法取消已提交的任务或擦除手机本地数据。

## 软件更新

更新由电脑的本机管理接口发起。浏览器不会向 GitHub 传递配对数据、会话或私网地址。只有点击检查或升级才会联系 GitHub，GitHub 可见正常的网络请求信息。页面不能指定下载地址或命令。

升级程序信任 [huangshouji/CodexRelay](https://github.com/huangshouji/CodexRelay) 的正式发布权限，通过 GitHub API 重新核对稳定版本、资产名称、长度和 SHA-256 摘要，并用发行版的 SHA256SUMS 再次核对 ZIP。以上信息均来自同一发布渠道，无法防范仓库发布权限本身被盗用。请仅在信任该发布源时使用一键升级。维护分支或 Fork 时需同时审查和调整上游仓库设置。

Windows 使用独立的用户进程和系统 tar.exe，只从校验通过的 ZIP 中提取程序文件。macOS 使用临时的用户级 launchd 任务。它在独立目录准备程序，沿用本机配置和二维码，在程序切换期间重启 Relay。运行状态写入本机私有目录的 update-result.json。若遇到断电、磁盘故障或无法自动恢复，请从可信的原版本安装包手动重装，保留原授权数据。
