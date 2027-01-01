# Codex Relay

For Windows, see the [Windows installation and update guide (Chinese)](windows/README.md). The instructions below cover macOS.

[简体中文](README.md) · [Releases](https://github.com/huangshouji/CodexRelay/releases/latest) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

Continue a Codex conversation from your iPhone while the original workspace and execution stay on your Mac. Browse threads, read recent turns, send text, cancel a pending Relay message, or reopen the thread on the Mac. The interface is in Simplified Chinese.

This independent community project includes a desktop plugin, a per-user macOS service and a Safari client. Each user runs their own instance. Pair only devices you control. **A paired browser can read local conversations and submit work under the permissions of those conversations.**

## Quick start

1. Sign in to the ChatGPT or Codex desktop app on macOS. Install Node.js 22+, Swift via Xcode or Command Line Tools, and the Tailscale CLI. Use the same Tailscale account on both untagged devices. Enable [MagicDNS and HTTPS](https://tailscale.com/docs/how-to/set-up-https-certificates) and allow [Serve](https://tailscale.com/docs/features/tailscale-serve). Certificate issuance makes the machine's full DNS name visible in public certificate transparency logs.
2. Download the versioned ZIP and SHA256SUMS from the release page. Verify with `shasum -a 256 -c SHA256SUMS`, extract the ZIP, review the code and run these commands from the extracted directory as your normal login user.

```sh
npm run doctor
node install.mjs
npm run status
```

3. Select **配对管理** in the desktop sidebar if available, or visit [the local manager](http://127.0.0.1:17592/) on the Mac. Open Tailscale on your iPhone, scan the QR code and tap **请求配对**. Verify that both six-digit numbers match before selecting **允许配对** on the Mac. For a Home Screen install, add the page to your Home Screen before pairing and start the request from that icon.
4. Keep your Mac awake, online and signed in. Use the phone to continue an existing thread. Command and file permissions and file review remain on the Mac.

Refresh any phone tabs left open during an upgrade. Tap the microphone next to a message or question to dictate in Mandarin. Tap **完成** to edit the transcript or **取消** to restore the original text. Your browser or operating system may process speech online. Relay receives only the text you submit. Use [iPhone keyboard dictation](https://support.apple.com/guide/iphone/iph2c0651d2/ios) if browser recognition is unavailable.

Send text in an idle conversation to resume the same thread when its writer is free. While a phone-started turn runs, **可直达** means follow-ups can steer that turn. A desktop app can keep the thread open even when idle. Relay never takes over another writer. For an active desktop turn, a one-shot `$relay:phone` wait can still accept one message within two minutes. When the desktop holds the thread or earlier messages are waiting, Relay automatically queues submitted messages and asynchronous answers without asking again. You can withdraw them before the desktop picks them up. If delivery is uncertain, the phone keeps the original text for review. The mobile home page shows the installed version below the app name.

For recent structured questions, choose an option, add a note or enter your own answer. Tap **提交回答** after filling in the group. After successful submission, **已回答** closes the question across synchronized Relay pages. A running desktop turn may still show the original prompt. There is no need to answer twice. Relay checks the latest 100 events across the newest 20 turns, extending to 300 events for long turns. Use the computer for older questions.

Tap **刷新页面** next to the conversation heading to reload the entire phone interface. The top-right icon refreshes only the list.

Installation starts a login agent, registers a local plugin, and adds a tailnet-only HTTPS listener on port 7449. Never share the management port (17592) or expose the service via Funnel. The CLI uses experimental queue methods. The preflight checks for these methods. Use `RELAY_CODEX` and `RELAY_TAILSCALE` to select specific executable paths if needed.

On Windows and macOS, select **编辑** next to a paired browser to set a local name and change its expiry. Clear the name to restore the default. Editing the name alone leaves the original expiration unchanged. New pairings last 30 days by default. You can choose 1, 7, 30, 90, 180 or 365 days from saving, set a future time on the computer, or select **永不过期** for no expiration. You can change or revoke access later. Expired or revoked browsers must pair again.

Starting with v1.5.0, the Mac pairing manager shows the running version next to the host name. Select **检查更新** to query the [latest stable release](https://github.com/huangshouji/CodexRelay/releases/latest). Starting with v1.7.0, the manager shows release notes when a new version is available. Select **一键升级** to install a newer release. The updater verifies both GitHub asset digests and SHA256SUMS, stages the application separately, and attempts to restore the previous build on registration or startup failure. It preserves existing pairings, device registration, the login agent and Serve routes. Starting with v1.8.1, the sidebar and local manager load the new interface automatically after an upgrade, waiting for open edit or confirmation dialogs to close. Select **刷新** in the upper right to reload the interface and pairing status manually. If you started the upgrade from an older version, reopen the old panel once. Updates run only on request from the Mac.

For the first upgrade from v1.4.0 or earlier, read the changelog and rerun the installer from the new release. It restarts the service and preserves valid pairings for the same account, host and device. Uninstalling with `node install.mjs remove` invalidates authorizations. Clear site data separately on the phone.

Run `npm run check` for local development. No npm runtime packages are required. See [MIT](LICENSE) for licensing. This project is independent of OpenAI and Tailscale.
