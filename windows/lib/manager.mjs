import { verify as sameUser } from './verify.mjs'
import { createManagerServer } from './manager-core.mjs'

const resources = new Map([
  ['/', ['manager/index.html', 'text/html; charset=utf-8']],
  ['/manage.css', ['manager/manage.css', 'text/css; charset=utf-8']],
  ['/qrcode.js', ['manager/qrcode.js', 'text/javascript; charset=utf-8']]
])

export function managerServer(config, state, { verify = sameUser, network, stop, updates, threads } = {}) {
  return createManagerServer(config, state, {
    verify,
    threads,
    network,
    updates,
    stop,
    resources,
    csp: "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; worker-src 'none'",
    denyMessage: '请在这台电脑的 Codex 中打开配对管理。',
    assetBase: new URL('../', import.meta.url),
    allPhones: true,
    formatStatus: (info, device, req) => ({
      pid: req.headers['x-relay-cli'] === '1' ? process.pid : undefined,
      name: config.name,
      online: info.online,
      tail: info.tail,
      note: info.note,
      phones: config.devices.map(d => device(d.id))
    })
  })
}
