import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const home = join(homedir(), 'Library/Application Support/CodexRelay')
export const socketPath = join(home, 'admin.sock')
export const configPath = join(home, 'config.json')
export const day = 86_400_000
export const managerPort = 17592
export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
export const sha = value => createHash('sha256').update(value).digest('hex')
export class RelayError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function jsonRead(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')) }
  catch (e) { if (e.code === 'ENOENT' && fallback !== undefined) return fallback; throw e }
}
export function jsonWrite(file, object) {
  const tmp = file + '.' + randomBytes(8).toString('hex')
  writeFileSync(tmp, JSON.stringify(object), { mode: 0o600, flag: 'wx', flush: true })
  renameSync(tmp, file)
}

// Only this process updates state. Pairing codes never leave memory via the HTTP proxy.
export class State {
  constructor(directory = home) {
    mkdirSync(directory, { mode: 0o700, recursive: true })
    this.file = join(directory, 'state.json')
    this.data = jsonRead(this.file, { sessions: [], receipts: {} })
    this.requests = new Map()
    this.pin = null
    this.compact()
    // Upgrade existing pairings without changing the credential on the phone.
    if (this.data.sessions.some(s => !s.id)) {
      for (const s of this.data.sessions) {
        s.id ??= randomUUID()
        s.created ??= s.expires - 30 * day
      }
      this.save()
    }
  }
  compact() {
    const now = Date.now()
    this.data.sessions = this.data.sessions.filter(s => s.expires > now)
    for (const [id, r] of this.requests) if (r.expires <= now) this.requests.delete(id)
    for (const [key, r] of Object.entries(this.data.receipts)) {
      if (r.time < now - 7 * day) delete this.data.receipts[key]
    }
  }
  save() {
    this.compact()
    jsonWrite(this.file, this.data)
  }
  newPin() {
    const code = String(randomInt(100_000_000)).padStart(8, '0')
    this.pin = { code, expires: Date.now() + 300_000, left: 5 }
    return code
  }
  // The six digits are for visual comparison only. Only a local decision can
  // activate the random secret held by the browser that requested pairing.
  requestPair(device, client) {
    this.compact()
    if ([...this.requests.values()].filter(r => r.device === device).length >= 3)
      throw new RelayError(429, '待确认的请求过多，请在 Mac 上处理后再试。')
    const key = randomBytes(32).toString('base64url')
    const id = randomUUID()
    const expires = Date.now() + 180_000
    let number
    do { number = String(randomInt(1_000_000)).padStart(6, '0') }
    while ([...this.requests.values()].some(r => r.number === number))
    this.requests.set(id, { id, device, client, hash: sha(key), expires, number })
    return { key, number, expires }
  }
  pairStatus(device, key, cancel = false) {
    this.compact()
    if (typeof key !== 'string' || !/^[\w-]{43}$/.test(key)) throw new RelayError(400, '无效的配对请求。')
    const hash = sha(key)
    const request = [...this.requests.values()].find(r => r.device === device && r.hash === hash)
    if (request) {
      if (cancel) this.requests.delete(request.id)
      else return { status: 'pending', expires: request.expires, number: request.number }
    }
    const approved = this.data.sessions.find(s => s.device === device && s.hash === hash)
    if (approved) {
      if (cancel) this.logout(approved)
      else return { status: 'approved' }
    }
    return { status: 'closed' }
  }
  decide(id, allow) {
    this.compact()
    const r = this.requests.get(id)
    if (!r) throw new RelayError(409, '请求已取消、已过期或已处理。')
    if (allow) this.grant(r.hash, r.device, r.client)
    this.requests.delete(id)
  }
  grant(hash, device, client) {
    this.compact()
    if (this.data.sessions.length >= 10) throw new RelayError(409, '授权数量已达上限，请先解除一个旧配对。')
    const created = Date.now()
    const entry = { id: randomUUID(), hash, device, client, created, expires: created + 30 * day }
    this.data.sessions.push(entry)
    try { this.save() } catch (err) {
      this.data.sessions = this.data.sessions.filter(s => s !== entry)
      throw err
    }
  }
  pair(code, device, client = '浏览器') {
    const pin = this.pin
    if (!pin || pin.expires <= Date.now() || pin.left <= 0)
      throw new RelayError(403, '请在 Mac 上双击「配对.command」获取新的配对码。')
    pin.left--
    if (typeof code !== 'string' || !/^\d{8}$/.test(code) ||
        !timingSafeEqual(Buffer.from(pin.code), Buffer.from(code)))
      throw new RelayError(403, pin.left ? '配对码有误，请重试。' : '尝试次数已用完，请在 Mac 上重新获取配对码。')
    this.pin = null
    const token = randomBytes(32).toString('base64url')
    this.grant(sha(token), device, client)
    return token
  }
  authenticate(header, device) {
    if (!/^Bearer [\w-]{43}$/.test(header ?? '')) return null
    const hash = sha(header.slice(7))
    const session = this.data.sessions.find(s => s.hash === hash && s.device === device && s.expires > Date.now())
    if (session && (!session.seen || Date.now() - session.seen > 120_000)) {
      session.seen = Date.now()
      this.save()
    }
    return session ?? null
  }
  logout(session) {
    this.data.sessions = this.data.sessions.filter(s => s !== session)
    this.save()
  }
  revoke() {
    this.pin = null
    this.requests.clear()
    this.data.sessions = []
    this.save()
  }
}
