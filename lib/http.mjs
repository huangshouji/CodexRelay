import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { RelayError, uuid } from './state.mjs'

const assets = new Map(Object.entries({
  '/': 'text/html; charset=utf-8',
  '/index.html': 'text/html; charset=utf-8',
  '/app.js': 'text/javascript; charset=utf-8',
  '/style.css': 'text/css; charset=utf-8',
  '/manifest.webmanifest': 'application/manifest+json',
  '/apple-touch-icon.png': 'image/png',
  '/icon-512.png': 'image/png',
  '/icon.svg': 'image/svg+xml'
}))
const csp = "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'none'"
const forbidden = () => new RelayError(403, '请使用这台 Mac 的 Tailscale 账号和已登记的设备。')
export function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data))
}
export async function parseBody(req) {
  const parts = []
  let size = 0
  for await (const part of req) {
    size += part.length
    if (size > 100_000) throw new RelayError(413, '消息太长。')
    parts.push(part)
  }
  let obj
  try { obj = JSON.parse(Buffer.concat(parts).toString('utf8')) } catch {}
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new RelayError(400, '请求格式错误。')
  return obj
}

export function webServer(config, state, threads) {
  const origin = 'https://' + config.host
  const limits = new Map()
  const server = createServer({ requestTimeout: 15000, headersTimeout: 8000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', csp)
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
    try {
      const h = req.headers
      const ip = h['x-forwarded-for']?.split(',').at(-1)?.trim()
      const device = config.devices.find(d => d.ips.includes(ip))?.id
      if (req.socket.remoteAddress !== '127.0.0.1' || h.host !== config.host ||
          h['x-forwarded-proto'] !== 'https' || h['tailscale-user-login'] !== config.login ||
          !device || (h.origin !== undefined && h.origin !== origin)) throw forbidden()
      if (!req.url.startsWith('/') || req.url.startsWith('//')) throw forbidden()
      const url = new URL(req.url, origin)
      if (url.origin !== origin) throw forbidden()
      const path = url.pathname
      const get = req.method === 'GET' || req.method === 'HEAD'
      if (get && assets.has(path)) {
        const file = new URL('../public' + (path === '/' ? '/index.html' : path), import.meta.url)
        const body = await readFile(file)
        return res.writeHead(200, { 'Content-Type': assets.get(path) }).end(body)
      }
      const notFound = () => new RelayError(404, '找不到该页面。')
      if (!path.startsWith('/api/')) throw notFound()
      if (!get && req.method !== 'POST') throw new RelayError(405, '请求方式错误。')
      if (!get && (h.origin !== origin || h['x-relay'] !== '1' ||
          h['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')) throw forbidden()
      const now = Date.now()
      let limit = limits.get(device)
      if (!limit || limit.reset <= now) {
        limit = { reset: now + 60_000, total: 0, sends: 0 }
        limits.set(device, limit)
      }
      if (++limit.total > 240) throw new RelayError(429, '请求太频繁，请稍后再试。')
      const respond = out => json(res, 200, out)
      const body = get ? null : await parseBody(req)
      const session = state.authenticate(h.authorization, device)
      if (get && path === '/api/session') return respond({ authenticated: !!session, host: config.name })
      if (!get && path.startsWith('/api/pair')) {
        const client = body.standalone === true ? '主屏幕' : /Safari\//.test(h['user-agent'] || '') && !/(Chrome|CriOS|Edg|FxiOS)\//.test(h['user-agent'] || '') ? 'Safari' : '浏览器'
        if (path === '/api/pair') return respond({ ok: true, token: state.pair(body.code, device, client) })
        if (path === '/api/pair/request') return respond(state.requestPair(device, client))
        if (path === '/api/pair/check') return respond(state.pairStatus(device, body.key))
        if (path === '/api/pair/cancel') return respond(state.pairStatus(device, body.key, true))
      }
      if (!session) throw new RelayError(401, '请在 Mac 上重新配对。')
      if (!get && path === '/api/logout') {
        state.logout(session)
        return respond({ ok: true })
      }
      if (get && path === '/api/threads') return respond(await threads.list())
      const m = path.match(/^\/api\/threads\/([0-9a-f-]+)(?:\/(send|cancel|open))?$/)
      if (!m || !uuid.test(m[1])) throw notFound()
      const [, id, action] = m
      if (get && !action) {
        const cursor = url.searchParams.get('cursor')
        if (cursor?.length > 4096) throw new RelayError(400, '无效的历史页。')
        return respond(await threads.detail(id, cursor || undefined))
      }
      if (!get && action === 'send') {
        if (++limit.sends > 15) throw new RelayError(429, '发送太频繁，请稍后再试。')
        return respond(await threads.send(id, body))
      }
      if (!get && action === 'cancel') return respond(await threads.cancel(id, body.id))
      if (!get && action === 'open') {
        if (++limit.sends > 15) throw new RelayError(429, '操作太频繁，请稍后再试。')
        return respond(await threads.showOnMac(id))
      }
      throw notFound()
    } catch (err) {
      if (err instanceof RelayError) json(res, err.status, { error: err.message })
      else json(res, 500, { error: 'Relay 暂时不可用，请检查 Mac 上的服务。' })
    }
  })
  server.maxConnections = 40
  return server
}

// This listener is local to the user's 0700 directory. Never mount it on Serve.
export function adminServer(config, state, version) {
  return createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/status') {
      state.compact()
      return json(res, 200, { url: 'https://' + config.host + '/', sessions: state.data.sessions.length,
        phones: config.devices.length - 1, pid: process.pid, version })
    }
    if (req.method === 'POST' && req.url === '/pin') return json(res, 200, { code: state.newPin() })
    if (req.method === 'POST' && req.url === '/revoke') {
      state.revoke()
      return json(res, 200, { ok: true })
    }
    json(res, 404, {})
  })
}
