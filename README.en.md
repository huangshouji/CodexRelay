# Codex Relay

**Continue a Codex conversation on your iPhone while your Windows PC or Mac runs the task.** Follow progress, send instructions, answer questions, inspect images and return to the same thread on your computer. The phone interface is in Simplified Chinese.

[简体中文](README.md) · [Download](https://github.com/huangshouji/CodexRelay/releases/latest) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

Relay is an independent community project. It includes a desktop plugin, a per-user background service and a mobile web app. Keep the computer awake, online and signed in. The phone can connect over Wi-Fi or cellular data through Tailscale.

> [!IMPORTANT]
> A paired browser can read local interactive conversations for the current Codex account and submit tasks under the original session permissions. Tasks may change files or incur usage costs. Pair only your own devices. Handle command, file and system permission requests on the computer.

## 1. Connect the computer and iPhone

1. Sign in to the Codex desktop app and create a conversation. Install [Node.js](https://nodejs.org/en/download) 22 or later. The installer checks the Codex CLI for plugin, queue and conversation support. Relay has no npm runtime dependencies.
2. Install Tailscale on [Windows](https://tailscale.com/docs/install/windows) or [macOS](https://tailscale.com/docs/install/mac), then on [iOS](https://tailscale.com/docs/install/ios). Allow the VPN configuration. Sign in to the same personal account and select the same Tailscale network, called a tailnet.
3. Check the [device list](https://console.tailscale.com/admin/machines) and run `tailscale status` on the computer. Confirm your iPhone appears. On macOS you can use the [bundled CLI](https://tailscale.com/docs/reference/tailscale-cli?tab=macos) at `/Applications/Tailscale.app/Contents/MacOS/Tailscale`.
4. Open [DNS settings](https://console.tailscale.com/admin/dns). Enable MagicDNS, then select **Enable HTTPS** under **HTTPS Certificates**. Issuing a certificate puts the full machine DNS name in public certificate transparency logs. Review the machine name first. [Tailscale HTTPS guide](https://tailscale.com/docs/how-to/set-up-https-certificates)
5. Run `tailscale serve status` on the computer. Port `7449` should be free for a new installation. Relay configures [Serve](https://tailscale.com/docs/features/tailscale-serve) for you. Network policy must allow the phone to reach TCP port `7449` on this computer. Keep Funnel off for Relay and never expose the local ports `17591` or `17592`.

The iPhone must be untagged. A Mac also requires an untagged personal identity and registers visible iOS devices on the same account. Windows registers one iPhone. On a tagged Windows computer, verify the selected phone and login name yourself. See the [illustrated Tailscale guide in Chinese](docs/tailscale.md).

## 2. Install the desktop plugin

Download the versioned `CodexRelay-v*.zip` and `SHA256SUMS` from the same [GitHub release](https://github.com/huangshouji/CodexRelay/releases/latest). Keep them together. Use the packaged release asset and retain the full directory structure when extracting it.

### Windows

In PowerShell, run `Get-FileHash -LiteralPath .\CodexRelay-vX.Y.Z.zip -Algorithm SHA256` with the actual file name. Compare the result with `SHA256SUMS`. Stop if the two differ. Extract the verified ZIP, open PowerShell in its `windows` directory and run each step as the user signed into Codex. Continue only if each command succeeds.

```powershell
.\prepare.ps1 -Check
.\prepare.ps1
$root = Join-Path $env:LOCALAPPDATA 'CodexRelay'
$app = Join-Path $root 'app'
$codex = (Get-Content -LiteralPath "$root\config.json" -Encoding UTF8 -Raw | ConvertFrom-Json).codex
& $codex plugin marketplace add "$app"
& $codex plugin add relay@relay-local
Set-Location -LiteralPath $app
node tailscale-setup.mjs
```

Choose your iPhone by number, verify the device and login, and enter `ON`. Press Enter when prompted to close. Run `.\start.ps1 -Open` and `node control.mjs status` from the same directory. The manager should show a QR code. The installer enables startup at login unless you choose `-NoAutoStart`. Windows also needs `tar.exe`. [Full Windows guide in Chinese](windows/README.md)

### macOS

Ensure `swiftc --version` succeeds. Install [Apple Command Line Tools](https://developer.apple.com/documentation/xcode/installing-the-command-line-tools/) with `xcode-select --install` if necessary. In the download folder run `shasum -a 256 -c SHA256SUMS`. Confirm the ZIP is reported as `OK` and extract it. In the extracted root directory run the following as the signed-in user, without `sudo`.

```sh
npm run doctor
node install.mjs
npm run status
```

The check should find your iPhone before you install. Installation registers the plugin, creates a user login agent and enables Serve. [Full Mac guide in Chinese](docs/macos.md)

To skip login startup on first install, run `node install.mjs --no-autostart`. Run `node control.mjs start` or `node control.mjs stop` to control the service independently of `node control.mjs autostart on` or `off`. Run `node control.mjs pause` and enter `OFF` to suspend phone access while retaining browser authorizations. Manual updates back up the app, configuration and login item under `~/Library/Application Support/CodexRelay/previous-*` and attempt rollback on failure.

Both platforms accept `RELAY_CODEX` and `RELAY_TAILSCALE` as absolute paths to compatible executable files if automatic discovery fails.

## 3. Pair the browser

1. On the computer open **配对管理** in the sidebar or [the local manager](http://127.0.0.1:17592/). The manager address works only on the computer.
2. On the iPhone connect Tailscale, scan the QR code and open the full `https://…ts.net:7449/` address in Safari. If you only need the [Home Screen web app](#add-to-home-screen), add it first and open the icon before pairing.
3. Tap **请求配对**. Compare the six digits shown on both screens. Select **允许配对** on the computer only for your own matching request. The request expires after three minutes.
4. Open an existing conversation on the phone and send a short test. You should see the same thread on the computer.

### Add to Home Screen

Want a shortcut to your paired Safari page? [On iOS 26 or later](https://webkit.org/blog/17333/), select **Share → Add to Home Screen**, turn **Open as Web App** off and tap **Add**. This creates a browser bookmark. If it opens the same Safari profile, the existing pairing works even with Relay v1.12.1.

For a single pairing on any Relay version, open the QR address in Safari, select **Share → Add to Home Screen**, enable **Open as Web App** if shown, then tap **Add**. Open the new icon and complete step 3 there. [Apple instructions](https://support.apple.com/guide/iphone/iphea86e5236/ios)

Already paired in Safari? [Starting in iOS 17.2](https://webkit.org/blog/14787/webkit-features-in-safari-17-2/), installing a web app copies cookies once. It does not copy browser local storage or update existing icons.

1. Update Relay on the computer to **v1.12.2 or later**. On the same iPhone, connect Tailscale, open the paired Safari page and tap **刷新页面**. Tap the computer name at the top.
2. If you see **10 分钟**, add a new icon from this page with **Open as Web App** enabled if shown, and open it within those ten minutes. Avoid another Safari reload or Relay restart before opening the icon. A successful transfer opens the thread list with one **Safari + 主屏幕** entry in the manager.
3. On Relay v1.12.1 and earlier, or if the icon already exists, the ticket expires or cookies were not copied, pair separately from the icon. On supported versions you can also reload Safari and add a new icon. Tailscale registration stays unchanged.

One linked icon and its browser share expiry and revocation. Removing the pairing from either entry revokes both. Existing independent pairings stay separate. Drafts, pins and unconfirmed sends are local to each entry. Save any drafts before deleting an icon.

## Everyday use

| Action | What to expect |
| --- | --- |
| Find a thread | The latest visible message appears below the title. Search by title, latest preview, opening message or path. Filter by project or pin frequent conversations. Use `$relay:phone` on the computer to hand off a specific thread. |
| Check unread threads | Blue dots and project counts reflect Codex read status when available. Tap **未读** to filter. Viewing the latest message in the foreground for half a second marks that revision as read in Codex. |
| Mark all as read | Tap **全部已读** below the search box to update unread threads across all projects, including collapsed groups. A search or project filter triggers a confirmation because hidden results are included. New messages arriving during the operation stay unread. |
| Send a message | An idle, released thread can resume immediately. **可直达** allows follow-ups during a phone-started task. If the desktop holds the thread, Relay queues eligible submissions automatically. **已排队** means waiting. Tap **撤回** before pickup to withdraw. |
| Reach an active desktop turn | Ask the desktop task to run `$relay:phone 等待手机消息`. When **可直达** appears, send one message or set of answers within two minutes. |
| Answer questions | Choose an option, add notes or type your own answer, then tap **提交回答**. **已回答** confirms submission. A queued reply may still be waiting for pickup. Avoid answering twice. |
| Dictate | Tap the microphone and select **完成** to review or **取消** to restore the prior draft. Send manually. The browser or OS may process speech online. Relay receives only submitted text. [Keyboard dictation](https://support.apple.com/guide/iphone/iph2c0651d2/ios) is an alternative. |
| Inspect results | Tap images to enlarge them. Tap a file name to preview supported text files up to 256 KiB or tap **下载** to download files up to 25 MiB. A path on another computer does not transfer its contents. |
| Preview HTML | Tap a local `.html` or `.htm` file up to 5 MiB to view it full screen. Switch between **源码** (source) and **网页** (page). The preview supports embedded styles, images and scripts. It cannot load adjacent files or network resources. Closing the preview discards temporary input. |
| Read annotations | Each comment appears with its selection. Tap **展开原文** to expand a long quote. Copying includes the selection and comment. |
| Return to desktop | Tap the monitor icon and confirm. The conversation may appear on the computer screen. |

Keep new conversations, permission approvals, task interruption and file review on the computer. Older or unstructured questions may also require desktop access. When delivery is uncertain, refresh the thread and check the queue before retrying the retained message.

## Manage access and updates

- In **配对管理**, select **编辑** to rename a paired browser and adjust its expiry. The default is 30 days. Choose 1, 7, 30, 90, 180 or 365 days, a specific local date and time, or **永不过期** for no expiration. **保持不变** keeps the original expiry. Revoke access with **解除**.
- If a device is lost, revoke its browser sessions, remove it from the tailnet and check queued tasks. Revocation cannot erase offline data or cancel submitted tasks.
- On the computer select **检查更新**, read the release notes, resolve pending pairing requests and select **一键升级**. The updater checks the assets, restarts Relay and retains pairing and Serve settings. It attempts rollback if registration or startup fails. One-click upgrades are available from Windows v1.7.0 and Mac v1.5.0. For earlier versions follow the platform-specific manual update instructions. Avoid uninstalling to upgrade.
- After upgrading, tap **刷新页面** on the phone home page and check the version under the app name. The top-right refresh icon updates the list only.

## Troubleshooting

If the manager is unavailable, check the desktop service first. On Windows run `.\start.ps1 -Open` from `%LOCALAPPDATA%\CodexRelay\app`. On Mac use `状态.command` from the extracted package. For phone timeouts, check both Tailscale clients, the full QR address and `tailscale serve status`. The expected private HTTPS port is `7449` with a proxy to `http://127.0.0.1:17591`. Stop if Safari warns about the certificate. Verify the domain and HTTPS settings before retrying.

For a new phone, first revoke the old authorization. On Windows use `node tailscale-setup.mjs` from the runtime directory to turn the previous registration `OFF`, then run it again to select the new phone and enter `ON`. On Mac connect the new phone to the same account and run `node control.mjs devices`. Select every phone you want to keep, then enter `ON`. Pair the new browser.

For development use `npm run check` and `npm --prefix windows test`. See the [MIT license](LICENSE). Codex Relay is independent of OpenAI and Tailscale.
