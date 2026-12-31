import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { RelayError, noExpiry } from './state.mjs'
import { json, parseBody } from './http.mjs'

const run = promisify(execFile)
const resources = new Map([
  ['/', ['manager/index.html', 'text/html; charset=utf-8']],
  ['/manage.js', ['manager/manage.js', 'text/javascript; charset=utf-8']],
  ['/manage.css', ['manager/manage.css', 'text/css; charset=utf-8']],
  ['/logo.svg', ['public/icon.svg', 'image/svg+xml']],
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
      ['-nP','-a','-u',String(process.getuid()),'-iTCP:' + client,'-Fn'], { timeout: 2500 })
    return !socket.destroyed && stdout.split('\n').includes(expected)
  } catch { return false }
}

function networkInfo(config) {
  let cached, checked = 0
  async function probe() {
    const options = { timeout: 4000, maxBuffer: 4 * 1024 * 1024 }
    const [net, routes] = await Promise.all([['status','--json'],['serve','status','--json']].map(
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

export function managerServer(config, state, { verify = sameUser, network = networkInfo(config), updates } = {}) {
  const verified = new WeakMap()
  const server = createServer({ requestTimeout: 12000, headersTimeout: 8000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; worker-src 'none'")
    try {
      const h = req.headers
      const host = '127.0.0.1:' + req.socket.localPort
      const origin = 'http://' + host
      const deny = () => new RelayError(403, '请在这台 Mac 的 Codex 中打开配对管理。')
      if (h.host !== host || req.socket.remoteAddress !== '127.0.0.1' ||
          (h.origin !== undefined && h.origin !== origin) ||
          Object.keys(h).some(name => /^(forwarded$|x-forwarded-|tailscale-)/.test(name))) throw deny()
      if (!verified.has(req.socket)) verified.set(req.socket, verify(req.socket))
      if (!await verified.get(req.socket)) throw deny()
      const route = req.url
      if (req.method === 'GET' && resources.has(route)) {
        const [file, mime] = resources.get(route)
        const data = await readFile(new URL('../' + file, import.meta.url))
        return res.writeHead(200, { 'Content-Type': mime }).end(data)
      }
      if (h['x-relay-manager'] !== '1' || (h['sec-fetch-site'] && h['sec-fetch-site'] !== 'same-origin')) throw deny()
      if (req.method === 'GET' && route === '/status') {
        const info = await network()
        const device = id => {
          const peer = info.peers.find(p => p.ID === id)
          const stored = config.devices.find(p => p.id === id)
          return { name: peer?.HostName || stored?.name || '已移除设备',
            phone: id !== config.devices[0].id, online: info.online ? peer?.Online ?? false : null }
        }
        state.compact()
        return json(res, 200, {
          update: updates?.status(),
          name: config.name, address: 'https://' + config.host + '/', online: info.online,
          phones: config.devices.slice(1).map(d => device(d.id)),
          requests: [...state.requests.values()].map(r => ({
            ...device(r.device), id: r.id, number: r.number, client: r.client, expires: r.expires
          })),
          sessions: state.data.sessions.map(s => ({
            ...device(s.device), id: s.id, client: s.client || '浏览器',
            alias: s.alias || '', revision: s.revision ?? 0,
            expires: s.expires === noExpiry ? null : s.expires, created: s.created, seen: s.seen
          }))
        })
      }
      if (req.method !== 'POST' || h.origin !== origin || h['content-type'] !== 'application/json') throw deny()
      const body = await parseBody(req)
      const { id } = body
      if (updates && (route === '/update/check' || route === '/update/install')) {
        if (Object.keys(body).length !== 1 || typeof id !== 'string') throw deny()
        state.compact()
        if (route === '/update/install' && state.requests.size)
          throw new RelayError(409,'请先处理待确认的配对请求。')
        return json(res,202,{update:updates.action(route.slice(8),id)})
      }
      if (route === '/approve' || route === '/reject') {
        state.decide(id, route === '/approve')
      } else if (route === '/edit') {
        state.editSession(body)
      } else if (route === '/remove') {
        const match = state.data.sessions.find(s => s.id === id)
        if (!match) throw new RelayError(409, '此授权已失效。')
        state.logout(match)
      } else if (route === '/revoke-all') {
        state.revoke()
      } else throw new RelayError(404, '找不到此操作。')
      json(res, 200, { ok: true })
    } catch (err) {
      if (err instanceof RelayError) json(res, err.status, { error: err.message })
      else json(res, 500, { error: '配对服务暂时不可用。' })
    }
  })
  server.maxConnections = 24
  return server
}
