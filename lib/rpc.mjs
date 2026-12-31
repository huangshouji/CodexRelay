import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { RelayError } from './state.mjs'

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url),'utf8'))
const allowed = new Set(['initialize', 'thread/list', 'project/list', 'thread/turns/list', 'thread/items/list',
  'thread/images/read', 'thread/queue/list', 'thread/queue/add', 'thread/queue/delete'])
const hostLabel = process.platform === 'win32' ? '电脑' : 'Mac'
const offline = () => new RelayError(503, '暂时无法连接 ' + hostLabel + ' 的 Codex，请稍后重试。')

// A dedicated stdio connection. Never resume a thread or accept an approval here.
export class Codex {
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
  close() { this.current?.close() }
}

class Connection {
  next = 0
  pending = new Map()
  constructor(binary, remove) {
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
      const timer = setTimeout(() => this.close(), 20_000)
      this.pending.set(id, { resolve, reject, timer })
      this.write({ id, method, params })
    })
  }
  onLine(line) {
    if (this.closed) return
    let msg
    try { msg = JSON.parse(line) } catch { return this.close() }
    if (msg.method) {
      if (msg.id != null) this.write({ id: msg.id, error: { code: -32601, message: 'Unsupported' } })
      return
    }
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.error) {
      const err = new RelayError(502, 'Codex 暂时无法处理此操作，请检查 ' + hostLabel + ' 登录状态和客户端版本。')
      err.rpcCode = msg.error.code
      p.reject(err)
    } else p.resolve(msg.result)
    if (!this.pending.size) this.idle = setTimeout(() => this.close(), 90_000).unref()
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
    this.child.stdin.end()
    if (this.child.exitCode === null)
      setTimeout(() => { if (this.child.exitCode === null) this.child.kill() }, 1200).unref()
  }
}
