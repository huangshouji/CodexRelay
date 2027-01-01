import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { RelayError } from './state.mjs'

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url),'utf8'))
const allowed = new Set(['initialize', 'thread/list', 'project/list', 'thread/turns/list', 'thread/items/list',
  'thread/images/read', 'thread/readState/update', 'thread/queue/list', 'thread/queue/add', 'thread/queue/delete'])
const hostLabel = process.platform === 'win32' ? '电脑' : 'Mac'
const offline = () => new RelayError(503, '暂时无法连接 ' + hostLabel + ' 的 Codex，请稍后重试。')

// Browsing and queue operations never acquire a thread writer. Only an
// authenticated phone submission can request a separate, thread-bound writer.
export class Codex {
  writers = new Set()
  constructor(binary) { this.binary = binary }
  async call(method, params) {
    if (!allowed.has(method)) throw new Error('Unsupported RPC')
    if (!this.current) {
      const connection = new Connection(this.binary, () => {
        if (this.current === connection) this.current = null
      })
      this.current = connection
    }
    const c = this.current
    await c.ready
    return c.request(method, params)
  }
  openWriter(threadId, event, closed) {
    const connection = new Connection(this.binary, () => {
      this.writers.delete(connection)
      closed()
    }, event)
    this.writers.add(connection)
    // Only fixed operations with a server-selected thread. Do not expose a
    // generic command dispatcher or allow phone-supplied policy overrides.
    const request = async (method, params = {}) => {
      await connection.ready
      return connection.request(method, {threadId, ...params})
    }
    return {
      resume: () => request('thread/resume', {excludeTurns:true}),
      latest: () => request('thread/turns/list', {limit:1, sortDirection:'desc', itemsView:'notLoaded'}),
      start: (clientUserMessageId, input) => request('turn/start', {clientUserMessageId, input}),
      steer: (expectedTurnId, clientUserMessageId, input) =>
        request('turn/steer', {expectedTurnId, clientUserMessageId, input}),
      close: () => connection.close()
    }
  }
  close() {
    this.current?.close()
    for (const writer of this.writers) writer.close()
  }
}

class Connection {
  next = 0
  pending = new Map()
  answering = new Map()
  constructor(binary, remove, event) {
    this.event = event
    this.remove = remove
    const child = this.child = spawn(binary, ['app-server', '--stdio'], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    })
    child.on('error', () => this.close())
    child.on('exit', () => this.close())
    child.stdin.on('error', () => this.close())
    const reader = createInterface({ input: child.stdout, crlfDelay: Infinity })
    reader.on('line', line => this.onLine(line))
    reader.on('error', () => this.close())
    this.ready = this.request('initialize', {
      clientInfo: { name: 'relay', title: 'Relay', version },
      capabilities: { experimentalApi: true }
    }).then(() => this.write({ method: 'initialized' })).catch(err => { this.close(); throw err })
  }
  write(obj) {
    if (this.closed) throw offline()
    this.child.stdin.write(JSON.stringify(obj) + '\n')
  }
  request(method, params) {
    if (this.closed) return Promise.reject(offline())
    clearTimeout(this.idle)
    const id = ++this.next
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // A slow steering response must not kill a running task.
        if (this.event && method === 'turn/steer') {
          this.pending.delete(id)
          reject(offline())
        } else this.close()
      }, method === 'thread/resume' ? 24_000 : 20_000)
      this.pending.set(id, { resolve, reject, timer })
      this.write({ id, method, params })
    })
  }
  onLine(line) {
    if (this.closed) return
    let msg
    try { msg = JSON.parse(line) } catch { return this.close() }
    if (msg.method) {
      if (msg.id == null) {
        if (msg.method === 'serverRequest/resolved') {
          const pending = this.answering.get(msg.params?.requestId)
          if (pending && pending.threadId === msg.params.threadId) pending.finish(true)
        }
        this.event?.(msg)
        return
      }
      // A user-input reply is separate from all permission and approval requests.
      if (this.event && msg.method === 'item/tool/requestUserInput') {
        const reply = answers => new Promise((resolve,reject) => {
          if (this.closed || this.answering.has(msg.id)) return reject(offline())
          const finish = ok => {
            if (this.answering.get(msg.id)?.finish !== finish) return
            clearTimeout(timer)
            this.answering.delete(msg.id)
            if (ok) resolve()
            else reject(offline())
          }
          const timer = setTimeout(() => finish(false), 8000)
          this.answering.set(msg.id, {threadId:msg.params.threadId, finish})
          const line = JSON.stringify({id:msg.id, result:{answers}})
          this.child.stdin.write(line + '\n', error => { if (error) finish(false) })
        })
        if (this.event(msg, reply)) return
      }
      if (this.event) this.event({method:'relay/unsupported',params:msg.params})
      this.write({ id: msg.id, error: { code: -32601, message: 'Unsupported' } })
      return
    }
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.error) {
      const err = new RelayError(502, 'Codex 暂时无法处理此操作，请检查 ' + hostLabel + ' 登录状态和客户端版本。')
      err.rpcCode = msg.error.code
      if (/already has (?:an active|a live local) writer|thread is closing/i.test(msg.error.message || ''))
        err.writerBusy = true
      p.reject(err)
    } else p.resolve(msg.result)
    if (!this.event && !this.pending.size) this.idle = setTimeout(() => this.close(), 90_000).unref()
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.remove()
    clearTimeout(this.idle)
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(offline())
    }
    this.pending.clear()
    for (const pending of this.answering.values()) pending.finish(false)
    this.child.stdin.end()
    if (this.child.exitCode === null)
      setTimeout(() => { if (this.child.exitCode === null) this.child.kill() }, 1200).unref()
  }
}
