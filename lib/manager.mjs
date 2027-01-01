import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createManagerServer } from './manager-core.mjs'
import { networkInfo } from './network.mjs'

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

export function managerServer(config, state, { verify = sameUser, network = () => networkInfo(config), updates, threads } = {}) {
  return createManagerServer(config, state, {
    verify,
    threads,
    network,
    updates,
    resources,
    denyMessage: '请在这台 Mac 的 Codex 中打开配对管理。',
    assetBase: new URL('../', import.meta.url),
    formatStatus: (info, device, req) => ({
      pid: req.headers['x-relay-cli'] === '1' && !req.headers['sec-fetch-site'] ? process.pid : undefined,
      name: config.name,
      address: 'https://' + config.host + '/',
      online: info.online,
      available: info.available,
      note: info.note,
      phones: config.devices.slice(1).map(d => device(d.id))
    })
  })
}
