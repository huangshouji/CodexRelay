# 版本记录

## [1.12.1](https://github.com/huangshouji/CodexRelay/releases/tag/v1.12.1) · 2027-01-01

手机发送消息或提交题卡时，只需点一次。能直达就立即发送，电脑占用会话或前面有消息在等待时，Relay 会自动排队。

- 移除「保留草稿 / 排队发送」确认弹窗。排队后不再额外提示，电脑接收前仍可撤回。
- 题卡入队前会再次检查问题是否仍待回答。只能在当前任务内处理的即时提问仍通过原任务直接回答。
- 断线、会话变化或投递结果不确定时保留原文，不自动补发，避免重复提交。

Windows 和 macOS 均可从配对管理一键升级。升级后请在手机首页点「刷新页面」，确认版本号为 v1.12.1。现有会话、配对和 Tailscale 配置保留。

## [1.12.0](https://github.com/huangshouji/CodexRelay/releases/tag/v1.12.0) · 2027-01-01

手机可以直接继续电脑已释放的空闲会话。在手机发起的任务里，可以随时追加消息，无需先在电脑上开启两分钟等待。

- 手机发出的新任务使用原会话。任务运行中显示「可直达」，追加消息会送入当前轮次。任务结束后保留追加消息。
- 手机可直接回答任务发来的选择题和文字提问。命令、文件和系统权限审批仍由电脑端处理，Relay 不会自动批准。
- 如果桌面仍占用会话，即使界面显示空闲，手机也不能接管。可以保留草稿或手动排队。选择排队后，Relay 会更早检查是否需要唤起桌面。
- 图片消息保留预览和正文，隐藏自动生成的英文附件说明、临时路径和截图长文件名。手机首页在 CodexRelay 名称下显示版本号。

Windows 和 macOS 均可从配对管理一键升级。升级后请在手机首页点「刷新页面」。配对和 Tailscale 配置保留。

## [1.11.0](https://github.com/huangshouji/CodexRelay/releases/tag/v1.11.0) · 2027-01-01

手机普通消息和题卡回答默认尝试直达，不再自动排队。

- 在电脑当前 Codex 会话输入「$relay:phone 等待手机消息」。手机标题下出现「可直达」后，发一条消息或提交一组回答。接收窗口最长两分钟，收到一次后关闭。
- 接收端确认后显示「已直达当前任务」。消息以本轮工具结果送达，无需等任务结束。直达后无法撤回，桌面原生题卡可能仍在，无需再次回答。
- 暂时无法直达时，点「保留草稿」稍后再试。只有点「排队发送」才会加入原会话队列。网络中断时不会自动重发。
- 题卡选项和补充文字可在手机刷新后恢复。已在旧版排队的内容保持原状。

在 Windows 或 macOS 的「配对管理」中点「检查更新」和「一键升级」。升级后点手机首页「刷新页面」。原有配对和 Tailscale 配置保留。

## [1.10.1](https://github.com/huangshouji/CodexRelay/releases/tag/v1.10.1) · 2026-12-31

- 点「会话」右侧的「刷新页面」重新加载整个手机界面。右上角原有图标仍只更新列表。连接暂时不可用时会保留当前页面。
- 手机提交成功后题卡显示「已回答」和答案。其他 Relay 页面同步后会收起同一道题的选项。电脑先答时，手机也会同步收起题卡。
- 手机回答仍通过 Codex 原生队列送达。当前任务运行时，Relay 无法直接关闭桌面原生提问。投递前可撤回回答，若桌面已有另一条回答会单独提示。
- 优化空闲会话的唤起时机，减少投递过程中题卡短暂恢复可填写的情况。

在 Windows 或 macOS 的「配对管理」中点「检查更新」和「一键升级」。首次升级后请在 Safari 刷新一次，或重新打开主屏幕上的 Relay。原有配对和 Tailscale 配置保留。

## [1.10.0](https://github.com/huangshouji/CodexRelay/releases/tag/v1.10.0) · 2026-12-31

- 手机聊天框和题卡支持中文语音输入。可预览、取消或修改转写文字，确认后手动发送。浏览器或系统可能在线处理语音，Relay 不接收录音。
- 最近的 Codex 异步提问支持点选、补充说明和自填，可一次提交多题。区分「待回答」「已排队」和「已回答」。命令与文件权限审批仍在电脑端处理。
- 修复手机消息、队列和会话预览显示回答标签、内部编号和 JSON 的问题。历史会话无需重写。
- Windows 和 macOS 保留已有配对、设备名称、有效期和 Tailscale 设置。升级后刷新手机页面即可。升级失败时仍会尝试回退。

## [1.9.4](https://github.com/huangshouji/CodexRelay/releases/tag/v1.9.4) · 2026-12-31

- 修复 Windows 和 macOS 上 Codex 侧栏的「配对管理」打不开的问题。插件从 Codex 缓存启动时会到本机安装目录加载共享模块。
- 增加两端的缓存启动测试，覆盖插件初始化、入口注册、管理页读取和内嵌脚本检查。
- 如果旧版侧栏无法打开，可在安装 Relay 的电脑上访问 [本机配对管理页](http://127.0.0.1:17592/)，点击「检查更新」和「一键升级」。原有配对、设备名称、授权期限和 Tailscale 配置保留，升级失败时仍会尝试回退。

## [1.9.3](https://github.com/huangshouji/CodexRelay/releases/tag/v1.9.3) · 2026-12-31

- Windows 支持与 macOS 一致的登录自动启动：`prepare.ps1`（首次安装与 `-Update`）默认在当前用户「启动」文件夹创建 `Codex Relay.lnk`（无需管理员权限，传 `-NoAutoStart` 可跳过），并在一键升级时自动刷新已有启动项。
- Windows `control.mjs` 新增 `autostart on|off|status` 与 `start` 子命令，并在 `status` 中显示登录自启动状态；`start.ps1` 启动后台服务时将工作目录置于 `app` 外部并对路径加引号，避免升级切换目录时被占用。
- Windows v1.7.0+ 和 macOS v1.5.0+ 均可直接一键升级，保留现有配对和 Tailscale 配置，失败时自动回退。

## [1.9.2](https://github.com/huangshouji/CodexRelay/releases/tag/v1.9.2) · 2026-12-31

- 手机前端全面打磨：新增纯 DOM（零 `innerHTML`）完整 Markdown 渲染（标题、列表、引用、横向滚动表格、代码块复制反馈、安全 `http/https` 链接）、页内确认弹窗、骨架屏加载、搜索清空与筛选重置、实时连接状态与手动重连、「新消息」浮标及 iOS 软键盘安全区适配；标题与 PWA 清单统一为 `CodexRelay`。
- 会话列表与桌面 Codex 对齐：通过只读 `project/list` 与原生 `thread.section` 分组，采用卡片分区展示「置顶」、桌面真实项目（按桌面顺序）与「未归属项目」，支持组头折叠记忆与快捷置顶。
- 会话详情支持安全图片与本地文件查看：新增按会话隔离的 capability 媒体接口（`GET /api/threads/:id/media/:mediaId`），覆盖用户本地图片/延迟图、`imageView`/`imageGeneration` 与 Markdown 本地文件链接，支持内联大图预览（灯箱）、纯文本预览弹窗与鉴权下载，同时屏蔽 `.env`、密钥、证书与配对配置等敏感文件。
- Windows v1.7.0+ 和 macOS v1.5.0+ 均可直接一键升级，保留现有配对和 Tailscale 配置，失败时自动回退。

## [1.9.1](https://github.com/huangshouji/CodexRelay/releases/tag/v1.9.1) · 2026-12-31

- 修复 Windows v1.7.0–v1.8.1 一键升级到 v1.9.0 失败的问题：打包时自动在发行包 `windows/` 目录内补齐共享模块与前端资源，旧版升级器无需手动运行 `prepare.ps1 -Update` 即可直接一键升级。源码仓库仍保持单一真源去重结构。
- 包含 v1.9.0 的全部更新（手机端 SSE 实时推送与轮询自动回退、双平台共享核心模块、Windows 管理端测试与 `%LOCALAPPDATA%` 解耦）。
- Windows v1.7.0+ 和 macOS v1.5.0+ 均可直接一键升级，保留现有配对和 Tailscale 配置，失败时自动回退。

## [1.9.0](https://github.com/huangshouji/CodexRelay/releases/tag/v1.9.0) · 2026-12-31

- 手机网页新增 SSE 实时推送（`/api/events`），会话列表与详情变更自动下发；发送或撤回后立即更新，撤销授权时立即断开连接，连接中断时自动回退为 3 秒/10 秒轮询。
- 统一 macOS 与 Windows 的共享核心模块（`lib/*-core.mjs`、`rpc.mjs`、`state.mjs`、`threads.mjs`）和前端资源（`public/`、`manager/manage.js`、`plugins/relay/bridge.js`），减少双平台漂移并精简冗余代码。
- Windows 管理端测试与本机 `%LOCALAPPDATA%` 解耦（由 `windows/server.mjs` 显式传入更新器），避免隔离测试受宿主状态影响。
- macOS v1.5.0 及以上版本可直接一键升级，保留配对和配置并在失败时自动回退。Windows v1.8.1 及更早版本因共享文件布局调整需按 `windows/README.md` 手动执行一次 `.\prepare.ps1 -Update`（保留已有配对和 Tailscale 配置，无需重新配对），之后可继续一键升级。

## [1.8.1](https://github.com/huangshouji/CodexRelay/releases/tag/v1.8.1) · 2026-12-31

- Windows 和 macOS 的 Codex 侧栏与本机配对管理页会在升级完成后自动加载新版界面。编辑设备或确认解除配对时，页面会等操作结束再切换。
- 右上角的「刷新」按钮可手动重新加载界面和配对状态。新版文件尚未就绪时保留当前页面并自动重试。
- 从 v1.8.0 或更早版本升级时，已经打开的旧页面需要重新打开一次。已有配对、名称和授权期限保持不变。升级失败时仍会尝试回退。

## [1.8.0](https://github.com/huangshouji/CodexRelay/releases/tag/v1.8.0) · 2026-12-31

- Windows 和 macOS 的本机管理页及 Codex 侧栏新增「编辑」。可为每条配对设置显示名称，留空恢复原名。
- 支持保持原有效期、选择常用天数、指定到期时间或确认「永不过期」。永久授权仍可改回限时或随时解除。
- 新配对默认有效 30 天。现有授权无需重新配对，升级和单独改名均不会改变原到期时间。过期或解除的配对无法通过编辑重新启用。
- 可从 v1.7.0 一键升级。若升级失败，程序会尝试回退。旧版无法编辑名称和期限。

## [1.7.0](https://github.com/huangshouji/CodexRelay/releases/tag/v1.7.0) · 2026-12-31

- Windows 移除局域网直连、相关证书和网络选择界面，仅保留 Tailscale Serve。现有 Tailscale 配对继续有效，其他设备需先登记私网身份并重新配对。
- Windows 和 macOS 管理页、Codex 侧栏在检查到更新时展示新版发布说明。没有说明时显示提示。
- Windows 新增一键升级，校验 ZIP 和 SHA256SUMS，保留配置并重启服务。新版启动或注册失败时尝试恢复旧版。
- Windows 旧版用户需按 [手动升级指南](windows/README.md#软件更新) 安装一次 v1.7.0。Mac v1.5.0 及以上版本可直接在线升级。

## [1.6.0](https://github.com/huangshouji/CodexRelay/releases/tag/v1.6.0) · 2026-12-31

- 新增 [Windows 预览版](windows/README.md)，包含 PowerShell 安装准备和启动脚本、Codex 侧栏插件、配对管理和 iPhone 网页。
- Windows 默认使用局域网 HTTPS。可信网络可显式允许跨子网的 `192.168.0.0/16` 来源，也可切换至 Tailscale Serve 并登记一台 iPhone。两种入口均需在电脑上核对六位数字后允许配对。
- 两个平台使用同一份 ZIP 和 SHA256SUMS。Windows 首次使用需配对，切换入口需要分别配对。已有的 Windows 本地适配版不会被安装脚本覆盖，建议保留原安装和数据。
- macOS 沿用原安装和升级流程。从 v1.5.0 升级无需重新配对，在线升级失败时会尝试回退，也可使用 v1.5.0 安装包手动恢复。Windows 预览版暂不提供在线升级和自动回退。

## [1.5.0](https://github.com/huangshouji/CodexRelay/releases/tag/v1.5.0) · 2026-12-31

- 在本机配对管理页和 Codex 侧栏应用显示当前版本，可手动检查 GitHub 正式版，有新版时一键升级。
- 增加下载校验、升级进度、自动重连与失败回退。在线升级保留已有授权、设备配置、登录项及 Tailscale 转发。
- 安装前检查 macOS 用户目录下的套接字路径长度。
- 从 1.4.0 升级需要最后一次手动安装，之后可在页面更新。本次未变更配对存储格式。

## [1.4.0](https://github.com/huangshouji/CodexRelay/releases/tag/v1.4.0) · 2026-12-31

首个公开发行版，采用 MIT 许可证。

- iPhone 可经 Tailscale 查看和继续 Mac 上的已有 Codex 会话，支持原队列发送、撤回等待处理的消息、搜索、历史翻页和回到 Mac。
- 提供 Mac 配对管理页和独立侧栏入口。支持扫码核对、单台解除配对、全部撤销及备用码。侧栏显示取决于客户端支持。
- 支持自动检测 Node.js、Codex 和 Tailscale 的位置。新增协议与端口预检，在替换旧版前先构建二维码窗口。
- 提供开发检查、隔离的 macOS 安装测试、公开贡献流程与私密漏洞报告渠道。

从本地 1.3.0 升级时重新运行安装脚本。相同账号、主机域名和设备标识的有效配对继续可用。待确认的请求和备用码会失效。此版未改变 1.3.0 的授权存储格式。依赖实验性的 Codex 队列接口，建议先运行 `npm run doctor`。
