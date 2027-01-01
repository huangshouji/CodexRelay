import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createManagerServer } from './manager-core.mjs'

const run = promisify(execFile)
const resources = new Map([
  ['/', ['manager/index.html', 'text/html; charset=utf-8']],
  ['/manage.css', ['manager/manage.css', 'text/css; charset=utf-8']],
  ['/address.png', ['manager/address.png', 'image/png']]
])

// Check the client end of this exact TCP connection, not the server end.
// This excludes other login sessions on a shared Mac. Cache only per socket.
async function sameUser(socket) {
  const client = socket.remotePort
  const local = socket.localPort
  const expected = 'n127.0.0.1:' + client + '->127.0.0.1:' + local
  try {
    const { stdout } = await run('/usr/sbin/lsof',
      ['-nP', '-a', '-u', String(process.getuid()), '-iTCP:' + client, '-Fn'], { timeout: 2500 })
    return !socket.destroyed && stdout.split('\n').includes(expected)
  } catch { return false }
}

function networkInfo(config) {
  let cached, checked = 0
  async function probe() {
    const options = { timeout: 4000, maxBuffer: 4 * 1024 * 1024 }
    const [net, routes] = await Promise.all([['status', '--json'], ['serve', 'status', '--json']].map(
      async args => JSON.parse((await run(config.tailscale, args, options)).stdout)))
    const online = net.BackendState === 'Running' && routes.Web?.[config.host]?.Handlers?.['/']?.Proxy === 'http://127.0.0.1:' + config.port
    const peers = [net.Self, ...Object.values(net.Peer || {})]
    return { online, peers }
  }
  return async () => {
    if (!cached || Date.now() - checked > 15000) {
      checked = Date.now()
      cached = probe().catch(() => ({ online: null, peers: [] }))
    }
    return cached
  }
}

export function managerServer(config, state, { verify = sameUser, network = networkInfo(config), updates, threads } = {}) {
  return createManagerServer(config, state, {
    verify,
    threads,
    network,
    updates,
    resources,
    denyMessage: '请在这台 Mac 的 Codex 中打开配对管理。',
    assetBase: new URL('../', import.meta.url),
    formatStatus: (info, device) => ({
      name: config.name,
      address: 'https://' + config.host + '/',
      online: info.online,
      phones: config.devices.slice(1).map(d => device(d.id))
    })
  })
}
