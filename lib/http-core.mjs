import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { RelayError, homeTicketSeconds, sha, uuid } from './state.mjs'

const {version} = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const homeCookie = '__Secure-RelayHome='
const homeClaim = '/api/home/claim'
const homeHeader = key => homeCookie + key + '; Path=' + homeClaim +
  '; Max-Age=' + (key ? homeTicketSeconds : 0) + '; Secure; HttpOnly; SameSite=Strict'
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
const csp = "default-src 'self'; img-src 'self' blob:; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'none'"
// Only this empty shell can be framed. Never serve a file or a session secret here.
const previewCsp = "sandbox allow-scripts; default-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:"
const defaultSse = {
  activeIntervalMs: 1500,
  idleIntervalMs: 4000,
  listIntervalMs: 8000,
  heartbeatMs: 20_000,
  maxPerDevice: 4,
  maxTotal: 12
}
// A send can still be checking eligibility before it owns a writer.
const pendingSubmissions = new WeakMap()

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

function writeEvent(client, event, data) {
  if (client.closed || client.res.writableEnded || client.res.destroyed) return
  try {
    client.res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')
  } catch {
    client.close()
  }
}

export function createWebServer(config, state, threads, {
  ready = () => true,
  maintenance = () => false,
  allowPin = true,
  hostLabel = 'Mac',
  sse: sseOptions = {}
} = {}) {
  const sse = { ...defaultSse, ...sseOptions }
  const forbidden = () => new RelayError(403, allowPin
    ? '请使用这台 ' + hostLabel + ' 的 Tailscale 账号和已登记的设备。'
    : '访问受限，请检查连接方式及设备。')
  const origin = 'https://' + config.host
  const limits = new Map()

  // Coalesced SSE hub: shared watchers only run while at least one client is connected.
  const streams = new Set()
  const threadWatchers = new Map()
  let listTimer = null, listInFlight = false, listDirty = false
  let heartbeatTimer = null, serverClosed = false

  function removeClient(client) {
    if (client.closed) return
    client.closed = true
    streams.delete(client)
    try { if (!client.res.writableEnded && !client.res.destroyed) client.res.end() } catch {}
    if (client.threadId && threadWatchers.has(client.threadId)) {
      const stillWatched = [...streams].some(c => c.threadId === client.threadId)
      if (!stillWatched) {
        const watcher = threadWatchers.get(client.threadId)
        clearTimeout(watcher.timer)
        threadWatchers.delete(client.threadId)
      }
    }
    if (!streams.size) {
      clearTimeout(listTimer); listTimer = null
      clearInterval(heartbeatTimer); heartbeatTimer = null
    }
  }

  function scheduleList(delayMs = sse.listIntervalMs) {
    if (serverClosed || !streams.size) return
    clearTimeout(listTimer)
    listTimer = setTimeout(() => { listTimer = null; pollList() }, delayMs)
    listTimer.unref?.()
  }

  async function pollList(force = false) {
    if (serverClosed || !streams.size) return
    if (listInFlight) {
      if (force) listDirty = true
      return
    }
    listInFlight = true
    listDirty = false
    try {
      const data = await threads.list()
      if (serverClosed || !streams.size) return
      const payload = JSON.stringify(data)
      const digest = sha(payload)
      for (const client of [...streams]) {
        if (client.lastListDigest !== digest) {
          client.lastListDigest = digest
          writeEvent(client, 'threads', data)
        }
      }
    } catch {
      // Transient backend error: keep clients alive and retry on next interval.
    } finally {
      listInFlight = false
      if (!serverClosed && streams.size) {
        if (listDirty) pollList(false)
        else scheduleList(sse.listIntervalMs)
      }
    }
  }

  function scheduleThread(threadId, delayMs) {
    const watcher = threadWatchers.get(threadId)
    if (serverClosed || !watcher) return
    clearTimeout(watcher.timer)
    watcher.timer = setTimeout(() => { watcher.timer = null; pollThread(threadId) }, delayMs)
    watcher.timer.unref?.()
  }

  async function pollThread(threadId, force = false) {
    const watcher = threadWatchers.get(threadId)
    if (serverClosed || !watcher) return
    if (watcher.inFlight) {
      if (force) watcher.dirty = true
      return
    }
    watcher.inFlight = true
    watcher.dirty = false
    let nextDelay = sse.idleIntervalMs
    try {
      const data = await threads.detail(threadId)
      if (serverClosed || !threadWatchers.has(threadId)) return
      if (data.thread?.status === 'active') nextDelay = sse.activeIntervalMs
      const digest = sha(JSON.stringify(data))
      for (const client of [...streams]) {
        if (client.threadId === threadId && client.lastThreadDigest !== digest) {
          client.lastThreadDigest = digest
          client.lastThreadErrorDigest = null
          writeEvent(client, 'thread', data)
        }
      }
    } catch (err) {
      if (err instanceof RelayError && threadWatchers.has(threadId)) {
        const errorData = { status: err.status, error: err.message }
        const digest = sha(JSON.stringify(errorData))
        for (const client of [...streams]) {
          if (client.threadId === threadId && client.lastThreadErrorDigest !== digest) {
            client.lastThreadErrorDigest = digest
            writeEvent(client, 'thread_error', errorData)
          }
        }
      }
    } finally {
      watcher.inFlight = false
      if (!serverClosed && threadWatchers.has(threadId)) {
        if (watcher.dirty) pollThread(threadId, false)
        else scheduleThread(threadId, nextDelay)
      }
    }
  }

  function ensureHeartbeat() {
    if (heartbeatTimer || serverClosed) return
    heartbeatTimer = setInterval(() => {
      if (!streams.size) return
      const ok = ready()
      for (const client of [...streams]) {
        const active = ok && (state.isHashActive
          ? state.isHashActive(client.sessionHash, client.device)
          : state.data.sessions.some(s => s.hash === client.sessionHash && s.device === client.device))
        if (!active) {
          writeEvent(client, 'unauthorized', {})
          removeClient(client)
        } else if (!client.res.writableEnded && !client.res.destroyed) {
          try { client.res.write(': keepalive\n\n') } catch { removeClient(client) }
        }
      }
    }, sse.heartbeatMs)
    heartbeatTimer.unref?.()
  }

  const unsubRevoke = state.onRevoke?.(hash => {
    for (const client of [...streams]) {
      if (!hash || client.sessionHash === hash) {
        writeEvent(client, 'unauthorized', {})
        removeClient(client)
      }
    }
  })

  const unsubChange = threads.onChange?.(changed => {
    if (!streams.size) return
    pollList(true)
    for (const threadId of Array.isArray(changed) ? changed : [changed])
      if (threadWatchers.has(threadId)) pollThread(threadId, true)
  })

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
      if (!ready() || h.host !== config.host || (h.origin !== undefined && h.origin !== origin)) throw forbidden()
      const ip = h['x-forwarded-for']?.split(',').at(-1)?.trim()
      if (req.socket.remoteAddress !== '127.0.0.1' || h['x-forwarded-proto'] !== 'https' ||
          !config.login || h['tailscale-user-login'] !== config.login) throw forbidden()
      const device = config.devices.find(d => d.ips.includes(ip))?.id
      if (!device) throw forbidden()
      if (!req.url.startsWith('/') || req.url.startsWith('//')) throw forbidden()
      const url = new URL(req.url, origin)
      if (url.origin !== origin) throw forbidden()
      const path = url.pathname
      const get = req.method === 'GET' || req.method === 'HEAD'
      if (get && path === '/html-preview') {
        const shell = await readFile(new URL('../public/html-preview.html', import.meta.url))
        res.setHeader('X-Frame-Options', 'SAMEORIGIN')
        res.setHeader('Content-Security-Policy', previewCsp)
        res.setHeader('X-DNS-Prefetch-Control', 'off')
        return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(shell)
      }
      if (get && assets.has(path)) {
        const file = new URL('../public' + (path === '/' ? '/index.html' : path), import.meta.url)
        const body = await readFile(file)
        if (path === '/' || path === '/index.html')
          res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()')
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
      if (!get && (path === '/api/pair' || path === '/api/pair/request' || /\/(send|answer)$/.test(path)) && maintenance())
        throw new RelayError(503, 'Relay 正在切换版本，请稍后重试。')
      const session = state.authenticate(h.authorization, device)
      if (get && path === '/api/session')
        return respond({ authenticated: !!session, version, host: config.name, hostLabel, allowPin, homeLinked:!!session?.homeHash })
      // Only this same-origin POST can redeem a ticket. Browsing, streams and
      // actions still require the device-bound Authorization header.
      if (!get && path === homeClaim) {
        if (h.authorization || body.standalone !== true || Object.keys(body).length !== 1) throw forbidden()
        const cookies = (h.cookie || '').split(';').map(c => c.trim()).filter(c => c.startsWith(homeCookie))
        const token = cookies.length === 1 && state.claimHome(cookies[0].slice(homeCookie.length), device)
        if (cookies.length) res.setHeader('Set-Cookie', homeHeader(''))
        return respond(token ? {token} : {})
      }
      if (!get && path.startsWith('/api/pair')) {
        const client = body.standalone === true ? '主屏幕' : /Safari\//.test(h['user-agent'] || '') && !/(Chrome|CriOS|Edg|FxiOS)\//.test(h['user-agent'] || '') ? 'Safari' : '浏览器'
        if (allowPin && path === '/api/pair') return respond({ ok: true, token: state.pair(body.code, device, client) })
        if (path === '/api/pair/request') return respond(state.requestPair(device, client))
        if (path === '/api/pair/check') return respond(state.pairStatus(device, body.key))
        if (path === '/api/pair/cancel') return respond(state.pairStatus(device, body.key, true))
      }
      if (!session) throw new RelayError(401, '请在 ' + hostLabel + ' 上重新配对。')
      if (!get && path === '/api/home/prepare') {
        if (Object.keys(body).length) throw forbidden()
        const key = state.prepareHome(session)
        res.setHeader('Set-Cookie', homeHeader(key || ''))
        return respond({ready:!!key, homeLinked:!!session.homeHash})
      }
      if (!get && path === '/api/logout') {
        state.logout(session)
        return respond({ ok: true })
      }
      if (req.method === 'GET' && path === '/api/events') {
        const threadId = url.searchParams.get('thread') || null
        if (threadId !== null && !uuid.test(threadId)) throw new RelayError(400, '会话 ID 无效。')
        if (streams.size >= sse.maxTotal ||
            [...streams].filter(c => c.device === device).length >= sse.maxPerDevice) {
          throw new RelayError(429, '实时连接数已达上限，请关闭多余标签页。')
        }
        // Keep long-lived SSE sockets open beyond the default HTTP requestTimeout.
        req.setTimeout(0)
        res.setTimeout(0)
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no'
        })
        res.flushHeaders?.()
        res.write(': connected\n\n')
        const client = {
          res, device, sessionHash: session.hash, threadId,
          lastListDigest: null, lastThreadDigest: null, lastThreadErrorDigest: null,
          closed: false, close: () => removeClient(client)
        }
        streams.add(client)
        req.on('close', client.close)
        res.on('close', client.close)
        res.on('error', client.close)
        ensureHeartbeat()
        pollList(true)
        if (threadId) {
          if (!threadWatchers.has(threadId)) {
            threadWatchers.set(threadId, { timer: null, inFlight: false, dirty: false })
          }
          pollThread(threadId, true)
        }
        return
      }
      if (get && path === '/api/threads') return respond(await threads.list())
      if (!get && path === '/api/threads/read-all') {
        if (Object.keys(body).length !== 1 || !Array.isArray(body.threads))
          throw new RelayError(400, '无效的阅读状态。')
        return respond(await threads.markAllRead(body.threads))
      }
      const mediaMatch = path.match(/^\/api\/threads\/([0-9a-f-]+)\/media\/([a-f0-9]{24})$/)
      if (get && mediaMatch && uuid.test(mediaMatch[1])) {
        const preview = url.searchParams.get('preview') === '1'
        const file = await threads.readMedia(mediaMatch[1], mediaMatch[2], { preview })
        const disposition = (file.inline ? 'inline' : 'attachment') +
          "; filename*=UTF-8''" + encodeURIComponent(file.name)
        res.writeHead(200, {
          'Content-Type': file.mime,
          'Content-Length': file.buffer.length,
          'Content-Disposition': disposition
        })
        return res.end(req.method === 'HEAD' ? undefined : file.buffer)
      }
      const m = path.match(/^\/api\/threads\/([0-9a-f-]+)(?:\/(send|answer|cancel|open|read))?$/)
      if (!m || !uuid.test(m[1])) throw notFound()
      const [, id, action] = m
      if (get && !action) {
        const cursor = url.searchParams.get('cursor')
        if (cursor?.length > 4096) throw new RelayError(400, '无效的历史页。')
        return respond(await threads.detail(id, cursor || undefined))
      }
      if (!get && action === 'read') {
        if (Object.keys(body).length !== 1 || typeof body.revision !== 'string')
          throw new RelayError(400, '无效的阅读状态。')
        return respond(await threads.markRead(id, body.revision))
      }
      if (!get && (action === 'send' || action === 'answer')) {
        if (++limit.sends > 15) throw new RelayError(429, '发送太频繁，请稍后再试。')
        if (body.mode !== undefined && !['auto','direct','queue'].includes(body.mode))
          throw new RelayError(400, '无效的发送方式。')
        pendingSubmissions.set(threads, (pendingSubmissions.get(threads) || 0) + 1)
        try {
          if (action === 'answer' && Object.keys(body).some(k => !['messageId','answers','requestId','mode'].includes(k)))
            throw new RelayError(400, '回答格式无效。')
          return respond(await threads[action](id, body))
        } finally {
          pendingSubmissions.set(threads, pendingSubmissions.get(threads) - 1)
        }
      }
      if (!get && action === 'cancel') return respond(await threads.cancel(id, body.id))
      if (!get && action === 'open') {
        if (++limit.sends > 15) throw new RelayError(429, '操作太频繁，请稍后再试。')
        return respond(await threads.showOnMac(id))
      }
      throw notFound()
    } catch (err) {
      if (res.headersSent) {
        try { if (!res.writableEnded) res.end() } catch {}
        return
      }
      if (err instanceof RelayError) json(res, err.status, { error: err.message, code:err.code === 'DIRECT_UNAVAILABLE' ? err.code : undefined })
      else json(res, 500, { error: 'Relay 暂时不可用，请检查 ' + hostLabel + ' 上的服务。' })
    }
  })

  server.on('close', () => {
    serverClosed = true
    clearTimeout(listTimer); listTimer = null
    clearInterval(heartbeatTimer); heartbeatTimer = null
    for (const watcher of threadWatchers.values()) clearTimeout(watcher.timer)
    threadWatchers.clear()
    unsubRevoke?.()
    unsubChange?.()
    for (const client of [...streams]) removeClient(client)
  })

  server.maxConnections = 40
  return server
}

// This listener is local to the user's 0700 directory. Never mount it on Serve.
export function adminServer(config, state, version, threads) {
  return createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/status') {
      state.compact()
      return json(res, 200, {
        url: 'https://' + config.host + '/', sessions: state.data.sessions.length,
        phones: config.devices.length - 1, pid: process.pid, version,
        requests: state.requests.size, tasks: (threads?.tasks?.size || 0) + (pendingSubmissions.get(threads) || 0)
      })
    }
    if (req.method === 'POST' && req.url === '/pin') return json(res, 200, { code: state.newPin() })
    if (req.method === 'POST' && req.url === '/revoke') {
      state.revoke()
      return json(res, 200, { ok: true })
    }
    json(res, 404, {})
  })
}
