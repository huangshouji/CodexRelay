import { once } from 'node:events'
import { rmSync } from 'node:fs'
import { Codex } from './lib/rpc.mjs'
import { State, jsonRead, configPath, socketPath, managerPort } from './lib/state.mjs'
import { managerServer } from './lib/manager.mjs'
import { createUpdater, currentVersion } from './lib/updates.mjs'
import { Threads } from './lib/threads.mjs'
import { webServer, adminServer } from './lib/http.mjs'
import { networkMonitor } from './lib/network.mjs'

process.umask(0o077)
const config = jsonRead(configPath)
const state = new State()
const client = new Codex(config.codex)
const threads = new Threads(client, state)
const updates = createUpdater()
const network = networkMonitor(config, () => web.closeAllConnections())
const web = webServer(network.access, state, threads, {
  ready: () => network.status().online,
  maintenance: () => ['installing','restarting','rollback'].includes(updates.status().phase)
})
const admin = adminServer(config, state, currentVersion, threads)
const manager = managerServer(config, state, {threads, updates, network:network.status})
web.listen(config.port, '127.0.0.1')
await once(web, 'listening')
manager.keepAliveTimeout = 60_000
manager.listen(managerPort, '127.0.0.1')
await once(manager, 'listening')
rmSync(socketPath, { force: true })
admin.listen(socketPath)
await once(admin, 'listening')
const timer = setInterval(network.refresh, 10_000)
network.refresh()
function stop() {
  clearInterval(timer)
  network.stop()
  web.close()
  admin.close()
  manager.close()
  manager.closeAllConnections()
  client.close()
  setTimeout(() => process.exit(), 2500).unref()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
