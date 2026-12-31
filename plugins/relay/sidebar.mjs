// Stdio MCP App for the Mac user's local Relay. No thread or shell APIs.
import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const runtime = join(homedir(), 'Library/Application Support/CodexRelay/app')
// Codex caches just the plugin directory. Resolve its shared code from the
// installed app, while source checkouts and staged apps use their own lib/.
const inTree = import.meta.url.endsWith('/plugins/relay/sidebar.mjs')
const core = inTree ? new URL('../../lib/sidebar-core.mjs', import.meta.url)
  : pathToFileURL(join(runtime, 'lib', 'sidebar-core.mjs'))
const { createSidebar } = await import(core)
const version = JSON.parse(readFileSync(new URL('./.codex-plugin/plugin.json', import.meta.url))).version
const logo = 'data:image/png;base64,' + readFileSync(new URL('./assets/relay.png', import.meta.url), 'base64')
const { renderPage, makeHandler, runStdio } = createSidebar({
  runtime, version, logo, qrMode: 'image', bridgeUrl: new URL('./bridge.js', import.meta.url)
})

export { renderPage, makeHandler }

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  runStdio()
}
