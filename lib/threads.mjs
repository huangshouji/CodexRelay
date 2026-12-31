import { basename } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { RelayError, sha, uuid } from './state.mjs'

const isWin = process.platform === 'win32'
const hostLabel = isWin ? '电脑' : 'Mac'
const query = { currentAccountOnly: true, archived: false, sortKey: 'updated_at',
  useStateDbOnly: true, sourceKinds: ['cli', 'vscode', 'appServer'] }
const eligible = t => uuid.test(t.id) && !t.ephemeral && !t.parentThreadId && !t.attachedToThreadId &&
  query.sourceKinds.includes(t.source)
const clean = text => (text ?? '').replace(/\s+/gu, ' ').trim()
const clip = text => text.length > 100_000 ? text.slice(0, 100_000) + '\n…（请在 ' + hostLabel + ' 查看全文）' : text
const fingerprint = (id, text) => sha(JSON.stringify([id, text]))
const stale = () => new RelayError(409, '这条消息可能已经提交。请刷新核对队列和会话，系统不会重复发送。')

function summary(t) {
  return {
    id: t.id, title: (clean(t.name) || clean(t.preview) || '未命名会话').slice(0, 100),
    preview: clean(t.preview).slice(0, 180), project: basename(t.cwd || '') || '本机',
    cwd: t.cwd, updatedAt: t.updatedAt,
    status: ['active', 'idle'].includes(t.status?.type) ? t.status.type : 'unknown'
  }
}

function inputText(content) {
  return content.map(i => {
    if (i.type === 'text') {
      const answers = i.text.match(/^<send_user_message_question_reply>\s*([\s\S]+?)\s*<\/send_user_message_question_reply>$/)
      if (answers) {
        try {
          const rows = JSON.parse(answers[1])
          if (Array.isArray(rows) && rows.length && rows.every(row => typeof row.answer === 'string'))
            return rows.map(row => row.answer).join('\n')
        } catch { /* Ordinary user text. */ }
      }
      return i.text
    }
    if (i.type === 'skill' || i.type === 'mention') return '@' + i.name
    if (['audio','localAudio'].includes(i.type)) return '［音频］'
    return '［附件］'
  }).join('\n')
}

function message(turn, i) {
  if (i.type === 'userMessage')
    return { id: turn.id + '/' + i.id, role: 'user', text: clip(inputText(i.content)) }
  if (i.type !== 'agentMessage' || !i.text) return
  const hidden = i.moderation?.moderated || ['hide', 'block'].includes(i.moderation?.display?.mode)
  return { id: turn.id + '/' + i.id, role: 'assistant', text: hidden ? '［此内容不可显示］' : clip(i.text) }
}

// A second app-server reports "notLoaded" even while Desktop owns the live writer.
// A persisted turn with no completion timestamp may be in flight or orphaned.
function phase(turn) {
  if (!turn) return 'unknown'
  if (turn.status === 'inProgress') return 'active'
  if (turn.status !== 'interrupted' || turn.completedAt != null) return 'idle'
  return turn.startedAt * 1000 > Date.now() - 6 * 3600_000 ? 'active' : 'unknown'
}

export class Threads {
  constructor(rpc, state, open = async (id, background) => {
    if (isWin) {
      if (!uuid.test(id)) throw new Error('Invalid thread')
      await promisify(execFile)(process.env.SystemRoot + '\\explorer.exe', ['codex://threads/' + id],
        { windowsHide: true, timeout: 8000 }).catch(e => { if (e.code !== 1) throw e })
      return
    }
    const args = background ? ['-g'] : []
    await promisify(execFile)('/usr/bin/open', [...args, 'codex://threads/' + id], { timeout: 8000 })
  }) {
    this.rpc = rpc
    this.state = state
    this.open = open
    this.timers = new Map()
    this.listeners = new Set()
  }
  onChange(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  emitChange(threadId) {
    for (const fn of this.listeners) {
      try { fn(threadId) } catch {}
    }
  }
  async list() {
    const threads = new Map()
    let cursor
    do {
      const page = await this.rpc.call('thread/list', { ...query, limit: 100, cursor })
      for (const t of page.data.filter(eligible)) threads.set(t.id, summary(t))
      if (page.nextCursor === cursor) break
      cursor = page.nextCursor
    } while (cursor && threads.size < 2000)
    const result = [...threads.values()]
    // Ask for headers only: Desktop activity is invisible in thread/list's runtime state.
    const recent = result.filter(t => t.status === 'unknown' && t.updatedAt * 1000 > Date.now() - 21600000)
    await Promise.allSettled(recent.slice(0, 12).map(async t => {
      const { data } = await this.rpc.call('thread/turns/list', {
        threadId: t.id, sortDirection: 'desc', limit: 1, itemsView: 'notLoaded'
      })
      t.status = phase(data[0])
    }))
    return { threads: result }
  }
  async lookup(threadId) {
    if (!uuid.test(threadId)) throw new RelayError(400, '会话 ID 无效。')
    const page = await this.rpc.call('thread/list', { ...query, limit: 1, includedThreadIds: [threadId] })
    const t = page.data.find(t => t.id === threadId && eligible(t))
    if (!t) throw new RelayError(404, '在当前账号中找不到该会话，可能已归档。')
    return summary(t)
  }
  async queue(threadId) {
    const { data } = await this.rpc.call('thread/queue/list', { threadId, limit: 100 })
    return data.map(q => {
      const requestId = q.clientUserMessageId
      const record = this.state.data.receipts[requestId]
      const text = inputText(q.input)
      const ours = record?.threadId === threadId && record.digest === fingerprint(threadId, text)
      return { id: q.id, text: clip(text), canCancel: ours, requestId: ours ? requestId : null }
    })
  }
  turns(threadId, cursor, limit = 20) {
    return this.rpc.call('thread/turns/list', {
      threadId, limit, cursor, sortDirection: 'desc', itemsView: 'summary', deferImages: true
    })
  }
  async detail(threadId, cursor) {
    const thread = await this.lookup(threadId)
    const [page, queued] = await Promise.all([this.turns(threadId, cursor), this.queue(threadId)])
    const latest = page.data[0]
    if (!cursor) thread.status = phase(latest)
    if (!cursor && latest && thread.status === 'active') {
      const tail = await this.rpc.call('thread/items/list', {
        threadId, turnId: latest.id, sortDirection: 'desc', limit: 60, deferImages: true,
        deferOutput: { commandExecution: true, mcpToolCall: true }
      })
      const ids = new Set(latest.items.map(i => i.id))
      for (const { item } of tail.data.reverse()) {
        if (!ids.has(item.id)) latest.items.push(item)
      }
      latest.items.sort((a, b) => (a.startedAtMs || 0) - (b.startedAtMs || 0))
    }
    const messages = []
    for (const turn of page.data.reverse()) {
      for (const i of turn.items) {
        const m = message(turn, i)
        if (m) messages.push(m)
      }
      if (turn.status === 'failed')
        messages.push({ id: turn.id + '/error', role: 'error', text: '本轮任务运行失败，请在 ' + hostLabel + ' 上查看详情。' })
    }
    return { thread, messages, queued, nextCursor: page.nextCursor ?? null }
  }
  async send(threadId, { text, requestId }) {
    if (typeof text !== 'string' || !text.trim() || text.length > 16000 ||
        typeof requestId !== 'string' || !uuid.test(requestId))
      throw new RelayError(400, '请输入 1 至 16000 个字符，或刷新页面后再试。')
    await this.lookup(threadId)
    const receipts = this.state.data.receipts
    const digest = fingerprint(threadId, text)
    const existing = receipts[requestId]
    if (existing) {
      if (existing.digest !== digest) throw new RelayError(409, '请求编号冲突，请重新编辑。')
      const queued = (await this.queue(threadId)).some(q => q.requestId === requestId)
      if (!queued && !existing.submissionId) {
        const { data } = await this.turns(threadId)
        if (!data.some(t => t.items.some(i => i.type === 'userMessage' && i.clientId === requestId))) throw stale()
      }
      return { ok: true, queued }
    }
    // Reserve before crossing the process boundary. Codex does not deduplicate client IDs.
    const record = receipts[requestId] = { time: Date.now(), threadId, digest }
    this.state.save()
    try {
      const { queuedSubmission } = await this.rpc.call('thread/queue/add', {
        threadId, clientUserMessageId: requestId, input: [{ type: 'text', text, text_elements: [] }]
      })
      record.submissionId = queuedSubmission.id
      this.state.save()
    } catch (err) {
      if (err.rpcCode === -32602 || err.rpcCode === -32601) {
        delete receipts[requestId]
        this.state.save()
        throw err
      }
      throw stale()
    }
    this.scheduleOpen(threadId)
    this.emitChange(threadId)
    return { ok: true, queued: true }
  }
  scheduleOpen(threadId) {
    // Loaded threads poll the native queue. Only wake Desktop for a still waiting
    // idle thread. Never resolve a competing writer by terminating it or forking.
    if (this.timers.has(threadId)) return
    const timer = setTimeout(async () => {
      this.timers.delete(threadId)
      try {
        await this.lookup(threadId)
        const [queue, page] = await Promise.all([this.queue(threadId), this.turns(threadId, null, 1)])
        if (queue.some(q => q.canCancel) && phase(page.data[0]) !== 'active') await this.open(threadId, true)
      } catch { /* the queue stays in Codex, visible in Relay */ }
    }, 14_000)
    this.timers.set(threadId, timer.unref())
  }
  async showOnMac(threadId) {
    await this.lookup(threadId)
    try { await this.open(threadId, false) }
    catch { throw new RelayError(502, '未能打开 ' + hostLabel + ' 桌面端，请检查 ' + (isWin ? 'Codex' : 'ChatGPT') + ' 是否已安装。') }
    return { ok: true }
  }
  async cancel(threadId, id) {
    await this.lookup(threadId)
    const item = (await this.queue(threadId)).find(q => q.id === id && q.canCancel)
    if (!item) throw new RelayError(409, '这条消息已开始处理或不能在此撤回。')
    const { deleted } = await this.rpc.call('thread/queue/delete', { threadId, queuedSubmissionId: id })
    if (!deleted) throw new RelayError(409, '消息不在队列中，请刷新查看。')
    this.emitChange(threadId)
    return { ok: true }
  }
}
