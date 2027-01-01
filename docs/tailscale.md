# Tailscale 从安装到连接

[返回首页](../README.md) · [Windows 安装](../windows/README.md) · [Mac 安装](macos.md) · [扫码配对](../README.md#首次配对) · [打不开时怎么查](#按症状排查)

Tailscale 把电脑和 iPhone 放进同一个私有网络，官方称为 **tailnet**。即使手机用蜂窝网络、电脑连家里的 Wi-Fi，只要两端都在线且私网策略允许，Safari 就能访问这台电脑上的 Relay。

第一次配置按 **装客户端 → 核对两端 → 开启 HTTPS → 安装 Relay → 扫码配对** 的顺序进行。日常使用只需保持两端连接。

```mermaid
flowchart TD
    A["iPhone · Safari 或主屏幕"] -->|"Tailscale 私网 · HTTPS 7449"| B["电脑上的 Tailscale Serve"]
    B -->|"仅本机 · 127.0.0.1:17591"| C["Relay 手机服务"]
    C --> D["当前账号的 Codex 会话"]
    E["电脑 · 侧栏或本机浏览器"] -->|"仅本机 · 127.0.0.1:17592"| F["配对管理"]
    F -->|"核对数字并授权"| C
```

**你不需要公网 IP、路由器端口映射、手动签发证书或在 iPhone 上安装根证书。** Relay 使用 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) 提供私网入口。不要对 Relay 开启面向公网的 Funnel，也不要把两个本机端口转发出去。

## 1. 在电脑上安装

只做对应电脑系统的步骤。已经安装 Tailscale 的用户可以直接检查连接。

### Windows

1. 在 [Windows 官方安装页](https://tailscale.com/docs/install/windows) 下载并运行 Tailscale 安装程序。
2. 在任务栏通知区域找到 Tailscale 图标，必要时展开隐藏图标。选 **Log in**，在浏览器里用自己的身份登录，按提示完成设备加入。
3. 回到客户端确认已连接。重新打开 PowerShell，执行下面的检查。

```powershell
tailscale version
tailscale status
```

如果 PowerShell 提示找不到 `tailscale`，先试默认安装路径。若能运行，后续命令也可用这个完整路径。

```powershell
& "$env:ProgramFiles\Tailscale\tailscale.exe" status
```

### macOS

1. 按 [Mac 官方安装说明](https://tailscale.com/docs/install/mac) 安装 Tailscale，推荐官网的 Standalone 版本。已有可用客户端时无需再装另一个版本。
2. 打开应用，按系统提示允许 Tailscale 的网络扩展和 VPN 配置。通过菜单栏图标登录并连接。[系统扩展说明](https://tailscale.com/docs/concepts/macos-sysext)
3. 在终端执行 `tailscale status`。如果找不到命令，Standalone 版可在 **Settings → CLI integration → Show me how** 按提示启用。也可直接用应用附带的[命令行工具](https://tailscale.com/docs/reference/tailscale-cli?tab=macos)。

```sh
/Applications/Tailscale.app/Contents/MacOS/Tailscale status
```

**此步完成时**，`status` 能显示本机信息。刚注册时列表中可能只有电脑，下一步再加入 iPhone。

## 2. 在 iPhone 上安装并核对身份

1. 通过 [Tailscale 的 iOS 安装页](https://tailscale.com/docs/install/ios) 前往 App Store 下载 Tailscale。启动后点 **Get Started**，允许添加 VPN 配置。
2. 点 **Log in**，选择电脑上使用的同一登录账号。如果账号加入了多个私网，请确认当前选择的是同一个 tailnet。
3. 确认 Tailscale 显示已连接。打开电脑上的 [Machines 设备列表](https://console.tailscale.com/admin/machines)，核对电脑和 iPhone 的设备名、归属账号和在线状态。若显示等待批准，请让该私网的管理员完成设备批准。
4. 在电脑上再执行一次 `tailscale status`。应能看到自己的 iPhone。若手机没出现，先核对账号、当前私网和访问策略，再进行下一步。

### 「无标签设备」是什么意思

Tailscale 的 `tag:…` 是设备身份，和手机昵称、项目标签、Relay 里的备注名无关。来自带标签设备的访问缺少 Relay 需要的[用户身份信息](https://tailscale.com/docs/features/tailscale-serve#identity-headers)。

| 设备 | Relay 的登记规则 |
| --- | --- |
| iPhone | 使用个人账号登录，手机本身不能带有 Tailscale 身份标签。 |
| Mac | 电脑也要用无标签的个人身份。安装时登记同账号可见的无标签 iOS 设备。 |
| Windows | 默认登记同账号的一部无标签 iPhone。若电脑使用标签身份，安装脚本会要求手动核对手机名及登录名。只选择本人控制的设备。 |

企业或团队私网可能限制设备互相访问。请让管理员核对该手机到指定电脑 **TCP 7449** 的权限。遇到设备标签不符合要求时，请先核对设备归属，避免直接删除现有标签或放宽整个私网的访问规则。

## 3. 在 Tailscale 管理后台开启 HTTPS

这一步操作的是整个私网的设置，通常只需要做一次。若没有相应管理权限，请联系私网管理员。

1. 打开 [DNS 设置](https://console.tailscale.com/admin/dns)，确认 **MagicDNS** 已开启。若未开启，选择 **Enable MagicDNS**。它让手机能按设备域名找到电脑。[MagicDNS 说明](https://tailscale.com/docs/features/magicdns)
2. 查看电脑的设备名和私网 DNS 名。申请 HTTPS 证书时，完整设备域名会进入公开的证书透明度日志。若名称中含有隐私信息，请先处理名称再申请证书。[HTTPS 证书说明](https://tailscale.com/docs/how-to/set-up-https-certificates)
3. 在同一页找到 **HTTPS Certificates**，选择 **Enable HTTPS** 并阅读确认提示。已经启用时不用重复操作。
4. 回到电脑，保持 Tailscale 连接。Relay 安装脚本会检查证书资格并配置 Serve，无需单独运行 `tailscale cert` 或自己指定转发目标。

### 安装前自检

在电脑上执行以下只读命令。它们也能用于日后排查问题。

```text
tailscale status
tailscale serve status
```

| 检查项 | 首次安装前 | 安装并启用 Relay 后 |
| --- | --- | --- |
| `tailscale status` | 能看到电脑和自己的 iPhone | 两端均已连接，手机身份与登记时相同 |
| `tailscale serve status` | 可以没有任何转发。`7449` 应空闲。 | 包含本机私网域名的 `:7449` 入口，目标为 `http://127.0.0.1:17591` |
| 电脑配对管理页 | 还未安装时无法打开，属于正常情况 | 可打开，二维码可用 |

> 已有其他服务使用 `7449` 时，请先查明用途。不要执行 `tailscale serve reset`，它会影响现有转发。查看[官方 Serve 命令说明](https://tailscale.com/docs/reference/tailscale-cli/serve)。

## 4. 安装 Relay 并扫码

- **Windows**　按 [Windows 安装指南](../windows/README.md) 运行准备脚本并注册插件，然后在运行目录执行 `node tailscale-setup.mjs`。选中自己的 iPhone，核对登录名，输入大写 `ON` 启用入口。只完成准备脚本还不能用手机访问。
- **Mac**　按 [Mac 安装指南](macos.md) 先检查发现的 iOS 设备数量，再运行安装。脚本会配置专用的 Serve 入口。

安装完成后，在电脑打开[配对管理](http://127.0.0.1:17592/)，然后[用 iPhone 扫码并核对 6 位数字](../README.md#首次配对)。通过 Tailscale 能访问配对页，只有获得 Relay 授权的浏览器才能进入会话。

## 5. 日常使用和换机

- 出门前让电脑保持已登录、唤醒、联网。手机确认 Tailscale 已连接，再打开收藏的网址或主屏幕图标。可先关闭手机 Wi-Fi，使用蜂窝网络验证能否打开会话列表。
- 若手机提示需要再次登录 Tailscale，先在客户端完成认证。更改 Relay 授权期限不会延长 Tailscale 登录有效期。
- 换手机或删除设备后重新加入时，请先撤销旧设备授权，再按 [Windows 重新登记](../windows/README.md#更换或重新登记-iphone) 或 [Mac 重新登记](macos.md#手动更新与换机) 操作。Mac 设备身份、登录账号或域名变化时，入口会停用，请先核对和恢复原身份。

## 按症状排查

按「电脑本机 → Tailscale → HTTPS 网址 → 浏览器授权」的顺序检查。先定位哪一步失败，可避免反复卸载或重新配对。

| 现象 | 建议操作 |
| --- | --- |
| 电脑上打不开 `127.0.0.1:17592` | 先按平台指南检查 Relay 本机服务。确认浏览器运行在安装 Relay 的电脑、同一系统用户下，且没有通过代理访问。 |
| 手机列表里没有电脑，或电脑找不到 iPhone | 两端打开 Tailscale，核对账号、当前私网、设备批准状态和设备标签。确认手机在线，重新运行 `tailscale status`。 |
| 提示「请先连接 Tailscale 并启用私网 HTTPS」 | 核对 DNS 页的 MagicDNS 和 HTTPS Certificates，确认开启的是当前私网，再重试平台安装步骤。 |
| 配对页显示入口暂停或专用转发未就绪 | 对照上表检查 `tailscale serve status`。Mac 暂停后可用 `登记手机.command` 恢复。Windows 确认是否已输入 `ON`，已有登记时再次运行脚本会询问是否停用，直接回车可保持原状。 |
| Safari 一直转圈、超时 | 从电脑管理页重新扫码。网址应包含完整的 `.ts.net` 域名和 `:7449`。检查电脑是否休眠、手机 VPN 是否仍由 Tailscale 连接，以及代理或私网规则是否拦截该域名和端口。 |
| Safari 出现证书警告 | 暂停访问，核对完整域名和电脑上的 Serve 状态。不要忽略警告或安装不明根证书。首次启用可稍候再试。 |
| 网页能打开但设备不匹配 | 核对登记时的设备和登录身份。新手机、重装后重新加入的设备可能需要重新登记。 |
| 扫码成功但一直等配对 | 保持电脑管理页打开，核对本次请求的数字。请求过期后重新申请。 |
| Safari 能用，主屏幕却要求重新配对 | 先看[添加到主屏幕](../README.md#添加到主屏幕)。旧图标不会同步 Safari 后来的配对信息。可在图标内单独配对，或在支持此功能的版本中从已配对的 Safari 刷新页面，按提示添加并打开新图标。无需更改 Serve 或重新登记设备。 |

仍有问题时，请记录 **Relay 版本、电脑系统、在哪一步失败、报错原文**。提交公开反馈前，请遮住私网地址、设备名、登录名、二维码和会话内容。无需提供 `tailscale status --json`、令牌或 Relay 配置文件。
