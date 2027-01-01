import { once } from 'node:events'
import { rmSync } from 'node:fs'
import { Codex } from './lib/rpc.mjs'
import { State, jsonRead, configPath, socketPath, managerPort } from './lib/state.mjs'
import { managerServer } from './lib/manager.mjs'
import { createUpdater, currentVersion } from './lib/updates.mjs'
import { Threads } from './lib/threads.mjs'
import { webServer, adminServer } from './lib/http.mjs'

process.umask(0o077)
const config = jsonRead(configPath)
const state = new State()
const client = new Codex(config.codex)
const threads = new Threads(client, state)
const web = webServer(config, state, threads)
const admin = adminServer(config, state, currentVersion)
const manager = managerServer(config, state, {threads,updates:createUpdater()})
web.listen(config.port, '127.0.0.1')
await once(web, 'listening')
rmSync(socketPath, { force: true })
admin.listen(socketPath)
await once(admin, 'listening')
manager.on('error', err => console.error('Relay manager:', err.code))
manager.listen(managerPort, '127.0.0.1')
function stop() {
  web.close()
  admin.close()
  manager.close()
  client.close()
  setTimeout(() => process.exit(), 2500).unref()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
