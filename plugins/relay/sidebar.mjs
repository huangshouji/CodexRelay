// Stdio MCP App for the Mac user's local Relay. No thread or shell APIs.
import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createSidebar } from '../../lib/sidebar-core.mjs'

const runtime = join(homedir(), 'Library/Application Support/CodexRelay/app')
const version = JSON.parse(readFileSync(new URL('./.codex-plugin/plugin.json', import.meta.url))).version
const logo = 'data:image/png;base64,' + readFileSync(new URL('./assets/relay.png', import.meta.url), 'base64')
const { renderPage, makeHandler, runStdio } = createSidebar({
  runtime, version, logo, qrMode: 'image', bridgeUrl: new URL('./bridge.js', import.meta.url)
})

export { renderPage, makeHandler }

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  runStdio()
}
