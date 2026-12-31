import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { RelayError, noExpiry } from './state.mjs'
import { json, parseBody } from './http-core.mjs'

const sharedAssets = new Map([
  ['/manage.js', ['../manager/manage.js', 'text/javascript; charset=utf-8']],
  ['/logo.svg', ['../public/icon.svg', 'image/svg+xml']]
])

export function createManagerServer(config, state, {
  verify,
  network,
  updates,
  stop,
  resources,
  csp = "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; worker-src 'none'",
  denyMessage = '请在这台电脑的 Codex 中打开配对管理。',
  assetBase = new URL('..', import.meta.url),
  allPhones = false,
  formatStatus = (info, device) => ({
    name: config.name,
    address: 'https://' + config.host + '/',
    online: info.online,
    phones: config.devices.slice(1).map(d => device(d.id))
  })
} = {}) {
  const verified = new WeakMap()
  const server = createServer({ requestTimeout: 12000, headersTimeout: 8000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', csp)
    try {
      const h = req.headers
      const host = '127.0.0.1:' + req.socket.localPort
      const origin = 'http://' + host
      const deny = () => new RelayError(403, denyMessage)
      if (h.host !== host || req.socket.remoteAddress !== '127.0.0.1' ||
          (h.origin !== undefined && h.origin !== origin) ||
          Object.keys(h).some(name => /^(forwarded$|x-forwarded-|tailscale-)/.test(name))) throw deny()
      if (!verified.has(req.socket)) verified.set(req.socket, verify(req.socket))
      if (!await verified.get(req.socket)) throw deny()
      const route = req.url
      if (req.method === 'GET' && sharedAssets.has(route)) {
        const [rel, mime] = sharedAssets.get(route)
        const data = await readFile(new URL(rel, import.meta.url))
        return res.writeHead(200, { 'Content-Type': mime }).end(data)
      }
      if (req.method === 'GET' && resources?.has(route)) {
        const [file, mime] = resources.get(route)
        const data = await readFile(new URL(file, assetBase))
        return res.writeHead(200, { 'Content-Type': mime }).end(data)
      }
      if (h['x-relay-manager'] !== '1' || (h['sec-fetch-site'] && h['sec-fetch-site'] !== 'same-origin')) throw deny()
      if (req.method === 'GET' && route === '/status') {
        const info = await network()
        const device = id => {
          const peer = info.peers.find(p => p.ID === id)
          const stored = config.devices.find(p => p.id === id)
          return {
            name: peer?.HostName || stored?.name || '已移除设备',
            phone: allPhones ? true : (config.devices[0] ? id !== config.devices[0].id : true),
            online: info.online ? peer?.Online ?? false : null
          }
        }
        state.compact()
        return json(res, 200, {
          update: updates?.status(),
          ...formatStatus(info, device, req),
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
          throw new RelayError(409, '请先处理待确认的配对请求。')
        return json(res, 202, { update: updates.action(route.slice(8), id) })
      }
      if (route === '/shutdown' && stop && id === 'shutdown' && h['x-relay-cli'] === '1') {
        json(res, 200, { ok: true })
        return setImmediate(stop)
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
