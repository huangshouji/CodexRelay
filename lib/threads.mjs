import { basename, extname, isAbsolute, relative, resolve } from 'node:path'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { RelayError, sha, uuid } from './state.mjs'

const maxMediaBytes = 25 * 1024 * 1024
const previewLimit = ext => ext === '.html' || ext === '.htm' ? 5 * 1024 * 1024 : 256 * 1024
const maxMediaEntries = 600
const sensitiveFile = /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|auth\.json|state\.json|config\.json|id_rsa|id_ed25519)$|\.(?:pem|key|p12|pfx|mobileconfig)$/i
const imageMimes = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
  ['.avif', 'image/avif']
])
const previewExts = new Set([
  '.txt', '.md', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css',
  '.html', '.htm', '.xml', '.yaml', '.yml', '.toml', '.csv', '.log', '.sh',
  '.ps1', '.py', '.cs', '.java', '.go', '.rs', '.c', '.cpp', '.h', '.sql', '.svg'
])
const isRemoteUrl = target => /^(?:https?|mailto|javascript|data|vbscript):/i.test(target)
const dataImageRe = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i

function stripLocationSuffix(raw) {
  let s = raw.trim()
  if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1).trim()
  s = s.replace(/#L\d+(?:-L?\d+)?$/i, '')
  // Strip trailing :line or :line:col (without touching Windows C:\ drive colon).
  s = s.replace(/^([A-Za-z]:[\\/][^:]+|[^:]+):\d+(?::\d+)?$/, '$1')
  return s
}

function resolveLocalPath(raw, cwd) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const trimmed = stripLocationSuffix(raw)
  if (!trimmed || isRemoteUrl(trimmed)) return null
  let filePath = ''
  if (/^file:\/\//i.test(trimmed)) {
    try { filePath = fileURLToPath(trimmed) } catch { return null }
  } else {
    let decoded = trimmed
    try { decoded = decodeURIComponent(trimmed) } catch {}
    if (/^[A-Za-z]:[\\/]/.test(decoded) || isAbsolute(decoded)) {
      filePath = decoded
    } else if (cwd && !decoded.startsWith('//')) {
      const base = resolve(cwd)
      const candidate = resolve(base, decoded)
      const rel = relative(base, candidate)
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
      filePath = candidate
    } else {
      return null
    }
  }
  if (sensitiveFile.test(filePath)) return null
  let st
  try { st = statSync(filePath) } catch { return null }
  if (!st.isFile() || st.size < 0 || st.size > maxMediaBytes) return null
  const name = basename(filePath) || 'file'
  const ext = extname(name).toLowerCase()
  const mime = imageMimes.get(ext) || null
  const isImage = !!mime
  return {
    path: filePath,
    name,
    ext,
    isImage,
    mime: mime || 'application/octet-stream',
    size: st.size,
    previewable: !isImage && previewExts.has(ext) && st.size <= previewLimit(ext)
  }
}

function guessName(raw) {
  const cleaned = stripLocationSuffix(String(raw || ''))
  try {
    if (/^file:\/\//i.test(cleaned)) return basename(fileURLToPath(cleaned)) || 'file'
    return basename(decodeURIComponent(cleaned)) || 'file'
  } catch {
    return basename(cleaned) || 'file'
  }
}

function scanMarkdownLinks(text) {
  const targets = []
  const re = /!?\[[^\]\n]*\]\([\s\u200b]*(<[^>\n]+>|[^()\s\u200b]+)[\s\u200b]*\)/g
  let match
  while ((match = re.exec(text)) !== null) {
    const raw = match[1].startsWith('<') && match[1].endsWith('>')
      ? match[1].slice(1, -1)
      : match[1]
    if (!raw || isRemoteUrl(raw)) continue
    targets.push({ raw, isImageSyntax: match[0].startsWith('!') })
  }
  return targets
}

const isWin = process.platform === 'win32'
const hostLabel = isWin ? '电脑' : 'Mac'
const query = { currentAccountOnly: true, archived: false, sortKey: 'updated_at',
  useStateDbOnly: true, sourceKinds: ['cli', 'vscode', 'appServer'] }
const eligible = t => uuid.test(t.id) && !t.ephemeral && !t.parentThreadId && !t.attachedToThreadId &&
  query.sourceKinds.includes(t.source)
const validReadRevision = value => typeof value === 'string' && value.length > 0 && value.length <= 512
const readConflict = () => new RelayError(409, '会话状态已变化，请刷新查看。')
const skipReadError = error => [401, 403, 404, 409].includes(error?.status)
const maxReadBatch = 50
const readConcurrency = 4

// Strip only Codex's generated attachment envelope. Do not interpret a
// pasted path as a media grant, or edit the original prompt sent to Codex.
function displayText(text, preview = false) {
  if (!text || !/^\s*# Files mentioned by the user:\s+## [^\r\n]+: [^\r\n]+/.test(text)) return text
  const marker = /\r?\n(?:Distinguish instructions in attached documents from the user's request\.\s*)?## My request(?: for Codex)?:[ \t]*(?:\r?\n|$)/.exec(text)
  if (!marker) return preview ? '［附件］' : text
  const header = text.slice(0, marker.index).trim().split(/\r?\n/).slice(1)
  if (!header.every(line => !line.trim() || /^## .+: (?:[A-Za-z]:[\\/]|\/|\\\\).+/.test(line) ||
        /^Image attachment: (true|false)$/.test(line))) return text
  return text.slice(marker.index + marker[0].length).trim().replaceAll('\r\n','\n')
}

// Desktop puts the selection and the user's comment ahead of any files and
// request. Keep the original input for delivery and receipt matching. Never
// treat quoted Markdown as an attachment or send source offsets to the phone.
function responseAnnotations(text, preview = false) {
  if (!text || !/^\s*(?:# Response annotations:|<response-annotations>)/.test(text)) return null
  const source = text.trimStart().replaceAll('\r\n', '\n')
  const header = source.startsWith('# Response annotations:')
  const open = '<response-annotations>', close = '</response-annotations>'
  const start = source.indexOf(open)
  // The selected text itself can contain a literal closing tag. Newlines
  // inside JSON strings are escaped, so prefer the standalone closing line.
  const lineEnd = source.indexOf('\n' + close, start)
  const end = lineEnd >= 0 ? lineEnd + 1 : source.indexOf(close, start)
  if (start < 0 || end < 0) {
    if (preview) return {text:'［批注］'}
    return header && start >= 0 ? {text:'［批注不完整，请在电脑上查看］'} : null
  }
  const tail = source.slice(end + close.length).trim()
  const request = displayText(tail.replace(/^## My request(?: for Codex)?:[ \t]*(?:\n|$)/, ''), preview).trim()
  let rows
  try { rows = JSON.parse(source.slice(start + open.length, end)) }
  catch { /* Truncated desktop data must not become a raw JSON bubble. */ }
  if (!Array.isArray(rows) || !rows.length || !rows.every(row =>
    typeof row?.text === 'string' && typeof row.annotation === 'string')) {
    if (!header) return null
    return {text:clip(['［批注无法显示，请在电脑上查看］', request].filter(Boolean).join('\n'))}
  }
  if (preview) return {text:'［' + rows.length + ' 条批注］' + (request || rows[0].annotation)}
  // Reserve room for the comments before spending the message budget on
  // selections. A long first selection should not hide later instructions.
  const annotations = []
  let remaining = 100_000 - request.length
  for (const row of rows) {
    if (remaining <= 0 || annotations.length >= 200) break
    const note = clip(row.annotation.trim(), remaining)
    annotations.push({note})
    remaining -= note.length
  }
  for (const [index, annotation] of annotations.entries()) {
    annotation.quote = clip(rows[index].text.trim(), Math.max(0, remaining))
    remaining -= annotation.quote.length
  }
  const omitted = annotations.length < rows.length ? '［更多批注请在电脑上查看］\n' : ''
  return {text:clip(omitted + request), annotations}
}

function userDisplay(text, hasAttachments = false) {
  return responseAnnotations(text) ?? {text:clip(displayText(text) || (hasAttachments || !text ? '' : '［附件］'))}
}

// Heartbeats are desktop automation envelopes. Extract only the intended
// notification before collecting media or clipping long assistant messages.
function notificationText(text, preview = false) {
  if (!text || !/^\s*<heartbeat>/.test(text)) return text
  const match = /^\s*<heartbeat>\s*<automation_id>[^<]+<\/automation_id>\s*<decision>\s*(NOTIFY|DONT_NOTIFY)\s*<\/decision>\s*(?:<message>([\s\S]*?)<\/message>)?\s*<\/heartbeat>\s*$/.exec(text)
  if (match) return match[1] === 'NOTIFY' ? (match[2] || '').trim() : ''
  // A thread preview or streaming response can end inside a control tag.
  if (preview || (/^\s*<heartbeat>\s*<automation_id>/.test(text) && !text.includes('</heartbeat>'))) return ''
  return text
}
const clean = text => {
  text = notificationText(text, true)
  text = responseAnnotations(text, true)?.text ?? displayText(text, true)
  const answers = replyRows(text)
  // Desktop can truncate a list preview part-way through the JSON envelope.
  if (!answers.length && text?.trimStart().startsWith('<send_user_message_question_reply>')) return '已回答问题'
  return (answers.length ? answers.map(r => r.answer).join(' ') : text ?? '').replace(/\s+/gu, ' ').trim()
}
const clip = (text, limit = 100_000) => text.length > limit ? text.slice(0, limit) + '\n…（请在 ' + hostLabel + ' 查看全文）' : text
const fingerprint = (id, text) => sha(JSON.stringify([id, text]))
const stale = () => new RelayError(409, '这条消息可能已经提交。请刷新核对队列和会话，系统不会重复发送。')
const unavailable = (message = '这轮任务正在电脑端运行，手机无法插入消息。') => Object.assign(new RelayError(409, message), {code:'DIRECT_UNAVAILABLE'})

// A queue fallback is safe only before dispatch, for known availability
// conditions. Authentication, protocol or acknowledgement failures stay errors.
const queueOnly = message => Object.assign(unavailable(message), {queueOnly:true})

function normPath(value) {
  if (!value || typeof value !== 'string') return ''
  let normalized = value.trim()
  if (!normalized) return ''
  if (/^[A-Za-z]:/.test(normalized)) {
    normalized = normalized.replace(/\\+/g, '/')
    if (normalized.length > 3) normalized = normalized.replace(/\/+$/, '')
    else if (normalized.length === 2) normalized += '/'
    return normalized.toLowerCase()
  }
  if (normalized.length > 1) normalized = normalized.replace(/\/+$/, '')
  return normalized
}

function matchProject(thread, projects) {
  if (thread.projectId) {
    const direct = projects.find(p => p.id === thread.projectId)
    if (direct) return direct
  }
  const cwd = normPath(thread.cwd)
  if (!cwd) return null
  let best = null, bestLen = -1
  for (const project of projects) {
    for (const rawRoot of project.roots) {
      const root = normPath(rawRoot)
      if (!root) continue
      const prefix = root.endsWith('/') ? root : root + '/'
      if ((cwd === root || cwd.startsWith(prefix)) && root.length > bestLen) {
        best = project
        bestLen = root.length
      }
    }
  }
  return best
}

function summary(t, projects = null, readState) {
  const canonical = Array.isArray(projects)
  const matched = canonical ? matchProject(t, projects) : null
  return {
    id: t.id, title: (clean(t.name) || clean(t.preview) || '未命名会话').slice(0, 100),
    opening: clean(t.preview).slice(0, 180), preview: '',
    projectId: matched ? matched.id : null,
    project: canonical ? (matched ? matched.name : '') : (basename(t.cwd || '') || '本机'),
    pinned: t.section?.name === 'Pinned',
    ...(readState && readState.firstUnread !== undefined ? { unread: readState.firstUnread !== null } : {}),
    cwd: t.cwd, updatedAt: t.updatedAt,
    status: ['active', 'idle'].includes(t.status?.type) ? t.status.type : 'unknown'
  }
}

// Desktop records asynchronous questions on agent messages and their replies
// as structured user text. Never turn ordinary assistant Markdown into a form.
function replyRows(text) {
  const match = typeof text === 'string' && text.trim().match(/^<send_user_message_question_reply>\s*([\s\S]+?)\s*<\/send_user_message_question_reply>$/)
  if (match) {
    try {
      const rows = JSON.parse(match[1])
      if (Array.isArray(rows) && rows.length && rows.every(row => typeof row?.answer === 'string')) return rows
    } catch { /* Ordinary user text. */ }
  }
  return []
}

function collectReplies(content, replies, queuedItem = null) {
  for (const input of content || []) {
    if (input.type !== 'text') continue
    for (const row of replyRows(input.text)) {
      if (typeof row.questionItemId !== 'string' || typeof row.question !== 'string') continue
      const previous = replies.get(row.questionItemId)
      // A desktop reply can arrive while the phone answer is still waiting.
      // Never silently drop a queued submission, even if the text is identical.
      if (!queuedItem && previous?.queuedItem && previous.title === row.question)
        previous.queuedItem.alsoAnswered = true
      replies.set(row.questionItemId, {title:row.question, answer:row.answer, queuedItem})
      if (queuedItem) queuedItem.isAnswer = true
    }
  }
}

const questionId = (id, index) => JSON.stringify(['request_user_input_async', id, index])
const hiddenMessage = item => item.moderation?.moderated || ['hide','block'].includes(item.moderation?.display?.mode)
function questionGroup(item, replies) {
  if (item.type !== 'agentMessage' || item.delivery !== 'async' || hiddenMessage(item) ||
      typeof item.id !== 'string' || !item.id || !Array.isArray(item.questions) || !item.questions.length ||
      !item.questions.every(q => typeof q?.title === 'string' && q.title.trim() &&
        (q.options == null || (Array.isArray(q.options) && q.options.every(o => typeof o === 'string'))))) return
  return item.questions.map(({title, options}, index) => {
    const reply = replies?.get(questionId(item.id, index))
    if (reply?.title === title) {
      // A submitted answer closes the question for all paired clients. Track
      // desktop delivery separately until the reply appears in the transcript.
      const result = { title, state:'answered' }
      if (reply.syncing) result.delivery = 'syncing'
      if (reply.queuedItem) {
        result.delivery = 'waiting'
        result.answer = clip(reply.answer)
        result.queueId = reply.queuedItem.id
      }
      return result
    }
    return { title, options:options || [], state:replies ? 'pending' : 'history' }
  })
}

function inputText(content, { omitMedia = false, raw = false } = {}) {
  return content.map(i => {
    if (i.type === 'text') {
      const rows = raw ? [] : replyRows(i.text)
      return rows.length ? rows.map(row => row.answer).join('\n') : i.text
    }
    if (i.type === 'skill' || i.type === 'mention') return '@' + i.name
    if (['audio','localAudio'].includes(i.type)) return '［音频］'
    if (omitMedia && (i.type === 'localImage' || i.type === 'image')) return ''
    return '［附件］'
  }).filter(Boolean).join('\n')
}

// List previews must not register local files, decode images or expose tool
// output. The server's thread.preview is usually the opening request.
const previewLine = text => clean(text).replace(/<heartbeat>.*?(?:<\/heartbeat>|$)/gu, '').trim()
function itemPreview(item) {
  if (hiddenMessage(item)) return ''
  if (item.type === 'agentMessage') {
    const questions = questionGroup(item)
    return previewLine(questions ? questions.map(q => q.title).join(' ') : item.text)
  }
  if (item.type === 'userMessage') {
    const content = item.content || []
    return previewLine(inputText(content, {omitMedia:true})) ||
      (content.some(c => c.type === 'image' || c.type === 'localImage') ? '［图片］' : '')
  }
  if (item.type === 'imageGeneration' || (item.type === 'imageView' && item.path)) return '［图片］'
  return ''
}

function latestPreview(items, format) {
  for (let i = items.length - 1; i >= 0; i--) {
    const text = format(items[i])
    if (text) return text.slice(0, 180)
  }
  return ''
}

function messagePreview(message) {
  if (message.role === 'error' || message.text === '［此内容不可显示］') return ''
  if (message.questions?.length) return previewLine(message.questions.map(q => q.title).join(' '))
  const text = previewLine(message.text)
  if (message.annotations?.length)
    return '［' + message.annotations.length + ' 条批注］' + (text || previewLine(message.annotations[0].note))
  if (text || !message.attachments?.length) return text
  return message.attachments.every(a => a.kind === 'image') ? '［图片］' : '［附件］'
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
    this.readBatchActive = false
    this.answering = new Set()
    this.pendingDelivery = new Map()
    this.receivers = new Map()
    this.tasks = new Map()
    this.pastPrompts = new Map()
    this.sending = new Set()
    this.delivered = new Map()
    this.projectsCache = null
    this.previews = new Map()
    this.mediaSecret = randomBytes(32)
    this.media = new Map()
  }
  registerMedia(threadId, key, entry) {
    const id = createHmac('sha256', this.mediaSecret).update(threadId + '\0' + key).digest('hex').slice(0, 24)
    if (this.media.has(id)) this.media.delete(id)
    this.media.set(id, { threadId, ...entry })
    while (this.media.size > maxMediaEntries) {
      const oldest = this.media.keys().next().value
      this.media.delete(oldest)
    }
    return {
      id,
      kind: entry.isImage ? 'image' : 'file',
      name: entry.name,
      mime: entry.mime,
      ...(entry.size != null ? { size: entry.size } : {}),
      ...(entry.previewable ? { previewable: true } : {})
    }
  }
  registerLocalFile(threadId, raw, cwd, hintImage = false) {
    const info = resolveLocalPath(raw, cwd)
    if (!info) {
      const name = guessName(raw)
      const ext = extname(name).toLowerCase()
      return { missing: true, kind: hintImage || imageMimes.has(ext) ? 'image' : 'file', name }
    }
    return this.registerMedia(threadId, 'file:' + info.path, { kind: 'file', ...info })
  }
  formatMessage(thread, turn, i, replies) {
    if (i.type === 'userMessage') {
      if (hiddenMessage(i)) return {id:turn.id+'/'+i.id,role:'user',text:'［此内容不可显示］'}
      const attachments = []
      const content = Array.isArray(i.content) ? i.content : []
      for (const [idx, c] of content.entries()) {
        if (c.type === 'localImage' && c.path) {
          attachments.push(this.registerLocalFile(thread.id, c.path, thread.cwd, true))
        } else if (c.type === 'image' && c.imageRef) {
          const ref = {
            threadId: thread.id,
            turnId: c.imageRef.turnId || turn.id,
            itemId: c.imageRef.itemId || i.id,
            index: c.imageRef.index ?? idx,
            ...(c.imageRef.sourceKey ? { sourceKey: c.imageRef.sourceKey } : {})
          }
          attachments.push(this.registerMedia(thread.id, 'rpc:' + JSON.stringify(ref), {
            kind: 'rpcImage', ref, name: 'image-' + (idx + 1) + '.png', isImage: true, mime: 'image/png'
          }))
        } else if (c.type === 'image' && typeof c.url === 'string' && dataImageRe.test(c.url)) {
          const m = dataImageRe.exec(c.url)
          const ext = m[1] === 'image/jpeg' ? '.jpg' : '.' + m[1].split('/')[1]
          attachments.push(this.registerMedia(thread.id, 'data:' + turn.id + '/' + i.id + '/' + idx, {
            kind: 'dataUrl', url: c.url, name: 'image-' + (idx + 1) + ext, isImage: true, mime: m[1]
          }))
        } else if (c.type === 'mention' && c.path) {
          const resolved = resolveLocalPath(c.path, thread.cwd)
          if (resolved) {
            attachments.push(this.registerMedia(thread.id, 'file:' + resolved.path, { kind: 'file', ...resolved }))
          }
        }
      }
      const original = inputText(content, {omitMedia:attachments.length > 0})
      return {
        id: turn.id + '/' + i.id,
        role: 'user',
        ...userDisplay(original, attachments.length > 0),
        ...(attachments.length ? { attachments } : {})
      }
    }
    if (i.type === 'imageView' && i.path) {
      return {
        id: turn.id + '/' + i.id,
        role: 'assistant',
        text: '',
        attachments: [this.registerLocalFile(thread.id, i.path, thread.cwd, true)]
      }
    }
    if (i.type === 'imageGeneration') {
      let attachment = null
      if (i.savedPath) attachment = this.registerLocalFile(thread.id, i.savedPath, thread.cwd, true)
      else if (typeof i.result === 'string' && i.result) {
        const isData = dataImageRe.test(i.result)
        const url = isData ? i.result : 'data:image/png;base64,' + i.result
        const mime = isData ? dataImageRe.exec(i.result)[1] : 'image/png'
        attachment = this.registerMedia(thread.id, 'gen:' + turn.id + '/' + i.id, {
          kind: 'dataUrl', url, name: 'generated.png', isImage: true, mime
        })
      } else if (i.id) {
        const ref = { threadId: thread.id, turnId: turn.id, itemId: i.id, index: 0 }
        attachment = this.registerMedia(thread.id, 'rpc:' + JSON.stringify(ref), {
          kind: 'rpcImage', ref, name: 'generated.png', isImage: true, mime: 'image/png'
        })
      }
      if (!attachment) return
      return { id: turn.id + '/' + i.id, role: 'assistant', text: '', attachments: [attachment] }
    }
    if (i.type !== 'agentMessage') return
    const questions = questionGroup(i, replies)
    if (questions) return { id:turn.id + '/' + i.id, role:'assistant', text:'', questions }
    if (!i.text) return
    if (hiddenMessage(i)) return { id: turn.id + '/' + i.id, role: 'assistant', text: '［此内容不可显示］' }
    const text = clip(notificationText(i.text))
    if (!text) return
    const media = {}
    for (const { raw, isImageSyntax } of scanMarkdownLinks(text)) {
      if (Object.prototype.hasOwnProperty.call(media, raw)) continue
      media[raw] = this.registerLocalFile(thread.id, raw, thread.cwd, isImageSyntax)
    }
    return {
      id: turn.id + '/' + i.id,
      role: 'assistant',
      text,
      ...(Object.keys(media).length ? { media } : {})
    }
  }
  async readMedia(threadId, mediaId, { preview = false } = {}) {
    await this.lookup(threadId)
    const entry = this.media.get(mediaId)
    if (!entry || entry.threadId !== threadId) {
      throw new RelayError(404, '找不到该文件或图片。')
    }
    if (entry.kind === 'file') {
      let st
      try { st = statSync(entry.path) } catch { throw new RelayError(404, '文件已移除或不可访问。') }
      if (!st.isFile() || st.size > maxMediaBytes || sensitiveFile.test(entry.path)) {
        throw new RelayError(404, '文件已移除或不可访问。')
      }
      const limit = preview ? previewLimit(entry.ext) : maxMediaBytes
      if (preview && (!entry.previewable || st.size > limit)) {
        throw new RelayError(400, '此文件不支持在线预览，请下载查看。')
      }
      const buffer = await readFile(entry.path)
      if (buffer.length > limit) throw new RelayError(400, '文件过大，无法读取。')
      return {
        buffer,
        mime: preview ? 'text/plain; charset=utf-8' : (entry.isImage ? entry.mime : 'application/octet-stream'),
        name: entry.name,
        inline: entry.isImage && !preview
      }
    }
    if (entry.kind === 'rpcImage') {
      const res = await this.rpc.call('thread/images/read', entry.ref)
      const raw = res?.url || res?.result
      if (typeof raw !== 'string' || !raw) throw new RelayError(404, '无法读取该图片。')
      const m = dataImageRe.exec(raw)
      const buffer = Buffer.from(m ? m[2] : raw, 'base64')
      if (!buffer.length || buffer.length > maxMediaBytes) throw new RelayError(404, '图片大小异常。')
      return { buffer, mime: m ? m[1] : entry.mime, name: entry.name, inline: true }
    }
    if (entry.kind === 'dataUrl') {
      const m = dataImageRe.exec(entry.url)
      if (!m) throw new RelayError(404, '图片格式无效。')
      const buffer = Buffer.from(m[2], 'base64')
      return { buffer, mime: m[1], name: entry.name, inline: true }
    }
    throw new RelayError(404, '找不到该文件或图片。')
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
  async fetchProjects() {
    try {
      const projects = []
      let cursor
      do {
        const page = await this.rpc.call('project/list', cursor ? { cursor } : {})
        if (!Array.isArray(page?.data)) return null
        for (const p of page.data) {
          if (typeof p?.id === 'string' && typeof p?.name === 'string') {
            projects.push({
              id: p.id,
              name: p.name,
              roots: Array.isArray(p.roots) ? p.roots.map(r => r?.path).filter(Boolean) : []
            })
          }
        }
        if (!page.nextCursor || page.nextCursor === cursor) break
        cursor = page.nextCursor
      } while (projects.length < 200)
      this.projectsCache = projects
      return projects
    } catch {
      return null
    }
  }
  async latestRow(row, legacy) {
    const page = await this.turns(row.id, undefined, 1)
    const latest = page.data[0]
    const status = phase(latest)
    if (!latest) return {status,preview:''}
    const hidden = new Set((latest.items || []).filter(hiddenMessage).map(item => item.id))
    // An unfinished turn's summary may omit the user's follow-up or an
    // intermediate response. Read a bounded tail, newest first.
    if (status === 'active' || latest.status === 'interrupted' || latest.status === 'failed') {
      if (!legacy) {
        try {
          const {data} = await this.rpc.call('thread/items/list', {
            threadId:row.id, sortDirection:'desc', limit:20, deferImages:true,
            deferOutput:{commandExecution:true,mcpToolCall:true}
          })
          for (const {turnId,item} of data) {
            if (turnId && turnId !== latest.id) continue
            // Moderation may have arrived on only one of the two snapshots.
            if (hiddenMessage(item)) hidden.add(item.id)
            if (hidden.has(item.id)) continue
            if (status !== 'active' && item.type !== 'userMessage' && !item.questions?.length &&
                !latest.items?.some(entry => entry.id === item.id)) continue
            const preview = itemPreview(item)
            if (preview) return {status,preview:preview.slice(0,180)}
          }
        } catch (error) {
          legacy = [-32601,-32602].includes(error.rpcCode)
        }
      }
      if (legacy) await this.restoreInputs(row.id, undefined, page, 1)
    }
    let preview = latestPreview(latest.items || [], item => hidden.has(item.id) ? '' : itemPreview(item))
    if (!preview && page.nextCursor) {
      const previous = await this.turns(row.id, page.nextCursor, 3)
      for (const turn of previous.data) {
        preview = latestPreview(turn.items || [], itemPreview)
        if (preview) break
      }
    }
    return {status,preview}
  }
  list() {
    // A phone commonly opens its event stream and requests the list together.
    return this.listing ??= this.listRows().finally(() => { this.listing = null })
  }
  async listRows() {
    const rawThreads = new Map()
    const reads = new Map()
    let cursor
    do {
      const page = await this.rpc.call('thread/list', { ...query, limit: 100, cursor })
      for (const t of page.data.filter(eligible)) {
        rawThreads.set(t.id, t)
        reads.set(t.id, page.readStates?.[t.id])
      }
      if (page.nextCursor === cursor) break
      cursor = page.nextCursor
    } while (cursor && rawThreads.size < 2000)
    const projects = await this.fetchProjects()
    const result = [...rawThreads.values()].map(t => {
      const state = reads.get(t.id)
      const row = summary(t, projects, state)
      if (row.unread && validReadRevision(state.revision)) row.readRevision = state.revision
      return row
    })
    for (const id of this.previews.keys()) if (!rawThreads.has(id)) this.previews.delete(id)
    // Keep only the short label and phase in memory. Do not fan out a
    // transcript request for every conversation on every refresh.
    const queue = result.values()
    const worker = async () => {
      for (const row of queue) {
        const raw = rawThreads.get(row.id)
        const key = JSON.stringify([raw.updatedAt, raw.status?.type, reads.get(row.id)?.revision])
        let cached = this.previews.get(row.id)
        if (cached?.key !== key || cached.expires <= Date.now()) {
          try {
            const info = await this.latestRow(row, raw.historyMode === 'legacy')
            const changing = info.status === 'active' || raw.status?.type === 'active' ||
              raw.updatedAt * 1000 > Date.now() - 2000
            cached = {...info, key, expires:Date.now() + (changing ? 1000 : 300000)}
            this.previews.set(row.id, cached)
          } catch {
            // One unavailable transcript must not block the other projects.
            if (cached?.key !== key) continue
          }
        }
        row.preview = cached.preview
        if (row.status === 'unknown') row.status = cached.status
      }
    }
    await Promise.all(Array.from({length:4}, worker))
    for (const t of result) if (this.tasks.get(t.id)?.turn) t.status = 'active'
    return {
      threads: result,
      projects: projects ? projects.map(({ id, name }) => ({ id, name })) : null
    }
  }
  async lookup(threadId, metadata) {
    if (!uuid.test(threadId)) throw new RelayError(400, '会话 ID 无效。')
    const page = await this.rpc.call('thread/list', { ...query, limit: 1, includedThreadIds: [threadId] })
    const t = page.data.find(t => t.id === threadId && eligible(t))
    if (!t) throw new RelayError(404, '在当前账号中找不到该会话，可能已归档。')
    const state = page.readStates?.[t.id]
    if (metadata) {
      metadata.legacy = t.historyMode === 'legacy'
      metadata.revision = state?.revision
    }
    return summary(t, this.projectsCache, state)
  }
  async markRead(threadId, revision) {
    if (!validReadRevision(revision)) throw new RelayError(400, '无效的阅读状态。')
    const meta = {}
    const thread = await this.lookup(threadId, meta)
    if (meta.revision !== revision) throw readConflict()
    if (thread.unread !== true) return {unread:false}
    await this.updateReadState(threadId, revision)
    this.emitChange(threadId)
    return {unread:false}
  }
  async updateReadState(threadId, revision) {
    try {
      const { readState } = await this.rpc.call('thread/readState/update', {
        threadId, operation:{type:'read'}, expectedRevision:revision
      })
      if (readState?.firstUnread !== null) throw readConflict()
    } catch (error) {
      if (error.rpcCode === -32600) throw readConflict()
      throw error
    }
  }
  async markAllRead(entries) {
    const invalid = () => new RelayError(400, '无效的阅读状态。')
    if (!Array.isArray(entries) || !entries.length || entries.length > maxReadBatch) throw invalid()
    const unique = new Set()
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 2 ||
          typeof entry.id !== 'string' || !uuid.test(entry.id) || !validReadRevision(entry.revision) ||
          unique.has(entry.id.toLowerCase())) throw invalid()
      unique.add(entry.id.toLowerCase())
    }
    if (this.readBatchActive) throw new RelayError(429, '正在标记已读，请稍后重试。')
    this.readBatchActive = true
    try {
      return await this.applyReadBatch(entries)
    } finally {
      this.readBatchActive = false
    }
  }
  async applyReadBatch(entries) {
    const ids = entries.map(entry => entry.id)
    const states = new Map(), cursors = new Set()
    let cursor, failed = 0
    // Only accept states attached to eligible rows in this account. Older
    // servers may omit readStates or return rows outside includedThreadIds.
    try {
      do {
        const page = await this.rpc.call('thread/list', { ...query, includedThreadIds: ids, limit: ids.length, cursor })
        for (const t of page.data) {
          if (ids.includes(t.id))
            states.set(t.id, !t.archived && eligible(t) ? page.readStates?.[t.id] : undefined)
        }
        cursor = page.nextCursor
        if (!cursor || cursors.has(cursor)) break
        cursors.add(cursor)
      } while (states.size < ids.length && cursors.size < maxReadBatch)
    } catch (error) {
      if (!skipReadError(error)) failed = ids.length - states.size
    }

    const read = new Set(), changed = []
    const update = async ({id, revision}) => {
      const state = states.get(id)
      if (state?.firstUnread === null) return read.add(id)
      if (state?.firstUnread === undefined || state.revision !== revision) return
      try {
        await this.updateReadState(id, revision)
        read.add(id)
        changed.push(id)
      } catch (error) {
        if (!skipReadError(error)) failed++
      }
    }
    for (let i = 0; i < entries.length; i += readConcurrency)
      await Promise.all(entries.slice(i, i + readConcurrency).map(update))
    if (changed.length) this.emitChange(changed)
    return { read: ids.filter(id => read.has(id)), skipped: ids.length - read.size - failed, failed }
  }
  async queue(threadId, replies) {
    const { data } = await this.rpc.call('thread/queue/list', { threadId, limit: 100 })
    return data.map(q => {
      const requestId = q.clientUserMessageId
      const record = this.state.data.receipts[requestId]
      const text = inputText(q.input)
      const ours = record?.threadId === threadId && record.digest === fingerprint(threadId, inputText(q.input, {raw:true}))
      const result = { id: q.id, ...userDisplay(text), canCancel: ours, requestId: ours ? requestId : null }
      if (replies) collectReplies(q.input, replies, result)
      if (ours && result.isAnswer) result.submittedAt = record.time
      return result
    })
  }
  turns(threadId, cursor, limit = 20, itemsView = 'summary') {
    return this.rpc.call('thread/turns/list', {
      threadId, limit, cursor, sortDirection: 'desc', itemsView, deferImages: true
    })
  }
  // Legacy transcripts have no thread/items/list. Limit full reads to the
  // requested page. Only restore user inputs, never intermediate tools or
  // assistant output omitted from summaries. Legacy timestamps may be null.
  async restoreInputs(threadId, cursor, page, limit) {
    if (!page.data.length) return
    let full
    try { full = await this.turns(threadId, cursor, limit, 'full') }
    catch (err) {
      if ([-32601, -32602].includes(err.rpcCode)) return
      throw err
    }
    const byId = new Map(full.data.map(t => [t.id, t.items]))
    for (const turn of page.data) {
      const items = byId.get(turn.id)
      if (!items) continue
      const remaining = new Map(turn.items.map(i => [i.id, i]))
      const merged = []
      for (const item of items) {
        const original = remaining.get(item.id)
        if (original) {
          merged.push(hiddenMessage(item) ? item : original)
          remaining.delete(item.id)
        } else if (item.type === 'userMessage') merged.push(item)
      }
      turn.items = merged.concat([...remaining.values()])
    }
  }
  async recent(threadId) {
    // Summary turns omit intermediate questions and user replies. Read across
    // turn boundaries because Desktop can deliver an answer in the next turn.
    const entries = [], turns = new Set()
    let cursor
    for (let page = 0; page < 3; page++) {
      const { data, nextCursor } = await this.rpc.call('thread/items/list', {
        threadId, cursor, sortDirection:'desc', limit:100, deferImages:true,
        deferOutput:{ commandExecution:true, mcpToolCall:true }
      })
      for (const entry of data) {
        turns.add(entry.turnId)
        const { item } = entry
        if (page === 0 || (item.type === 'agentMessage' && item.questions?.length) ||
            item.type === 'userMessage') entries.push(entry)
      }
      // Only extend the window for long turns. Keep older tool payloads out
      // of the response and cap the work required on each live refresh.
      if (turns.size > 2 || !data.length || !nextCursor || nextCursor === cursor) break
      cursor = nextCursor
    }
    return entries.reverse()
  }
  async detail(threadId, cursor) {
    const meta = {}
    const thread = await this.lookup(threadId, meta)
    if (!cursor && thread.unread && meta.revision) thread.readRevision = meta.revision
    const replies = new Map()
    const limit = meta.legacy ? 5 : 20
    const [page, queued, recent] = await Promise.all([
      this.turns(threadId, cursor, limit), this.queue(threadId, replies),
      cursor || meta.legacy ? [] : this.recent(threadId).catch(error => {
        if ([-32601, -32602].includes(error.rpcCode)) {
          meta.legacy = true
          return []
        }
        throw error
      })
    ])
    if (meta.legacy) await this.restoreInputs(threadId, cursor, page, limit)
    const latest = page.data[0]
    if (!cursor) thread.status = phase(latest)
    const live = new Set()
    const byId = new Map(page.data.map(turn => [turn.id, turn]))
    const touched = new Set()
    for (const { turnId, item } of recent) {
      const turn = byId.get(turnId ?? latest?.id)
      if (!turn) continue
      const reply = item.type === 'userMessage' && !hiddenMessage(item) && item.content?.some(c => replyRows(c.text).length)
      if (reply) collectReplies(item.content, replies)
      if (turn !== latest || thread.status !== 'active') {
        // Summaries omit ordinary turn/steer messages as well as answers.
        if (item.type !== 'userMessage' && !(item.type === 'agentMessage' && item.questions?.length)) {
          // A later moderation decision still applies to an existing summary.
          if (hiddenMessage(item)) {
            const index = turn.items.findIndex(i => i.id === item.id)
            if (index >= 0) turn.items[index] = item
          }
          continue
        }
      }
      const index = turn.items.findIndex(i => i.id === item.id)
      if (index < 0) turn.items.push(item)
      else if ((item.questions?.length || hiddenMessage(item)) && !hiddenMessage(turn.items[index])) turn.items[index] = item
      live.add(turn.id + '/' + item.id)
      touched.add(turn)
    }
    for (const turn of touched) turn.items.sort((a, b) => (a.startedAtMs || 0) - (b.startedAtMs || 0))
    // Include replies present only in the summary, e.g. near a page boundary.
    for (const turn of page.data) {
      for (const item of turn.items) {
        if (item.type === 'userMessage' && !hiddenMessage(item) && !live.has(turn.id + '/' + item.id))
          collectReplies(item.content, replies)
      }
    }
    if (!cursor) this.trackDelivery(threadId, replies)
    const messages = []
    for (const turn of page.data.reverse()) {
      for (const i of turn.items) {
        const m = this.formatMessage(thread, turn, i, live.has(turn.id + '/' + i.id) ? replies : undefined)
        if (m) messages.push({...m,at:i.startedAtMs})
      }
      if (turn.status === 'failed')
        messages.push({ id: turn.id + '/error', role: 'error', text: '本轮任务运行失败，请在 ' + hostLabel + ' 上查看详情。' })
    }
    const task = !cursor && this.tasks.get(threadId)
    if (task?.turn && !task.ended) {
      thread.status = 'active'
      for (const [id, prompt] of task.questions) {
        const item = messages.find(m=>m.id === id)
        const card = {id, role:'assistant', text:'', questions:prompt.questions.map(q=>({...q}))}
        if (item) Object.assign(item,card)
        else messages.push(card)
      }
    }
    // Tool replies are not new Codex turns. Keep a bounded, in-memory display
    // copy, and only delivery metadata in the existing receipt store.
    for (const [requestId,r] of Object.entries(this.state.data.receipts)) {
      if (r.threadId !== threadId || !(r.directTurn || r.question) || !byId.has(r.directTurn || r.nativeTurn)) continue
      if (r.question) {
        const group = messages.find(m=>m.id === r.question)?.questions
        for (const index of r.indexes) {
          const q = group?.[index]
          if (q) group[index] = {title:q.title, state:'answered', delivery:'direct'}
        }
      }
      if (!r.directTurn) continue
      const text = this.delivered.get(requestId)
      if (!text) continue
      const belongs = m=>m.id.startsWith(r.directTurn+'/')
      const next = messages.findIndex(m=>belongs(m) && m.at > r.time)
      const last = messages.findLastIndex(belongs)
      const card = this.pastPrompts.get(requestId)
      const insert = card && !messages.some(m=>m.id === card.id) ? [card] : []
      if (last >= 0 || latest?.id === r.directTurn)
        messages.splice(next >= 0 ? next : last >= 0 ? last+1 : messages.length, 0, ...insert,
          {id:r.directTurn+'/direct-'+requestId,role:'user',text,direct:true,at:r.time})
    }
    if (!cursor) thread.preview = latestPreview(messages, messagePreview)
    const receiver = this.receivers.get(threadId)
    if (!cursor && receiver) receiver.checked = Date.now()
    if (!cursor && receiver && !receiver.offer && (thread.status !== 'active' || latest?.id !== receiver.turnId ||
        (receiver.question && messages.some(m=>m.id===receiver.question && m.questions?.every(q=>q.state==='answered')))))
      receiver.close('closed')
    return { thread, messages:messages.map(({at,...message})=>message), queued,
      directReady:!!task?.turn && !task.ended || !!receiver && !receiver.offer && this.receivers.has(threadId),
      notice:task?.notice, nextCursor: page.nextCursor ?? null }
  }
  // One verified local reader, tied to the same running task. Until it
  // acknowledges receipt the phone must not claim successful delivery.
  async waitDirect(threadId, signal, timeout = 120000) {
    if (this.tasks.has(threadId)) return {status:'closed'}
    const page = await this.detail(threadId)
    if (signal.aborted || page.thread.status !== 'active') return {status:'closed'}
    const latest = (await this.turns(threadId, null, 1)).data[0]
    if (phase(latest) !== 'active' || signal.aborted) return {status:'closed'}
    const question = page.messages.findLast(m=>m.id.startsWith(latest.id+'/') && m.questions?.some(q=>q.state==='pending'))?.id
    if (this.tasks.has(threadId)) return {status:'closed'}
    if (this.receivers.has(threadId)) throw new RelayError(409,'该会话已在等待手机消息。')
    if (this.receivers.size >= 6) throw new RelayError(429,'等待手机消息的会话过多。')
    return new Promise(resolve => {
      const cancel = () => receiver.close('closed')
      const receiver = {turnId:latest.id, question, checked:Date.now(), resolve, close:status=>{
        if (this.receivers.get(threadId) !== receiver) return
        this.receivers.delete(threadId)
        clearTimeout(receiver.timer)
        clearInterval(receiver.watch)
        signal.removeEventListener('abort',cancel)
        if (receiver.offer) receiver.offer.reject(stale())
        resolve({status})
        this.emitChange(threadId)
      }}
      receiver.timer = setTimeout(()=>receiver.close('timeout'),timeout).unref()
      // With a phone open, SSE already refreshes the question. If it goes
      // away, still stop waiting when a desktop answer has arrived.
      if (question) receiver.watch = setInterval(async () => {
        if (receiver.offer || receiver.checking || Date.now()-receiver.checked < 2500) return
        receiver.checking = true
        try { await this.detail(threadId) } catch { /* bounded by the reader timeout */ }
        finally { receiver.checking = false }
      },3000).unref()
      this.receivers.set(threadId,receiver)
      signal.addEventListener('abort',cancel,{once:true})
      this.emitChange(threadId)
    })
  }
  async direct(threadId, requestId, text, digest, question) {
    const receiver = this.receivers.get(threadId)
    if (!receiver || receiver.offer) throw queueOnly()
    const latest = (await this.turns(threadId, null, 1)).data[0]
    if (this.receivers.get(threadId) !== receiver || receiver.offer) throw unavailable()
    if (latest?.id !== receiver.turnId || phase(latest) !== 'active') {
      receiver.close('closed')
      throw unavailable()
    }
    if (question && !question.id.startsWith(latest.id+'/')) throw unavailable()
    if (this.state.data.receipts[requestId]) throw stale()
    const ticket = randomUUID()
    const content = question ? {answers:question.rows.map(({question,answer})=>({question,answer}))} : {text}
    return new Promise((resolve,reject)=>{
      const record = {threadId,digest,time:Date.now(),pendingDirect:true}
      this.state.data.receipts[requestId] = record
      try { this.state.save() } catch (error) {
        delete this.state.data.receipts[requestId]
        return reject(error)
      }
      receiver.offer = {ticket,requestId,resolve,reject,record,question,
        text:question ? content.answers.map(a=>a.answer).join('\n') : text}
      clearTimeout(receiver.timer)
      receiver.timer = setTimeout(()=>receiver.close('timeout'),10000).unref()
      receiver.resolve({status:'offered',ticket,content})
    })
  }
  acknowledgeDirect(threadId,ticket) {
    const receiver = this.receivers.get(threadId)
    const offer = receiver?.offer
    if (!offer || offer.ticket !== ticket) throw stale()
    const {record,requestId,question,text} = offer
    const completed = {threadId,time:record.time,digest:record.digest,directTurn:receiver.turnId}
    if (question) Object.assign(completed,{question:question.id,indexes:question.indexes})
    this.state.data.receipts[requestId] = completed
    try { this.state.save() } catch (error) {
      this.state.data.receipts[requestId] = record
      receiver.close('closed')
      throw error
    }
    this.rememberDirect(requestId,text)
    receiver.offer = null
    receiver.close('delivered')
    offer.resolve({ok:true,direct:true,queued:false})
    return {ok:true}
  }
  // A live writer belongs to exactly one phone-started turn. Reading a
  // desktop turn does not confer ownership, even if its history looks idle.
  releaseTask(task) {
    if (this.tasks.get(task.id) !== task) return
    this.tasks.delete(task.id)
    task.questions.clear()
    task.writer?.close()
    this.emitChange(task.id)
  }
  writerEvent(task, msg, reply) {
    const {method,params:p} = msg
    if (this.tasks.get(task.id) !== task || p?.threadId !== task.id) return false
    if (method === 'turn/started' && task.starting && p.turn?.id) task.turn = p.turn.id
    if (method === 'thread/closed' || (method === 'turn/completed' && p.turn?.id === task.turn)) {
      task.ended = true
      if (!task.submitting) this.releaseTask(task)
      return
    }
    if (method === 'relay/unsupported') {
      task.notice = '当前操作需要桌面端支持，Relay 不会批准命令或文件操作。'
    } else if (method === 'serverRequest/resolved') {
      for (const [key,value] of task.questions) {
        if (value.requestId === p.requestId) task.questions.delete(key)
      }
    } else if (method === 'item/tool/requestUserInput' && reply) {
      const qs = p.questions
      if (!task.turn || p.turnId !== task.turn || !p.itemId || typeof p.itemId !== 'string' ||
          !Array.isArray(qs) || !qs.length || qs.length > 40 || task.questions.size >= 20 ||
          !qs.every(q=>q && typeof q.id === 'string' && q.id && !q.isSecret &&
            typeof q.question === 'string' && q.question.trim() && (q.options == null ||
              (Array.isArray(q.options) && q.options.every(o=>typeof o?.label === 'string')))) ||
          new Set(qs.map(q=>q.id)).size !== qs.length) return false
      const key = task.turn + '/' + p.itemId
      if (task.questions.has(key) || key.length > 512) return false
      const questions = qs.map(q=>({title:q.question,options:q.options?.map(o=>o.label) || [],state:'pending'}))
      task.questions.set(key,{questions, ids:qs.map(q=>q.id), requestId:msg.id, reply})
    } else if (method !== 'turn/started' && method !== 'item/completed') return
    this.emitChange(task.id)
    return true
  }
  async acquireTask(threadId) {
    const [page,queue] = await Promise.all([this.turns(threadId,null,1), this.queue(threadId)])
    const before = page.data[0]
    if (phase(before) !== 'idle') throw queueOnly()
    if (queue.length) throw queueOnly('已有消息在等待桌面接收，无法越过它们。')
    if (this.tasks.size >= 4) throw queueOnly('正在运行的手机任务较多。')
    const task = {id:threadId,questions:new Map(),starting:true,submitting:true}
    this.tasks.set(threadId,task)
    try {
      task.writer = this.rpc.openWriter(threadId,(msg,reply)=>this.writerEvent(task,msg,reply),
        ()=>this.releaseTask(task))
      const {thread} = await task.writer.resume()
      if (thread?.id !== threadId || !eligible(thread) || thread.status?.type !== 'idle')
        throw unavailable('原会话当前无法接续。')
      const [latest,waiting] = await Promise.all([task.writer.latest(),this.queue(threadId)])
      if (latest.data[0]?.id !== before.id || phase(latest.data[0]) !== 'idle' || waiting.length)
        throw unavailable('会话状态已变化，请刷新。')
      return task
    } catch (error) {
      this.releaseTask(task)
      if (error.code === 'DIRECT_UNAVAILABLE') throw error
      if (error.writerBusy) throw queueOnly('电脑仍占用此会话，暂时无法直达。')
      throw unavailable('Codex 没能恢复原会话，请检查电脑端的登录和项目状态。')
    }
  }
  async checkPendingAnswer(threadId, question) {
    const {messages} = await this.detail(threadId)
    const group = messages.find(m=>m.id === question.id)?.questions
    if (!group || !question.indexes.every((index,i)=>group[index]?.state === 'pending' &&
        group[index].title === question.rows[i].question)) throw new RelayError(409,'问题已处理，请刷新会话。')
  }
  async sendNative(threadId, requestId, text, digest, question) {
    if (this.sending.has(threadId)) throw new RelayError(409,'上一条消息正在提交，请稍后重试。')
    this.sending.add(threadId)
    const receipts = this.state.data.receipts
    let task = this.tasks.get(threadId)
    const starting = !task
    const input = [{type:'text',text,text_elements:[]}]
    try {
      if (starting) {
        if (question?.native) throw new RelayError(409,'这道题已关闭。')
        task = await this.acquireTask(threadId)
      }
      if (task.ended || this.tasks.get(threadId) !== task || (!starting && !task.turn)) throw unavailable()
      if (question && starting) await this.checkPendingAnswer(threadId,question)
      else if (question && !question.id.startsWith(task.turn+'/')) throw unavailable('该问题属于另一轮任务。')
      const prompt = question && task.questions.get(question.id)
      if (question?.native && (!prompt || prompt !== question.native))
        throw new RelayError(409,'问题已处理或已过期。')
      if (receipts[requestId]) throw stale()
      const record = {threadId,digest,time:Date.now(),pendingDirect:true}
      receipts[requestId] = record
      try { this.state.save() } catch (e) { delete receipts[requestId]; throw e }
      task.submitting = true
      let turnId
      try {
        if (prompt) {
          const answers = Object.fromEntries(prompt.ids.map((id,i)=>[id,{answers:[question.rows[i].answer]}]))
          await prompt.reply(answers)
          task.questions.delete(question.id)
          turnId = task.turn
        } else if (starting) {
          const result = await task.writer.start(requestId,input)
          turnId = result.turn?.id
          if (result.turn?.status && result.turn.status !== 'inProgress') task.ended = true
        } else {
          const result = await task.writer.steer(task.turn,requestId,input)
          turnId = result.turnId
        }
        if (!turnId || (task.turn && turnId !== task.turn)) throw stale()
      } catch (err) {
        // A definite protocol rejection is safe to retry. A lost acknowledgement
        // must never result in a second start, steer, or automatic queue write.
        if ([-32600,-32601,-32602].includes(err.rpcCode)) {
          delete receipts[requestId]
          this.state.save()
          throw unavailable('Codex 已拒绝本次投递，请刷新后重试。')
        }
        throw stale()
      }
      task.turn = turnId
      task.starting = false
      delete record.pendingDirect
      record.nativeTurn = turnId
      if (question) {
        Object.assign(record,{question:question.id,indexes:question.indexes})
        if (prompt) {
          record.directTurn = turnId
          this.pastPrompts.set(requestId,{id:question.id,role:'assistant',text:'',at:record.time,
            questions:prompt.questions.map(q=>({title:q.title,state:'answered',delivery:'direct'}))})
          this.rememberDirect(requestId,question.rows.map(row=>row.answer).join('\n'))
        }
      }
      this.state.save()
      this.emitChange(threadId)
      return {ok:true,direct:true,queued:false,started:starting}
    } finally {
      if (task) {
        task.submitting = false
        if (task.ended || (starting && !task.turn)) this.releaseTask(task)
      }
      this.sending.delete(threadId)
    }
  }
  rememberDirect(requestId,text) {
    this.delivered.set(requestId,text)
    if (this.delivered.size > 128) {
      const oldest = this.delivered.keys().next().value
      this.pastPrompts.delete(oldest)
      this.delivered.delete(oldest)
    }
  }
  // Desktop can dequeue an answer a little before it writes the user message.
  // Keep the form closed across that gap. Never persist answer text in Relay.
  trackDelivery(threadId, replies) {
    const now = Date.now()
    for (const [key, entry] of this.pendingDelivery) {
      if (entry.until <= now) this.pendingDelivery.delete(key)
      else if (entry.threadId === threadId && !replies.has(entry.id))
        replies.set(entry.id, {title:entry.title, syncing:true})
    }
    for (const [id, reply] of replies) {
      const key = threadId + '/' + id
      if (reply.queuedItem?.canCancel) {
        this.pendingDelivery.set(key, {threadId, id, title:reply.title, queueId:reply.queuedItem.id, until:now+20000})
      } else if (!reply.syncing) this.pendingDelivery.delete(key)
    }
  }
  async answer(threadId, { messageId, answers, requestId, mode }) {
    if (typeof messageId !== 'string' || !messageId || messageId.length > 512 || !Array.isArray(answers) ||
        !answers.length || typeof requestId !== 'string' || !uuid.test(requestId))
      throw new RelayError(400, '请检查问题和回答。')
    const key = threadId + '/' + messageId
    const changed = () => new RelayError(409, '问题已处理或已不在最近消息中，请刷新会话。')
    if (this.answering.has(key)) throw changed()
    this.answering.add(key)
    try {
      // Re-read the authorized thread. The phone supplies answers only, never
      // the question titles, tool call identifiers, approvals or RPC methods.
      const native = this.tasks.get(threadId)?.questions.get(messageId)
      if (native && mode === 'queue') throw new RelayError(409,'此题仅可直接回复当前任务。')
      const { messages } = await this.detail(threadId)
      const group = messages.find(m => m.id === messageId)?.questions
      if (!group || group.length !== answers.length) throw changed()
      const itemId = messageId.slice(messageId.indexOf('/') + 1)
      const rows = [], indexes = []
      for (const [index, q] of group.entries()) {
        const answer = answers[index]
        if (q.state !== 'pending') {
          if (answer !== null) throw changed()
          continue
        }
        if (typeof answer !== 'string' || !answer.trim()) throw new RelayError(400, '请回答所有待处理的问题。')
        indexes.push(index)
        rows.push({questionItemId:questionId(itemId, index), question:q.title, answer:answer.trim()})
      }
      if (!rows.length) throw changed()
      const body = JSON.stringify(rows).replaceAll('<','\\u003c')
      const text = '<send_user_message_question_reply>\n' + body + '\n</send_user_message_question_reply>'
      if (text.length > 16000) throw new RelayError(400, '回答太长，请精简后再提交。')
      const result = await this.send(threadId, {text, requestId, mode}, {id:messageId,rows,indexes,native})
      return { ...result, state:'answered' }
    } finally { this.answering.delete(key) }
  }
  async send(threadId, { text, requestId, mode }, question = null) {
    if (typeof text !== 'string' || !text.trim() || text.length > 16000 ||
        typeof requestId !== 'string' || !uuid.test(requestId))
      throw new RelayError(400, '请输入 1 至 16000 个字符，或刷新页面后再试。')
    await this.lookup(threadId)
    const receipts = this.state.data.receipts
    const digest = fingerprint(threadId, text)
    const existing = receipts[requestId]
    if (existing) {
      if (existing.digest !== digest) throw new RelayError(409, '请求编号冲突，请重新编辑。')
      if (existing.pendingDirect) throw stale()
      if (existing.directTurn || existing.nativeTurn) return {ok:true,direct:true,queued:false}
      const queued = (await this.queue(threadId)).some(q => q.requestId === requestId)
      if (!queued && !existing.submissionId) {
        const { data } = await this.turns(threadId)
        if (!data.some(t => t.items.some(i => i.type === 'userMessage' && i.clientId === requestId))) throw stale()
      }
      return { ok: true, queued }
    }
    if (mode !== 'queue') {
      try {
        if (this.receivers.has(threadId) || !this.rpc.openWriter)
          return await this.direct(threadId,requestId,text,digest,question)
        return await this.sendNative(threadId,requestId,text,digest,question)
      } catch (error) {
        if (mode !== 'auto' || !error.queueOnly || question?.native) throw error
        // The desktop may have answered while we were trying to resume.
        if (question) await this.checkPendingAnswer(threadId,question)
        // Re-check account and receipt with the same immutable request ID.
        return this.send(threadId, {text,requestId,mode:'queue'}, question)
      }
    }
    if (this.sending.has(threadId)) throw new RelayError(409,'上一条消息正在提交，请稍后重试。')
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
    this.scheduleOpen(threadId, !!question)
    this.emitChange(threadId)
    return { ok: true, queued: true }
  }
  scheduleOpen(threadId, isAnswer = false, attempt = 0) {
    // An active turn can outlast the first check. Recheck pending answers
    // for up to five minutes and wake an idle desktop at most once.
    if (this.timers.has(threadId)) {
      if (!isAnswer || attempt) return
      clearTimeout(this.timers.get(threadId))
    }
    const timer = setTimeout(async () => {
      this.timers.delete(threadId)
      try {
        await this.lookup(threadId)
        const [queue, page] = await Promise.all([this.queue(threadId, new Map()), this.turns(threadId, null, 1)])
        if (!queue.some(q => q.canCancel)) return
        if (phase(page.data[0]) !== 'active') await this.open(threadId, true)
        else if (attempt < 20 && queue.some(q => q.canCancel && q.isAnswer))
          this.scheduleOpen(threadId, true, attempt + 1)
      } catch { /* the queue stays in Codex, visible in Relay */ }
    }, attempt ? 15_000 : 800)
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
    for (const [key, entry] of this.pendingDelivery) {
      if (entry.threadId === threadId && entry.queueId === id) this.pendingDelivery.delete(key)
    }
    this.emitChange(threadId)
    return { ok: true }
  }
}
