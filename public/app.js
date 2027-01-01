'use strict'

const $ = id => document.getElementById(id)
const phone = matchMedia('(max-width: 759px)')
const tokenKey = 'relay.token'
const stale = Symbol('session changed')
let generation = 0, token = '', host = '电脑', hostLabel = '电脑', allowPin = false, session = null, current = null
let stream = null
let toastTimer
const copyTimers = new WeakMap()

function applyHostLabels() {
  if ($('splash-text')) $('splash-text').textContent = '正在连接 ' + hostLabel + '…'
  if ($('pair-title')) $('pair-title').textContent = '连接到 ' + hostLabel
  if ($('open-mac')) {
    const label = '在 ' + hostLabel + ' 上打开'
    $('open-mac').title = label
    $('open-mac').setAttribute('aria-label', label)
  }
  if ($('logout-note')) {
    $('logout-note').textContent = '置顶和草稿只保存在当前入口。解除配对会同时撤销共用此授权的入口，' + hostLabel + ' 上的会话不受影响。'
  }
  if ($('manual')) $('manual').hidden = !allowPin
  if ($('code')) $('code').required = allowPin
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

function icon(id) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  svg.classList.add('icon')
  svg.setAttribute('aria-hidden', 'true')
  use.setAttribute('href', '#' + id)
  svg.append(use)
  return svg
}

function button(label, action, className) {
  const node = el('button', className, label)
  node.type = 'button'
  node.onclick = action
  return node
}

function toast(text) {
  $('toast').textContent = text
  $('toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { $('toast').hidden = true }, 2400)
}

function warning(id, error, retry) {
  const node = $(id)
  node.hidden = !error
  node.replaceChildren()
  if (error) node.append(el('span', '', error.message), button('重试', retry))
}

function setConnStatus(mode) {
  const settings = $('settings')
  if (settings) {
    settings.classList.toggle('polling', mode === 'polling')
    settings.classList.toggle('disconnected', mode === 'offline')
  }
  const dot = $('conn-dot')
  const label = $('conn-status')
  if (dot) {
    dot.classList.toggle('polling', mode === 'polling')
    dot.classList.toggle('offline', mode === 'offline')
  }
  if (label) {
    label.textContent = mode === 'live' ? '实时推送已连接' : mode === 'polling' ? '轮询同步中' : '网络已断开'
  }
}

// In-page confirmation sheet avoids jarring native confirm() popups in iOS PWAs.
function confirmAction({ title = '确认操作', message, confirmLabel = '确认', cancelLabel = '取消', danger = false }) {
  const dialog = $('confirm-dialog')
  if (!dialog || typeof dialog.showModal !== 'function') {
    return Promise.resolve(confirm(message))
  }
  $('confirm-cancel').textContent = cancelLabel
  $('confirm-title').textContent = title
  $('confirm-message').textContent = message
  const ok = $('confirm-ok')
  ok.textContent = confirmLabel
  ok.classList.toggle('danger', danger)
  return new Promise(resolve => {
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      dialog.onclose = null
      dialog.oncancel = null
      $('confirm-cancel').onclick = null
      ok.onclick = null
      if (dialog.open) dialog.close()
      resolve(result)
    }
    $('confirm-cancel').onclick = () => finish(false)
    ok.onclick = () => finish(true)
    dialog.oncancel = () => finish(false)
    dialog.onclose = () => finish(false)
    dialog.showModal()
    $('confirm-cancel').focus()
  })
}

for (const id of ['options', 'confirm-dialog', 'lightbox', 'file-viewer']) {
  const dialog = $(id)
  if (dialog) {
    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close()
    })
    dialog.addEventListener('close', () => scheduleRead(current))
  }
}
if ($('lightbox-close')) $('lightbox-close').onclick = () => $('lightbox').close()
if ($('viewer-close')) $('viewer-close').onclick = () => $('file-viewer').close()
$('file-viewer').onclose = () => {
  if (!$('file-viewer').open) resetFileViewer()
}

const blobCache = new Map()
function clearBlobCache() {
  for (const entry of blobCache.values()) {
    try { if (typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(entry.url) } catch {}
  }
  blobCache.clear()
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

function fileExtension(name) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || ''))
  return m ? m[1].toUpperCase() : 'FILE'
}

async function fetchMediaBlob(threadId, mediaId, preview = false, signal) {
  const key = mediaId + (preview ? ':p' : '')
  if (!preview && blobCache.has(key)) return blobCache.get(key)
  const url = '/api/threads/' + encodeURIComponent(threadId) + '/media/' + encodeURIComponent(mediaId) + (preview ? '?preview=1' : '')
  const res = await fetch(url, {
    headers: token ? { Authorization: 'Bearer ' + token } : {},
    cache: 'no-store', redirect: 'error', credentials: 'omit', signal
  })
  if (signal?.aborted) throw stale
  if (res.status === 401) {
    showPair('配对已失效，请重新配对。')
    throw stale
  }
  if (!res.ok) throw new Error('无法加载文件。')
  const blob = await res.blob()
  if (preview) return { blob, text: await blob.text() }
  const objectUrl = URL.createObjectURL(blob)
  const entry = { url: objectUrl, mime: blob.type || 'application/octet-stream' }
  blobCache.set(key, entry)
  return entry
}

async function downloadMedia(threadId, item) {
  try {
    const entry = await fetchMediaBlob(threadId, item.id, false)
    const a = el('a')
    a.setAttribute('href', entry.url)
    a.setAttribute('download', item.name || 'file')
    document.body.append(a)
    a.click()
    a.remove()
  } catch (err) {
    if (err !== stale) toast(err.message || '下载失败')
  }
}

function openLightbox(threadId, item, url, caption) {
  const dialog = $('lightbox')
  if (!dialog) return
  $('lightbox-img').src = url
  $('lightbox-img').alt = caption || item.name || ''
  $('lightbox-caption').textContent = caption || item.name || ''
  $('lightbox-download').onclick = () => downloadMedia(threadId, item)
  dialog.showModal()
}

let fileView = null

function resetFileViewer() {
  fileView?.abort()
  fileView = null
  $('viewer-page').replaceChildren()
  $('viewer-page').hidden = $('viewer-toggle').hidden = true
  $('viewer-content').hidden = $('viewer-copy').hidden = false
  $('viewer-title').textContent = $('viewer-content').textContent = ''
  $('viewer-copy').onclick = $('viewer-toggle').onclick = $('viewer-download').onclick = null
}

function renderWebPage(text, signal) {
  const page = $('viewer-page')
  const source = $('viewer-content')
  const toggle = $('viewer-toggle')
  const frame = el('iframe')
  frame.title = $('viewer-title').textContent
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.src = '/html-preview'

  // The shell has its own CSP. Only its opaque, current frame may receive
  // the file, once, via a private port. No Relay credentials enter the frame.
  function stopWaiting() {
    clearTimeout(timer)
    window.removeEventListener('message', ready)
    signal.removeEventListener('abort', stopWaiting)
  }
  function ready(event) {
    if (!event.source || event.source !== frame.contentWindow || event.origin !== 'null' ||
        event.data !== 'relay:html-preview' || event.ports?.length !== 1 || !$('file-viewer').open) return
    stopWaiting()
    event.ports[0].postMessage(text)
    event.ports[0].close()
    source.textContent = text
    toggle.hidden = false
    toggle.onclick = () => showPage(page.hidden)
    showPage(true)
  }
  function showPage(rendered) {
    page.hidden = !rendered
    source.hidden = $('viewer-copy').hidden = rendered
    toggle.textContent = rendered ? '源码' : '网页'
  }
  const timer = setTimeout(() => {
    stopWaiting()
    page.replaceChildren()
    source.textContent = '网页加载失败，以下是文件源码。\n\n' + text
    $('viewer-copy').hidden = false
  }, 12000)
  signal.addEventListener('abort', stopWaiting, { once: true })
  window.addEventListener('message', ready)
  page.replaceChildren(frame)
}

async function openFileViewer(threadId, item, displayName) {
  const dialog = $('file-viewer')
  resetFileViewer()
  fileView = new AbortController()
  const { signal } = fileView
  const html = /\.html?$/i.test(item.name)
  dialog.classList.toggle('web-view', html)
  $('viewer-title').textContent = displayName || item.name || '文件预览'
  $('viewer-content').textContent = '正在加载…'
  $('viewer-content').scrollTop = $('viewer-content').scrollLeft = 0
  $('viewer-download').onclick = () => downloadMedia(threadId, item)
  $('viewer-copy').hidden = true
  dialog.showModal()
  try {
    const { text } = await fetchMediaBlob(threadId, item.id, true, signal)
    if (signal.aborted || !dialog.open) return
    $('viewer-copy').onclick = () => copy(text, $('viewer-copy'))
    if (html) return renderWebPage(text, signal)
    $('viewer-content').textContent = text
    $('viewer-copy').hidden = false
  } catch (err) {
    if (!signal.aborted && err !== stale) $('viewer-content').textContent = '无法预览此文件，请尝试下载查看。'
  }
}

function renderMissingChip(label, isImage) {
  const node = el('span', 'media-missing')
  node.append(icon('file'), el('span', 'truncate', (label || (isImage ? '图片' : '附件')) + '（不可访问）'))
  return node
}

function renderImageAttachment(threadId, item, alt) {
  if ((!alt || alt === item?.name) && /^codex-clipboard-[0-9a-f-]{36}\.\w+$/i.test(item?.name)) alt = '截图'
  if (!item || item.missing || !item.id) return renderMissingChip(alt || item?.name || '图片', true)
  const btn = el('button', 'media-image is-loading')
  btn.type = 'button'
  btn.setAttribute('aria-label', '查看图片 ' + (alt || item.name || ''))
  const img = el('img')
  img.alt = alt || item.name || ''
  img.loading = 'lazy'
  btn.append(img)
  const label = alt && alt !== item.name ? alt : (item.name || '')
  if (label || item.size) {
    const cap = el('span', 'media-caption truncate', [label, formatSize(item.size)].filter(Boolean).join(' · '))
    btn.append(cap)
  }
  btn.onclick = () => {
    if (img.src) openLightbox(threadId, item, img.src, label || item.name)
  }
  if (threadId && typeof fetch === 'function' && typeof URL?.createObjectURL === 'function') {
    fetchMediaBlob(threadId, item.id, false).then(entry => {
      img.src = entry.url
      btn.classList.remove('is-loading')
    }).catch(() => {
      btn.classList.remove('is-loading')
      btn.replaceChildren(renderMissingChip(label || item.name || '图片', true))
      btn.onclick = null
    })
  }
  return btn
}

function renderFileCard(threadId, item, displayLabel) {
  const name = displayLabel || item?.name || '文件'
  const card = el('div', 'file-card')
  const badge = el('span', 'file-ext', fileExtension(item?.name || name))
  const info = el('span', 'file-info')
  info.append(el('span', 'file-name truncate', name))
  const metaParts = []
  if (item?.size != null) metaParts.push(formatSize(item.size))
  if (item?.missing) metaParts.push('当前电脑无法访问此文件')
  if (metaParts.length) info.append(el('span', 'file-meta', metaParts.join(' · ')))
  if (item?.id && !item.missing && item.previewable) {
    const open = button('', () => openFileViewer(threadId, item, name), 'file-open')
    open.append(badge, info, el('span', 'file-btn secondary', '预览'))
    card.append(open)
  } else {
    card.append(badge, info)
  }
  if (!item?.missing && item?.id) {
    card.append(button('下载', () => downloadMedia(threadId, item), 'file-btn'))
  }
  return card
}

function renderFileChip(threadId, item, label) {
  const name = label || item?.name || '文件'
  if (!item || item.missing || !item.id) {
    return renderMissingChip(name, item?.kind === 'image')
  }
  const chip = el('button', 'file-chip')
  chip.type = 'button'
  chip.append(icon('file'), el('span', 'truncate', name))
  chip.onclick = () => {
    if (item.kind === 'image') {
      fetchMediaBlob(threadId, item.id, false).then(entry => openLightbox(threadId, item, entry.url, name)).catch(() => toast('无法加载图片'))
    } else if (item.previewable) {
      openFileViewer(threadId, item, name)
    } else {
      downloadMedia(threadId, item)
    }
  }
  return chip
}

function flashCopied(btn) {
  if (!btn) return
  const use = btn.querySelector?.('use')
  if (use) use.setAttribute('href', '#check')
  btn.classList?.add('copied')
  clearTimeout(copyTimers.get(btn))
  const timer = setTimeout(() => {
    if (use) use.setAttribute('href', '#copy')
    btn.classList?.remove('copied')
  }, 1500)
  copyTimers.set(btn, timer)
}

// Never interpret messages, paths or code as HTML.
async function copy(text, btn) {
  let ok = false
  try {
    await navigator.clipboard.writeText(text)
    ok = true
  } catch {
    const field = el('textarea')
    field.readOnly = true
    field.value = text
    document.body.append(field)
    field.select()
    try { ok = document.execCommand('copy') }
    catch { ok = false }
    field.remove()
  }
  if (ok) {
    flashCopied(btn)
    toast('已复制')
  } else {
    toast('请长按选取文字复制')
  }
}

function copyButton(text, label = '复制消息') {
  const node = button('', () => copy(text, node), 'copy')
  node.setAttribute('aria-label', label)
  node.append(icon('copy'))
  return node
}

function safeHref(raw) {
  try {
    const url = new URL(raw)
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href
  } catch {}
  return null
}

// Accept wrapped destinations and local paths with spaces for display only.
// A link can open a local file only when the server supplied its media ID.
const markdownLink = /(!?)\[([^\]\n]*)\]\([\s\u200b]*(<[^>\n]+>|(?:[A-Za-z]:[\\/]|\/|file:\/\/)(?:[^()\r\n]|\([^()\r\n]*\))+|[^()\s\u200b]+)[\s\u200b]*\)/
const localTarget = /^(?:[a-z]:[\\/]|\/(?!\/)|file:\/\/|\.{1,2}\/)/i
function linkInfo(match, media) {
  const raw = match[3].replace(/^<(.+)>$/, '$1').replace(/[\s\u200b]+$/, '')
  let item = media && Object.prototype.hasOwnProperty.call(media, raw) ? media[raw] : null
  if (!item && localTarget.test(raw)) {
    const image = match[1] || /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(raw)
    item = {missing:true, kind:image ? 'image' : 'file', name:raw.split(/[\\/]/).pop()}
  }
  let label = match[2]
  if (item && (!label || localTarget.test(label))) label = item.name
  return {raw, item, label}
}

function imageGroup(text, ctx) {
  if (!text.includes('](')) return
  const images = []
  let last = 0
  for (const match of text.matchAll(new RegExp(markdownLink.source, 'g'))) {
    if (!/^[\s·•、|,，]*$/.test(text.slice(last,match.index))) return
    const {item, label} = linkInfo(match,ctx.media)
    if (item?.kind !== 'image') return
    images.push({item,label})
    last = match.index + match[0].length
  }
  if (images.length < 2 || text.slice(last).trim()) return
  const grid = el('div','image-grid')
  for (const {item,label} of images) grid.append(renderImageAttachment(ctx.threadId,item,label))
  return grid
}

function appendFormattedSegment(parent, text, ctx = {}) {
  const { threadId = '', media = null } = ctx
  const emphasis = /\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\*([^*\n]+)\*/
  const pattern = new RegExp(markdownLink.source + '|' + emphasis.source, 'g')
  let last = 0, match
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) parent.append(text.slice(last, match.index))
    if (match[2] !== undefined) {
      const isImg = match[1] === '!'
      const {raw,item,label} = linkInfo(match,media)
      if (item) {
        if (item.kind === 'image' && isImg) parent.append(renderImageAttachment(threadId, item, label))
        else parent.append(renderFileChip(threadId, item, label))
      } else {
        const href = safeHref(raw)
        if (href) {
          const link = el('a', 'md-link', match[2])
          link.setAttribute('href', href)
          link.setAttribute('target', '_blank')
          link.setAttribute('rel', 'noopener noreferrer')
          parent.append(link)
        } else {
          parent.append(match[0])
        }
      }
    } else {
      const formatted = el(match[4] ? 'strong' : match[5] ? 'del' : 'em')
      const content = match[4] || match[5] || match[6]
      if (content.includes('](')) appendFormattedSegment(formatted, content, ctx)
      else formatted.append(content)
      parent.append(formatted)
    }
    last = pattern.lastIndex
  }
  if (last < text.length) parent.append(text.slice(last))
}

function renderInline(parent, text, ctx) {
  const parts = text.split(/(`[^`\n]+`)/g)
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (!part) continue
    if (i % 2 === 1) parent.append(el('code', '', part.slice(1, -1)))
    else appendFormattedSegment(parent, part, ctx)
  }
}

function splitTableRow(line) {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
  return trimmed.split('|').map(cell => cell.trim())
}

const isTableSeparator = line => /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(line) && line.includes('-')
const isFenceOpen = line => /^ {0,3}(`{3,})(.*)$/.exec(line)
const isHeading = line => /^ {0,3}(#{1,6})\s+(.+?)\s*#*$/.exec(line)
const isHr = line => /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)
const isQuote = line => /^ {0,3}>\s?(.*)$/.test(line)
const isUl = line => /^ {0,3}[-*+]\s+(.*)$/.exec(line)
const isOl = line => /^ {0,3}\d+[.)]\s+(.*)$/.exec(line)

function isStandaloneMedia(line) {
  const trimmed = line.trim()
  const match = markdownLink.exec(trimmed)
  return match && match[0] === trimmed ? match : null
}

function richText(text, ctx = {}) {
  const { threadId = '', media = null } = ctx
  const body = el('div', 'body')
  const lines = String(text ?? '').split(/\r?\n/)
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }
    const standaloneMatch = isStandaloneMedia(line)
    if (standaloneMatch) {
      const {item,label} = linkInfo(standaloneMatch,media)
      if (item) {
        if (item.kind === 'image') body.append(renderImageAttachment(threadId, item, label))
        else body.append(renderFileCard(threadId, item, label))
        i++
        continue
      }
    }
    const fence = isFenceOpen(line)
    if (fence) {
      const marker = fence[1]
      const language = fence[2].trim().slice(0, 60)
      const codeLines = []
      const closeRe = new RegExp('^ {0,3}`{' + marker.length + ',}\\s*$')
      i++
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      const source = codeLines.join('\n')
      const block = el('div', 'code')
      const bar = el('div', 'code-bar', language || '代码')
      bar.append(copyButton(source, '复制代码'))
      block.append(bar, el('pre', '', source))
      body.append(block)
      continue
    }
    const heading = isHeading(line)
    if (heading) {
      const level = heading[1].length
      const tag = 'h' + Math.min(level + 2, 6)
      const cls = 'md-h' + Math.min(level, 4)
      const h = el(tag, cls)
      renderInline(h, heading[2], ctx)
      body.append(h)
      i++
      continue
    }
    if (isHr(line)) {
      body.append(el('hr', 'md-hr'))
      i++
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line)
      const wrap = el('div', 'table-wrap')
      const table = el('table', 'md-table')
      const thead = el('thead')
      const headRow = el('tr')
      for (const cell of headers) {
        const th = el('th')
        renderInline(th, cell, ctx)
        headRow.append(th)
      }
      thead.append(headRow)
      table.append(thead)
      const tbody = el('tbody')
      i += 2
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitTableRow(lines[i])
        const tr = el('tr')
        for (let c = 0; c < headers.length; c++) {
          const td = el('td')
          renderInline(td, cells[c] ?? '', ctx)
          tr.append(td)
        }
        tbody.append(tr)
        i++
      }
      table.append(tbody)
      wrap.append(table)
      body.append(wrap)
      continue
    }
    if (isQuote(line)) {
      const quoteLines = []
      while (i < lines.length) {
        const m = /^ {0,3}>\s?(.*)$/.exec(lines[i])
        if (!m) break
        quoteLines.push(m[1])
        i++
      }
      const quote = el('blockquote', 'md-quote')
      for (let q = 0; q < quoteLines.length; q++) {
        if (q > 0) quote.append(el('br'))
        renderInline(quote, quoteLines[q], ctx)
      }
      body.append(quote)
      continue
    }
    const ulMatch = isUl(line)
    if (ulMatch) {
      const ul = el('ul', 'md-list')
      while (i < lines.length) {
        const m = isUl(lines[i])
        if (!m) break
        const li = el('li')
        renderInline(li, m[1], ctx)
        ul.append(li)
        i++
      }
      body.append(ul)
      continue
    }
    const olMatch = isOl(line)
    if (olMatch) {
      const ol = el('ol', 'md-list')
      while (i < lines.length) {
        const m = isOl(lines[i])
        if (!m) break
        const li = el('li')
        renderInline(li, m[1], ctx)
        ol.append(li)
        i++
      }
      body.append(ol)
      continue
    }
    const paraLines = []
    while (i < lines.length && lines[i].trim()) {
      const nextLine = lines[i]
      if (paraLines.length && (isFenceOpen(nextLine) || isHeading(nextLine) || isHr(nextLine) ||
          isQuote(nextLine) || isUl(nextLine) || isOl(nextLine) ||
          (isStandaloneMedia(nextLine) && media) ||
          (nextLine.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])))) {
        break
      }
      paraLines.push(nextLine)
      i++
    }
    const paragraph = paraLines.join('\n')
    const grid = imageGroup(paragraph,ctx)
    if (grid) {
      body.append(grid)
      continue
    }
    const p = el('p', 'text')
    renderInline(p, paragraph, ctx)
    body.append(p)
  }
  return body
}

function renderAttachments(threadId, attachments) {
  const wrap = el('div', 'attachments')
  for (const att of attachments) {
    if (att.kind === 'image') wrap.append(renderImageAttachment(threadId, att, att.name))
    else wrap.append(renderFileCard(threadId, att, att.name))
  }
  return wrap
}

// One request, one id. The server decides whether delivery must be queued.
async function submitMessage(view, action, body) {
  if (typeof view.directReady !== 'boolean') throw new Error('请先更新电脑上的 Relay，再刷新手机页面。')
  return api(view.path + '/' + action, {...body, mode:'auto'})
}

function questionCard(item) {
  const view = current
  const card = el('form', 'question-card')
  const fields = []
  const send = button('提交回答', null, 'answer-send')
  send.type = 'submit'
  const notice = el('span', 'answer-notice')
  notice.setAttribute('role','status')
  const key = view.draftKey + ':answer:' + item.id
  const saved = read(key, null)
  let busy = false, retry = saved?.retry
  function remember() {
    const drafts = fields.map(f => f && {choice:f.choice, text:f.input.value})
    save(key, {drafts, retry})
  }
  function answers() {
    return fields.map(field => field ? [field.choice, field.input.value.trim()].filter(Boolean).join('\n') : null)
  }
  function update() {
    send.disabled = busy || answers().some(value => value === '')
  }
  for (const [index, q] of item.questions.entries()) {
    const section = el('fieldset')
    const caption = { pending:'待回答', queued:'已回答', answered:'已回答', history:'历史提问' }[q.state]
    const label = item.questions.length > 1 ? caption + ' · ' + (index+1) + '/' + item.questions.length : caption
    section.append(el('legend','question-label',label), el('p','question-title',q.title))
    card.append(section)
    if (q.state !== 'pending') {
      if (q.delivery === 'waiting') {
        const reply = el('div','submitted-answer')
        reply.append(icon('check'),el('span','',q.answer))
        section.append(reply)
      }
      if (q.delivery === 'syncing') section.append(el('p','answer-notice','正在同步会话记录…'))
      fields.push(null)
      continue
    }
    const input = el('textarea')
    input.rows = 2
    input.maxLength = 16000
    input.setAttribute('aria-label',q.title)
    const draft = saved?.drafts?.[index]
    if (typeof draft?.text === 'string') input.value = draft.text
    const field = {input, choice:q.options?.includes(draft?.choice) ? draft.choice : ''}
    fields.push(field)
    const options = []
    function mark() {
      for (const option of options) option.setAttribute('aria-pressed',String(option.value === field.choice))
      input.placeholder = field.choice ? '补充说明（选填）' : options.length ? '或输入其他回答…' : '输入回答…'
      update()
    }
    for (const value of q.options) {
      const option = button('', () => {
        field.choice = field.choice === value ? '' : value
        remember()
        mark()
      }, 'answer-option')
      option.value = value
      option.append(el('span','',value), icon('check'))
      options.push(option)
      section.append(option)
    }
    const custom = el('div','answer-custom')
    const mic = button('', () => dictate(input,mic), 'tool mic')
    voiceLabel(mic, false)
    input.oninput = () => { remember(); update() }
    custom.append(input,mic)
    section.append(custom)
    mark()
  }
  if (fields.some(Boolean)) {
    card.classList.add('pending')
    const actions = el('div','answer-actions')
    actions.append(notice,send)
    card.append(actions)
    update()
    card.onsubmit = async event => {
      event.preventDefault()
      if (view !== current || busy || send.disabled || !card.isConnected) return
      if (voice) return toast('请先结束语音输入')
      const values = answers()
      const signature = JSON.stringify(values)
      if (retry?.signature !== signature) retry = {signature,requestId:crypto.randomUUID()}
      remember()
      busy = true
      update()
      for (const section of card.querySelectorAll('fieldset')) section.disabled = true
      notice.textContent = '正在提交…'
      try {
        const result = await submitMessage(view, 'answer',
          {messageId:item.id, answers:values, requestId:retry.requestId})
        save(key, null)
        if (view !== current) return
        notice.textContent = result.started ? '已回答，Codex 开始处理' : result.direct ? '已直达当前任务' : '已回答'
        if (!result.queued) toast(notice.textContent)
        send.hidden = true
      } catch (error) {
        if (view !== current || error === stale) return
        busy = false
        for (const section of card.querySelectorAll('fieldset')) section.disabled = false
        notice.textContent = error.message
        update()
      }
      if (view === current) refreshThread(true)
    }
  } else if (saved && item.questions.every(q => q.state === 'answered')) save(key, null)
  return card
}

function userBubble({text, annotations}) {
  const body = el('div', 'body')
  if (annotations?.length) {
    body.append(el('div', 'annotation-count', annotations.length + ' 条批注'))
    for (const {quote, note} of annotations) {
      const row = el('div', 'annotation')
      const original = el('blockquote', '', quote)
      if (quote.length > 60 || quote.split('\n', 3).length > 2) {
        const details = el('details')
        const summary = el('summary')
        const chars = Array.from(quote.replace(/\s+/gu, ' '))
        const short = chars.length > 50 ? chars.slice(0, 50).join('') + '…' : chars.join('')
        summary.append(el('span', 'excerpt', short), el('span', 'expand', '展开原文'), el('span', 'collapse', '收起原文'))
        // Re-evaluate the scroll position before the resize observer can
        // treat an expanded quote as new content and jump to its end.
        summary.onclick = () => requestAnimationFrame(() => log.onscroll())
        details.append(summary, original)
        row.append(details)
      } else if (quote) row.append(original)
      row.append(el('p', '', note))
      body.append(row)
    }
    if (text) body.append(el('p', 'annotation-request', text))
  } else body.textContent = text
  return body
}

function message(item, threadId = '') {
  const node = el('article', 'message ' + item.role)
  const hasAttachments = Array.isArray(item.attachments) && item.attachments.length > 0
  if (item.role === 'assistant') {
    const sender = el('div', 'sender')
    const logo = el('img')
    logo.src = '/icon.svg'
    logo.alt = ''
    sender.append(logo, 'Codex')
    if (item.text) sender.append(copyButton(item.text))
    node.append(sender)
    if (item.questions?.length) node.append(questionCard(item))
    if (item.text) node.append(richText(item.text, { threadId, media: item.media || null }))
    if (hasAttachments) node.append(renderAttachments(threadId, item.attachments))
  } else {
    if (hasAttachments) node.append(renderAttachments(threadId, item.attachments))
    if (item.text || item.annotations?.length) {
      const parts = (item.annotations || []).map(({quote, note}) =>
        [quote && '原文：' + quote, '批注：' + note].filter(Boolean).join('\n'))
      if (item.text) parts.push(item.text)
      node.append(userBubble(item), copyButton(parts.join('\n\n')))
    }
  }
  return node
}

function skeletonList() {
  const wrap = el('div', 'skeleton-list')
  wrap.setAttribute('aria-label', '正在加载会话…')
  for (let i = 0; i < 5; i++) {
    const row = el('div', 'skeleton-row')
    row.append(el('div', 'skeleton-line w-70'), el('div', 'skeleton-line w-90'), el('div', 'skeleton-line w-40'))
    wrap.append(row)
  }
  return wrap
}

function skeletonChat() {
  const wrap = el('div', 'skeleton-chat')
  wrap.setAttribute('aria-label', '正在加载消息…')
  wrap.append(
    el('div', 'skeleton-bubble right'),
    el('div', 'skeleton-bubble tall'),
    el('div', 'skeleton-bubble')
  )
  return wrap
}

// Pairing state is scoped to this HTTPS origin, including its port.
function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback }
  catch { return fallback }
}

function save(key, value) {
  try {
    if (value == null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    toast('无法保存数据，请检查浏览器的储存空间')
    return false
  }
}

async function api(path, body) {
  const epoch = generation
  const headers = { Accept: 'application/json' }
  if (token) headers.Authorization = 'Bearer ' + token
  const timeout = new AbortController()
  const credentials = path === 'home/prepare' || path === 'home/claim' ? 'same-origin' : 'omit'
  const request = { headers, cache: 'no-store', redirect: 'error', credentials, signal: timeout.signal }
  if (body) {
    headers['X-Relay'] = '1'
    headers['Content-Type'] = 'application/json'
    request.method = 'POST'
    request.body = JSON.stringify(body)
  }
  const timer = setTimeout(() => timeout.abort(), 35000)
  let response, data
  try {
    response = await fetch('/api/' + path, request)
    if (response.status !== 401 || path === 'pair') data = await response.json()
  } catch {
    if (generation !== epoch) throw stale
    throw new Error('无法连接 ' + hostLabel + '，请检查 Tailscale 和 Relay 是否在线。')
  } finally {
    clearTimeout(timer)
  }
  if (generation !== epoch) throw stale
  if (response.status === 401 && path !== 'pair') {
    showPair('配对已失效，请重新配对。')
    throw stale
  }
  if (!response.ok) throw Object.assign(new Error(data.error || '操作失败，请稍后重试。'), {code:data.code})
  return data
}

function showPair(error = '') {
  generation++
  stopStream()
  // Revocation and expiry must clear local content just like explicit logout.
  const prefix = session?.prefix || 'relay:' + host + ':'
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key)
  } catch { toast('无法清除此设备上的数据，请在浏览器设置中清除网站数据') }
  session = current = null
  save(tokenKey, null)
  save('relay.host', null)
  token = ''
  applyHostLabels()
  $('options').close()
  if ($('confirm-dialog')?.open) $('confirm-dialog').close()
  if ($('lightbox')?.open) $('lightbox').close()
  clearBlobCache()
  $('app').hidden = $('splash').hidden = true
  $('welcome').hidden = $('pair').hidden = false
  $('pair-host').textContent = host
  $('pair-error').textContent = error
  $('pair-error').hidden = !error
  $('query').value = $('draft').value = ''
  if ($('clear-query')) $('clear-query').hidden = true
  if ($('code')) $('code').value = ''
  if ($('connect')) $('connect').disabled = true
  $('threads').replaceChildren()
  $('projects').replaceChildren(new Option('全部项目', ''))
  $('projects').onchange()
  closeThread()
  warning('chat-error')
  warning('list-error')
  $('title').title = $('project').title = ''
  document.title = 'CodexRelay · 配对'
  if ($('manual')) $('manual').open = false
  let saved
  try { saved = JSON.parse(sessionStorage.getItem('relay.request')) } catch {}
  if (saved?.key && saved.number && saved.expires > Date.now()) awaitingMac(saved)
  else clearRequest()
}

const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches
const appleMobile = () => /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

// WebKit copies the ticket only when installing a new web app. Never
// replace a saved token or disturb a pending manual pairing request.
async function claimHome() {
  if (token || !standalone() || !appleMobile()) return null
  try {
    const pending = JSON.parse(sessionStorage.getItem('relay.request'))
    if (pending?.key && pending.expires > Date.now()) return null
    // Do not spend the one-time ticket when this web app cannot save a key.
    localStorage.setItem('relay.home.check', '1')
    localStorage.removeItem('relay.home.check')
    return (await api('home/claim', {standalone:true})).token
  } catch (err) {
    if (err === stale) throw err
    return null
  }
}

async function prepareHome(linked) {
  const help = $('home-help')
  if (linked) {
    help.textContent = '浏览器和主屏幕共用同一条配对。'
    return
  }
  if (standalone() || !appleMobile()) return
  help.textContent = '正在准备主屏幕配对…'
  try {
    const result = await api('home/prepare', {})
    if (result.homeLinked) return prepareHome(true)
    if (result.ready) {
      help.textContent = 'iOS 17.2 及以上可在 Safari 分享菜单中选择「添加到主屏幕」。请在刷新或配对后 10 分钟内添加并首次打开图标，以沿用本次配对。'
      return
    }
  } catch (err) { if (err === stale) return }
  help.textContent = '未能准备主屏幕配对。请刷新页面后再添加，或从图标打开后单独配对。'
}

let waiting = null, checkTimer
function clearRequest(message) {
  clearTimeout(checkTimer)
  waiting = null
  try { sessionStorage.removeItem('relay.request') } catch {}
  $('pair-number').textContent = $('pair-status').textContent = ''
  $('pending').hidden = true
  $('pair-choices').hidden = false
  $('request').disabled = $('cancel-request').disabled = false
  if (message) {
    $('pair-error').hidden = false
    $('pair-error').textContent = message
  }
}
function paired(key, linked = false) {
  if (!key || !save(tokenKey, key)) throw new Error('请允许此网站保存数据后重新配对。')
  clearRequest()
  token = key
  if ($('code')) $('code').value = ''
  start(linked)
}
function awaitingMac(ticket) {
  waiting = ticket
  try { sessionStorage.setItem('relay.request', JSON.stringify(ticket)) } catch {}
  $('pair-choices').hidden = $('pair-error').hidden = true
  $('pending').hidden = false
  $('pair-number').textContent = ticket.number.slice(0, 3) + ' ' + ticket.number.slice(3)
  $('pair-status').textContent = '正在等待 ' + hostLabel + ' 确认…'
  checkPair(ticket)
}
async function checkPair(ticket) {
  if (waiting !== ticket || ticket.checking) return
  clearTimeout(checkTimer)
  ticket.checking = true
  try {
    const result = await api('pair/check', { key: ticket.key })
    if (waiting !== ticket) return
    if (result.status === 'approved') {
      try { paired(ticket.key) }
      catch (err) { clearRequest(err.message) }
      return
    }
    if (result.status !== 'pending') return clearRequest('配对请求已关闭或过期，可以重新申请。')
    const remaining = Math.max(0, Math.ceil((result.expires - Date.now()) / 1000))
    $('pair-status').textContent = '等待 ' + hostLabel + ' 确认 · 剩余 ' + remaining + ' 秒'
  } catch (err) {
    if (waiting !== ticket || err === stale) return
    $('pair-status').textContent = '连接中断，正在重试…'
  } finally {
    ticket.checking = false
    if (waiting === ticket && !document.hidden)
      checkTimer = setTimeout(() => checkPair(ticket), 1500)
  }
}
$('request').onclick = async () => {
  $('pair-error').hidden = true
  $('request').disabled = true
  if (allowPin) $('connect').disabled = $('code').disabled = true
  try {
    awaitingMac(await api('pair/request', { standalone: standalone() }))
  } catch (err) {
    if (err !== stale) clearRequest(err.message)
  } finally {
    if (allowPin) {
      $('code').disabled = false
      $('connect').disabled = $('code').value.length !== 8
    }
  }
}
$('cancel-request').onclick = async () => {
  const ticket = waiting
  if (!ticket) return
  waiting = null
  $('cancel-request').disabled = true
  try {
    await api('pair/cancel', { key: ticket.key })
    clearRequest()
  } catch (err) {
    if (err !== stale) {
      $('cancel-request').disabled = false
      awaitingMac(ticket)
      $('pair-status').textContent = '取消失败，请检查网络后重试。'
    }
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && waiting) checkPair(waiting)
})

if ($('code')) {
  $('code').oninput = () => {
    const input = $('code')
    input.value = input.value.replace(/\D/g, '').slice(0, 8)
    $('connect').disabled = input.value.length !== 8
    $('pair-error').hidden = true
  }
}

$('pair').onsubmit = async event => {
  event.preventDefault()
  if (!allowPin || waiting || !$('connect') || $('connect').disabled) return
  $('request').disabled = $('connect').disabled = $('code').disabled = true
  $('connect').textContent = '正在配对…'
  try {
    const result = await api('pair', { code: $('code').value, standalone: standalone() })
    paired(result.token)
  } catch (error) {
    if (error === stale) return
    $('pair-error').hidden = false
    $('pair-error').textContent = error.message
    $('code').value = ''
  } finally {
    $('request').disabled = $('code').disabled = false
    $('connect').textContent = '配对'
  }
}

$('settings').onclick = () => $('options').showModal()
$('done').onclick = () => $('options').close()
if ($('reconnect-btn')) {
  $('reconnect-btn').onclick = () => {
    $('options').close()
    toast('正在重新连接…')
    refreshList(true)
    refreshThread(true)
    startStream(2000)
  }
}
$('logout').onclick = async () => {
  const ok = await confirmAction({
    title: '解除配对？',
    message: '共用此配对的浏览器和主屏幕将同时失去访问权限。将清除此处的草稿、发送记录和置顶，' + hostLabel + ' 上的会话及排队消息将保留。',
    confirmLabel: '解除配对',
    danger: true
  })
  if (!ok) return
  $('logout').disabled = true
  try {
    await api('logout', {})
    history.replaceState(null, '', '/')
    showPair()
  } catch (error) {
    if (error !== stale) {
      $('options').close()
      toast(error.message)
    }
  } finally { $('logout').disabled = false }
}

async function boot() {
  token = read(tokenKey, '')
  host = read('relay.host', '电脑')
  applyHostLabels()
  if ($('splash-actions')) {
    $('splash-actions').hidden = true
    $('splash-actions').replaceChildren()
  }
  try {
    const res = await api('session')
    $('relay-version').textContent = res.version ? 'v' + res.version : ''
    host = res.host || '电脑'
    hostLabel = res.hostLabel || '电脑'
    allowPin = res.allowPin === true
    applyHostLabels()
    if (res.authenticated && token) return start(res.homeLinked)
    const key = await claimHome()
    if (key) return paired(key, true)
    showPair(token ? '配对已失效，请重新配对。' : '')
  } catch (error) {
    if (error === stale) return
    if ($('splash-text')) $('splash-text').textContent = error.message
    if ($('splash-actions')) {
      $('splash-actions').replaceChildren(button('重新连接', boot, 'primary'))
      $('splash-actions').hidden = false
    }
  }
}

function start(linked = false) {
  generation++
  save('relay.host', host)
  const prefix = 'relay:' + host + ':'
  session = {
    prefix,
    pins: new Set(read(prefix + 'pins', [])),
    unpinned: new Set(read(prefix + 'unpinned', [])),
    collapsed: new Set(read(prefix + 'collapsed', [])),
    expandedProjects: new Set(),
    threads: [],
    unreadOnly: false,
    projectsMeta: null,
    rows: new Map(),
    sections: new Map(),
    labels: new Map(),
    outbox: new Map(),
    pending: new Set(),
    initial: true
  }
  $('app').hidden = false
  $('welcome').hidden = true
  $('host').textContent = $('device').textContent = host
  $('count').textContent = ''
  warning('list-error')
  setConnStatus(navigator.onLine === false ? 'offline' : 'polling')
  $('threads').replaceChildren(skeletonList())
  route()
  refreshList()
  startStream()
  prepareHome(linked)
}

// Reuse stable rows and messages across polls. This keeps focus, text selections,
// horizontal code scrolling and in-progress reading positions where possible.
function reconcile(container, nodes) {
  let next = container.firstElementChild
  for (const node of nodes) {
    if (node === next) next = next.nextElementSibling
    else container.insertBefore(node, next)
  }
  while (next) {
    const old = next
    next = next.nextElementSibling
    old.remove()
  }
}

const PROJECT_PREVIEW_LIMIT = 5
const PINNED_GROUP_KEY = '__pinned__'
const UNASSIGNED_GROUP_KEY = '__unassigned__'

function isPinned(thread, pins = new Set(), unpinned = new Set()) {
  if (!thread) return false
  return pins.has(thread.id) || (thread.pinned === true && !unpinned.has(thread.id))
}

function projectKey(cwd) {
  if (!cwd || typeof cwd !== 'string') return ''
  let normalized = cwd.trim()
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

function shortProjectPath(cwd, project) {
  if (!cwd) return project
  const parts = cwd.split(/[\\/]/).filter(Boolean)
  if (parts.length >= 2) return parts.slice(-2).join('/')
  return cwd
}

function formatTime(seconds) {
  const date = new Date(seconds * 1000)
  const today = new Date()
  const hm = date.toTimeString().slice(0, 5)
  if (today.toDateString() === date.toDateString()) return hm
  today.setDate(today.getDate() - 1)
  if (today.toDateString() === date.toDateString()) return '昨天 ' + hm
  const year = date.getFullYear() === new Date().getFullYear() ? '' : date.getFullYear() + '/'
  return year + (date.getMonth() + 1) + '/' + date.getDate()
}

function buildGroups(threads, { pins = new Set(), unpinned = new Set(), query = '', filter = '', projectsMeta = null } = {}) {
  const q = String(query).toLowerCase().trim()
  const canonical = Array.isArray(projectsMeta)
  const filterKey = !canonical && filter ? projectKey(filter) : ''
  const filterProjectId = canonical && filter.startsWith('project:') ? filter.slice(8) : ''
  const filterUnassigned = canonical && filter === UNASSIGNED_GROUP_KEY
  const pinned = []
  const unassigned = []
  const projectMap = new Map()
  let total = 0

  if (canonical) {
    for (const p of projectsMeta) {
      projectMap.set(p.id, {
        key: 'project:' + p.id,
        id: p.id,
        name: p.name,
        cwd: '',
        threads: [],
        latestUpdatedAt: 0,
        hasActive: false
      })
    }
  }

  for (const thread of threads) {
    if (canonical) {
      if (filterUnassigned && thread.projectId) continue
      if (filterProjectId && thread.projectId !== filterProjectId) continue
    } else {
      const key = projectKey(thread.cwd)
      if (filterKey && key !== filterKey) continue
    }
    if (q && ![thread.title, thread.project, thread.preview, thread.opening, thread.cwd].join('\n').toLowerCase().includes(q)) continue
    total++
    if (isPinned(thread, pins, unpinned)) {
      pinned.push(thread)
      continue
    }
    if (canonical) {
      if (!thread.projectId || !projectMap.has(thread.projectId)) {
        unassigned.push(thread)
        continue
      }
      const group = projectMap.get(thread.projectId)
      group.threads.push(thread)
      if ((thread.updatedAt || 0) > group.latestUpdatedAt) group.latestUpdatedAt = thread.updatedAt || 0
      if (thread.status === 'active') group.hasActive = true
      continue
    }
    const key = projectKey(thread.cwd)
    let group = projectMap.get(key)
    if (!group) {
      group = {
        key,
        name: thread.project || '本机',
        cwd: thread.cwd || '',
        threads: [],
        latestUpdatedAt: thread.updatedAt || 0,
        hasActive: false
      }
      projectMap.set(key, group)
    }
    group.threads.push(thread)
    if ((thread.updatedAt || 0) > group.latestUpdatedAt) group.latestUpdatedAt = thread.updatedAt || 0
    if (thread.status === 'active') group.hasActive = true
  }

  pinned.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  unassigned.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  let projects
  if (canonical) {
    projects = [...projectMap.values()].filter(g => g.threads.length > 0)
    for (const g of projects) {
      g.threads.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    }
  } else {
    projects = [...projectMap.values()]
    const nameCounts = new Map()
    for (const g of projects) nameCounts.set(g.name, (nameCounts.get(g.name) || 0) + 1)
    for (const g of projects) {
      g.threads.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      if ((nameCounts.get(g.name) || 0) > 1 && g.cwd) g.name = shortProjectPath(g.cwd, g.name)
    }
    projects.sort((a, b) => {
      if (b.latestUpdatedAt !== a.latestUpdatedAt) return b.latestUpdatedAt - a.latestUpdatedAt
      return a.name.localeCompare(b.name, 'zh-CN')
    })
  }

  return { total, pinned, projects, unassigned, canonical }
}

function toggleGroup(key) {
  if (!session) return
  if (session.collapsed.has(key)) session.collapsed.delete(key)
  else session.collapsed.add(key)
  save(session.prefix + 'collapsed', session.collapsed.size ? [...session.collapsed] : null)
  renderList()
}

function togglePin(id) {
  if (!session || !id) return
  const thread = session.threads.find(t => t.id === id)
  const currentlyPinned = isPinned(thread || { id, pinned: false }, session.pins, session.unpinned)
  if (currentlyPinned) {
    session.pins.delete(id)
    if (thread?.pinned) session.unpinned.add(id)
  } else {
    session.unpinned.delete(id)
    if (!thread?.pinned) session.pins.add(id)
  }
  const ok1 = save(session.prefix + 'pins', session.pins.size ? [...session.pins] : null)
  const ok2 = save(session.prefix + 'unpinned', session.unpinned.size ? [...session.unpinned] : null)
  if (ok1 && ok2) toast(currentlyPinned ? '已取消置顶' : '已置顶')
  if (current?.id === id) updateHeader()
  renderList()
}

function localStatus(id) {
  const queue = session.outbox.get(id)
  if (queue?.length) return queue.some(item => !session.pending.has(item.requestId)) ? '待确认' : '发送中'
  return read(session.prefix + 'draft:' + id, '') ? '草稿' : ''
}

function ensureSection(key, label, { kind = 'project', count = 0, unread = 0, active = false, collapsed = false, cwd = '' } = {}) {
  const signature = JSON.stringify([kind, label, count, unread, active, cwd])
  let cached = session.sections.get(key)
  if (!cached) {
    const cls = kind === 'pinned' ? 'is-pinned' : kind === 'unassigned' ? 'is-unassigned' : 'is-project'
    const iconName = kind === 'pinned' ? 'pin' : kind === 'unassigned' ? 'mac' : 'folder'
    const card = el('section', 'group-card ' + cls)
    const header = el('button', 'group-header')
    header.type = 'button'
    header.onclick = () => toggleGroup(key)
    const badge = el('span', 'group-badge')
    badge.append(icon(iconName))
    const nameEl = el('span', 'group-name truncate', label)
    const activeDot = el('span', 'group-active')
    activeDot.setAttribute('aria-label', '有进行中的会话')
    const unreadEl = el('span', 'group-unread')
    const countEl = el('span', 'group-count', String(count))
    const chevron = icon('down')
    chevron.classList.add('group-chevron')
    header.append(badge, nameEl, activeDot, unreadEl, countEl, chevron)
    const body = el('div', 'group-body')
    card.append(header, body)
    cached = { signature: '', card, header, nameEl, activeDot, unreadEl, countEl, body }
    session.sections.set(key, cached)
  }
  if (cached.signature !== signature) {
    cached.signature = signature
    cached.nameEl.textContent = label
    cached.header.title = cwd || label
    cached.activeDot.hidden = !active
    cached.unreadEl.hidden = !unread
    cached.unreadEl.textContent = unread + ' 未读'
    cached.countEl.textContent = String(count)
  }
  cached.card.classList.toggle('is-collapsed', collapsed)
  cached.header.setAttribute('aria-expanded', String(!collapsed))
  cached.body.hidden = collapsed
  return cached
}

function rowFor(thread, time, { showProject = false, pinned = false } = {}) {
  const { id, title, project, preview, status } = thread
  const local = localStatus(id)
  const showMeta = showProject || !!local || status === 'active'
  const signature = JSON.stringify([title, project, preview, time, status, local, showProject, pinned, thread.unread])
  let cached = session.rows.get(id)
  if (cached?.signature !== signature) {
    const wrap = el('div', 'row-item' + (pinned ? ' is-pinned' : ''))
    const row = button('', () => {
      if (id === current?.id) {
        current.passive = false
        scheduleRead(current)
        return
      }
      history.pushState({ relay: !current }, '', '#/' + encodeURIComponent(id))
      openThread(id)
    }, 'row')
    const top = el('span', 'row-top')
    if (thread.unread) {
      const dot = el('span', 'unread-dot')
      dot.setAttribute('role', 'img')
      dot.setAttribute('aria-label', '有未读消息')
      top.append(dot)
      wrap.classList.add('is-unread')
    }
    top.append(el('span', 'truncate', title), el('time', '', time))
    row.append(top)
    if (preview) row.append(el('span', 'preview truncate', preview))
    if (showMeta) {
      const meta = el('span', 'meta')
      if (showProject) meta.append(icon('folder'), el('span', 'truncate', project))
      else meta.append(el('span', 'meta-spacer'))
      if (local) meta.append(el('span', 'local', local))
      if (status === 'active') meta.append(el('span', 'running', '进行中'))
      row.append(meta)
    }
    const pinBtn = button('', event => {
      event.stopPropagation()
      togglePin(id)
    }, 'row-pin')
    pinBtn.setAttribute('aria-pressed', String(pinned))
    pinBtn.setAttribute('aria-label', pinned ? '取消置顶' : '置顶会话')
    pinBtn.append(icon('pin'))
    wrap.append(row, pinBtn)
    cached = { signature, wrap, row }
    session.rows.set(id, cached)
  }
  const active = id === current?.id
  cached.wrap.classList.toggle('active', active)
  if (active) cached.row.setAttribute('aria-current', 'true')
  else cached.row.removeAttribute('aria-current')
  return cached.wrap
}

function renderSection(nodes, key, label, items, { kind = 'project', cwd = '', forceExpand = false, showProject = false, pinned = false } = {}) {
  const collapsed = !forceExpand && session.collapsed.has(key)
  const section = ensureSection(key, label, {
    kind,
    count: items.length,
    unread: items.filter(t => t.unread).length,
    active: items.some(t => t.status === 'active'),
    collapsed,
    cwd
  })
  if (!collapsed) {
    const rowNodes = []
    if (kind === 'pinned') {
      for (const thread of items) {
        rowNodes.push(rowFor(thread, formatTime(thread.updatedAt), { showProject: !!thread.project, pinned: true }))
      }
    } else {
      const activeIdx = current ? items.findIndex(t => t.id === current.id) : -1
      const showAll = forceExpand || session.expandedProjects.has(key) ||
        items.length <= PROJECT_PREVIEW_LIMIT || activeIdx >= PROJECT_PREVIEW_LIMIT
      const visible = showAll ? items : items.slice(0, PROJECT_PREVIEW_LIMIT)
      for (const thread of visible) {
        rowNodes.push(rowFor(thread, formatTime(thread.updatedAt), { showProject, pinned }))
      }
      if (!showAll) {
        const more = items.length - visible.length
        const unseen = items.slice(visible.length).filter(t => t.unread).length
        rowNodes.push(button('展开其余 ' + more + ' 条' + (unseen ? ' · ' + unseen + ' 未读' : ''), () => {
          session.expandedProjects.add(key)
          renderList()
        }, 'group-more'))
      } else if (!forceExpand && session.expandedProjects.has(key) && items.length > PROJECT_PREVIEW_LIMIT) {
        rowNodes.push(button('收起部分会话', () => {
          session.expandedProjects.delete(key)
          renderList()
        }, 'group-more'))
      }
    }
    reconcile(section.body, rowNodes)
  }
  nodes.push(section.card)
}

$('unread-filter').onclick = () => {
  if (!session) return
  session.unreadOnly = !session.unreadOnly
  $('threads').scrollTop = 0
  renderList()
}

function applyReadReceipts(read) {
  for (const row of session.threads) {
    if (row.readRevision && read.get(row.id) === row.readRevision) row.unread = false
  }
  const open = current?.thread
  if (open?.readRevision && read.get(open.id) === open.readRevision) open.unread = false
}

$('read-all').onclick = async () => {
  const s = session
  if (!s || s.markingAll) return
  // Snapshot before the first await. Newly arrived messages must stay unread,
  // including those in threads that haven't reached their batch yet.
  const pending = s.threads.filter(t => t.unread && t.readRevision)
    .map(t => ({id:t.id, revision:t.readRevision}))
  if (!pending.length) return
  if ($('query').value.trim() || $('projects').value) {
    const ok = await confirmAction({
      title: '将全部 ' + pending.length + ' 个会话标为已读？',
      message: '包括筛选范围外的未读会话。电脑上的已读状态也会同步更新。',
      confirmLabel: '全部已读'
    })
    if (!ok || s !== session || s.markingAll) return
  }
  let done = 0, skipped = 0, failed = 0
  s.markingAll = true
  renderList()
  try {
    for (let i = 0; i < pending.length; i += 50) {
      const threads = pending.slice(i, i + 50)
      const result = await api('threads/read-all', {threads})
      if (s !== session) return
      const read = new Set(result.read)
      applyReadReceipts(new Map(threads.filter(t => read.has(t.id)).map(t => [t.id, t.revision])))
      done += read.size
      skipped += result.skipped
      failed += result.failed
      if (i + 50 < pending.length) renderList()
    }
    const summary = ['已将 ' + done + ' 个会话标为已读']
    if (skipped) summary.push(skipped + ' 个已变化，已跳过')
    if (failed) summary.push(failed + ' 个失败，请重试')
    toast(summary.join('，'))
  } catch (error) {
    if (s === session && error !== stale) toast('未能确认全部结果，请刷新后重试')
  } finally {
    if (s === session) {
      s.markingAll = false
      if (!s.threads.some(t => t.unread)) s.unreadOnly = false
      renderList()
      refreshList()
    }
  }
}

function renderList() {
  if (!session) return
  const query = $('query').value
  const filter = $('projects').value
  const unread = session.threads.filter(t => t.unread)
  const unreadFilter = $('unread-filter')
  const busy = !!session.markingAll
  unreadFilter.hidden = !unread.length && !session.unreadOnly && !busy
  $('unread-tools').hidden = unreadFilter.hidden
  const readAll = $('read-all')
  readAll.hidden = !busy && !unread.some(t => t.readRevision)
  readAll.disabled = busy
  $('read-all-label').textContent = busy ? '标记中…' : '全部已读'
  unreadFilter.textContent = '未读 ' + unread.length
  unreadFilter.setAttribute('aria-pressed', String(session.unreadOnly))
  unreadFilter.setAttribute('aria-label', (session.unreadOnly ? '显示全部会话' : '只看未读会话') + '，共 ' + unread.length + ' 个未读会话')
  const otherUnread = unread.some(t => t.id !== current?.id)
  $('return').classList.toggle('other-unread', otherUnread)
  $('return').setAttribute('aria-label', otherUnread ? '返回会话列表，其他会话有未读消息' : '返回会话列表')
  const forceExpand = Boolean(query.trim() || filter || session.unreadOnly)
  const { total, pinned, projects, unassigned } = buildGroups(session.unreadOnly ? unread : session.threads, {
    pins: session.pins,
    unpinned: session.unpinned,
    query,
    filter,
    projectsMeta: session.projectsMeta
  })
  $('count').textContent = total
  const nodes = []

  if (pinned.length) {
    renderSection(nodes, PINNED_GROUP_KEY, '置顶', pinned, { kind: 'pinned', forceExpand, pinned: true })
  }
  for (const group of projects) {
    renderSection(nodes, group.key, group.name, group.threads, { kind: 'project', cwd: group.cwd, forceExpand })
  }
  if (unassigned.length) {
    renderSection(nodes, UNASSIGNED_GROUP_KEY, '未归属项目', unassigned, { kind: 'unassigned', forceExpand })
  }

  if (!total) {
    if (forceExpand) {
      const empty = el('div', 'empty-state')
      empty.append(
        el('p', 'placeholder', session.unreadOnly ? '没有符合条件的未读会话' : '没有匹配的会话'),
        button('重置筛选', () => {
          session.unreadOnly = false
          $('query').value = ''
          if ($('clear-query')) $('clear-query').hidden = true
          $('projects').value = ''
          showFilter()
          $('threads').scrollTop = 0
          renderList()
        }, 'reset-filter')
      )
      nodes.push(empty)
    } else {
      nodes.push(el('p', 'placeholder', '暂无会话，请先在 ' + hostLabel + ' 上打开 Codex'))
    }
  }
  reconcile($('threads'), nodes)
}

function updateFilters(threads, projectsMeta = null) {
  const select = $('projects')
  const canonical = Array.isArray(projectsMeta)
  if (canonical) {
    const hasUnassigned = threads.some(t => !t.projectId)
    const items = projectsMeta.map(p => ({ value: 'project:' + p.id, label: p.name }))
    if (hasUnassigned) items.push({ value: UNASSIGNED_GROUP_KEY, label: '未归属项目' })
    const signature = JSON.stringify(['canonical', items])
    if (session.projects === signature) return
    session.projects = signature
    const prev = select.value
    select.replaceChildren(new Option('全部项目', ''), ...items.map(item => new Option(item.label, item.value)))
    if (items.some(item => item.value === prev)) select.value = prev
    showFilter()
    return
  }
  const paths = new Map()
  for (const t of threads) {
    if (!t.cwd) continue
    const key = projectKey(t.cwd)
    if (!paths.has(key)) paths.set(key, { cwd: t.cwd, project: t.project })
  }
  const names = new Set(), repeated = new Set()
  for (const { project } of paths.values()) {
    if (names.has(project)) repeated.add(project)
    names.add(project)
  }
  const list = [...paths.values()].sort((a, b) => a.project.localeCompare(b.project, 'zh-CN'))
  const signature = JSON.stringify(list)
  if (session.projects === signature) return
  session.projects = signature
  const prevKey = projectKey(select.value)
  const options = list.map(({ cwd, project }) => new Option(repeated.has(project) ? shortProjectPath(cwd, project) : project, cwd))
  select.replaceChildren(new Option('全部项目', ''), ...options)
  if (prevKey && paths.has(prevKey)) select.value = paths.get(prevKey).cwd
  showFilter()
}

function showFilter() {
  const select = $('projects')
  const value = select.value
  const text = !value || value === UNASSIGNED_GROUP_KEY || value.startsWith('project:')
    ? (select.selectedOptions[0]?.text || '全部项目')
    : (value.split(/[\\/]/).filter(Boolean).pop() || select.selectedOptions[0]?.text || '全部项目')
  $('filter-name').textContent = text
  select.parentElement.classList.toggle('filtered', !!value)
}

$('query').oninput = () => {
  if ($('clear-query')) $('clear-query').hidden = !$('query').value
  $('threads').scrollTop = 0
  renderList()
}
if ($('clear-query')) {
  $('clear-query').onclick = () => {
    $('query').value = ''
    $('clear-query').hidden = true
    $('threads').scrollTop = 0
    renderList()
    $('query').focus()
  }
}
$('projects').onchange = () => { showFilter(); $('query').oninput() }

function applyList(s, { threads, projects }) {
  if (s !== session || !Array.isArray(threads)) return
  s.threads = threads
  s.projectsMeta = Array.isArray(projects) ? projects : null
  for (const { id } of threads) {
    if (!s.outbox.has(id)) s.outbox.set(id, read(s.prefix + 'out:' + id, []))
  }
  updateFilters(threads, s.projectsMeta)
  renderList()
  warning('list-error')
  setConnStatus(stream?.connected ? 'live' : 'polling')
  if (s.initial && !current && !phone.matches && threads.length) {
    const first = threads.find(t => isPinned(t, s.pins, s.unpinned)) || threads[0]
    history.replaceState(null, '', '#/' + encodeURIComponent(first.id))
    openThread(first.id, true)
  }
  s.initial = false
}

async function refreshList(manual = false) {
  const s = session
  if (!s || s.loading) return
  s.loading = true
  $('reload').classList.toggle('busy', manual)
  try {
    applyList(s, await api('threads'))
  } catch (error) {
    if (s !== session) return
    if (s.initial) $('threads').replaceChildren()
    setConnStatus('offline')
    warning('list-error', error, () => refreshList(true))
  } finally {
    s.loading = false
    if (s === session) $('reload').classList.remove('busy')
  }
}

$('reload').onclick = () => refreshList(true)

// Unlike the list sync, a page refresh also picks up new HTML, JS and styles.
// Check reachability first so a service restart leaves the current page usable.
$('refresh-page').onclick = async () => {
  const btn = $('refresh-page')
  if (btn.disabled) return
  const epoch = generation
  btn.disabled = true
  btn.classList.add('busy')
  $('refresh-page-label').textContent = '刷新中…'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6000)
  try {
    const page = await fetch('/', { method:'HEAD', cache:'no-store', credentials:'omit', redirect:'error', signal:controller.signal })
    if (!page.ok) throw new Error()
    if (epoch !== generation) return
    if (voice) return toast('请先完成或取消语音输入')
    const messages = $('messages')
    if (messages.querySelector('.question-card.pending .answer-option[aria-pressed="true"]') ||
        Array.from(messages.querySelectorAll('.question-card.pending textarea')).some(input => input.value.trim())) {
      const ok = await confirmAction({
        title:'刷新页面？', message:'刷新会清除题卡中尚未提交的回答。', confirmLabel:'刷新页面'
      })
      if (!ok || epoch !== generation) return
    }
    location.reload()
  } catch {
    if (epoch === generation) toast('暂时无法刷新，请检查连接后重试')
  } finally {
    clearTimeout(timer)
    btn.disabled = false
    btn.classList.remove('busy')
    $('refresh-page-label').textContent = '刷新页面'
  }
}

// A view object owns all in-flight work for one visit to a thread. A delayed
// response cannot overwrite another thread, even if the user comes back to it.
function route() {
  if (!session) return
  const id = /^#\/([A-Za-z0-9_-]+)$/.exec(location.hash)?.[1]
  if (!id) closeThread()
  else if (id !== current?.id) openThread(id)
}

function updateLatestButton() {
  const btn = $('latest')
  const lbl = $('latest-label')
  const unread = !!current?.unread
  if (btn) btn.classList.toggle('has-new', unread)
  if (lbl) lbl.hidden = !unread
}

function closeThread() {
  clearTimeout(current?.readTimer)
  if ($('file-viewer').open) $('file-viewer').close()
  cancelVoice()
  const hadThread = !!current
  $('draft').blur()
  current = null
  $('app').classList.remove('reading')
  $('empty').hidden = false
  $('chat').hidden = true
  for (const id of ['messages', 'outgoing', 'status', 'title', 'project', 'activity']) $(id).replaceChildren()
  $('draft').value = ''
  updateLatestButton()
  document.title = 'CodexRelay'
  renderList()
  if (hadThread && session) startStream()
}

function openThread(id, passive = false) {
  clearTimeout(current?.readTimer)
  if ($('file-viewer').open) $('file-viewer').close()
  cancelVoice()
  $('draft').blur()
  const s = session
  const thread = s.threads.find(item => item.id === id)
  const draftKey = s.prefix + 'draft:' + id
  current = {
    id, path: 'threads/' + encodeURIComponent(id), thread, draftKey, rows: new Map(),
    queued: [], cursor: null, ready: false, accepted: [], cancelling: new Set(), unread: false, passive
  }
  if (!s.outbox.has(id)) s.outbox.set(id, read(s.prefix + 'out:' + id, []))
  $('app').classList.add('reading')
  $('empty').hidden = true
  $('chat').hidden = false
  $('messages').replaceChildren()
  $('outgoing').replaceChildren()
  $('status').replaceChildren(skeletonChat())
  $('earlier').hidden = $('latest').hidden = true
  $('earlier').disabled = false
  $('sync').classList.remove('busy')
  updateLatestButton()
  warning('chat-error')
  $('draft').value = read(draftKey, '')
  updateHeader()
  updateDraft()
  renderList()
  refreshThread()
  startStream()
}

function updateHeader() {
  const { id, thread } = current
  const pinned = isPinned(thread || { id, pinned: false }, session.pins, session.unpinned)
  const title = thread?.title || '会话'
  document.title = title + ' · CodexRelay'
  $('title').textContent = $('title').title = title
  $('project').textContent = thread?.project || (Array.isArray(session.projectsMeta) ? '未归属项目' : host)
  $('project').title = thread?.cwd || ''
  $('activity').textContent = current.directReady ? '可直达' :
    thread?.status === 'active' ? '电脑处理中' : thread?.status === 'idle' ? '空闲' : ''
  $('activity').classList.toggle('running', thread?.status === 'active')
  $('toggle-pin').setAttribute('aria-pressed', String(pinned))
  $('toggle-pin').setAttribute('aria-label', pinned ? '取消置顶' : '置顶会话')
}

$('open-mac').onclick = async () => {
  const view = current
  if (!view?.ready) return
  const ok = await confirmAction({
    title: '在 ' + host + ' 上打开？',
    message: '桌面端将尝试切换并显示当前会话。',
    confirmLabel: '打开'
  })
  if (!ok || current !== view) return
  $('open-mac').disabled = true
  try {
    await api(view.path + '/open', {})
    if (current === view) toast('已请求 ' + hostLabel + ' 打开此会话')
  } catch (error) {
    if (current === view) toast(error.message)
  } finally {
    $('open-mac').disabled = false
  }
}

$('toggle-pin').onclick = () => {
  if (current) togglePin(current.id)
}

$('return').onclick = () => {
  if (history.state?.relay) history.back()
  else {
    history.replaceState(null, '', '/')
    closeThread()
  }
}
addEventListener('popstate', route)
addEventListener('hashchange', route)

const log = $('log')
log.addEventListener('click', event => {
  if (event.target.matches('#log, #log > .column, #messages, #outgoing, #status, .message') &&
      document.activeElement?.matches('#draft, .question-card textarea') &&
      !window.getSelection()?.toString()) document.activeElement.blur()
})
const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80
// The transcript supplies its own revision. A newer sidebar row must never
// be acknowledged on the strength of an older, still-visible transcript.
function scheduleRead(view) {
  if (!view?.ready || !view.thread?.unread || !view.thread.readRevision || view.passive) return
  const revision = view.thread.readRevision
  const visible = () => current === view && !document.hidden && !$('chat').hidden &&
    view.thread.readRevision === revision && view.thread.unread && view.rows.size &&
    !document.querySelector?.('dialog[open]') && log.clientHeight > 0 && atBottom()
  clearTimeout(view.readTimer)
  if (!visible() || view.readPending === revision) return
  view.readTimer = setTimeout(async () => {
    if (!visible()) return
    view.readPending = revision
    try {
      const result = await api(view.path + '/read', {revision})
      if (view !== current || view.thread.readRevision !== revision || result.unread !== false) return
      applyReadReceipts(new Map([[view.id, revision]]))
      renderList()
    } catch (error) {
      // Do not retry a conflicting revision. The next transcript or a
      // manual refresh can supply the state for the newly visible messages.
      if (error !== stale && view === current) refreshList()
    } finally {
      if (view.readPending === revision) view.readPending = null
    }
  }, 500)
}
$('chat').addEventListener('pointerdown', () => {
  if (current?.passive) {
    current.passive = false
    scheduleRead(current)
  }
})

function bottom(smooth = false) {
  if (current) current.unread = false
  updateLatestButton()
  if (smooth && typeof log.scrollTo === 'function') log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' })
  else log.scrollTop = log.scrollHeight
  $('latest').hidden = true
}
log.onscroll = () => {
  const near = atBottom()
  if (near && current?.unread) {
    current.unread = false
    updateLatestButton()
  }
  $('latest').hidden = near
  scheduleRead(current)
}
$('latest').onclick = () => bottom(true)
// Loading an image or opening the keyboard can resize the log after
// applyThread. Only follow if the reader was already at the latest message.
if (typeof ResizeObserver === 'function') {
  const followLatest = new ResizeObserver(() => {
    if (current?.ready && $('latest').hidden && log.scrollHeight - log.clientHeight - log.scrollTop > 1)
      bottom()
  })
  followLatest.observe(log)
  followLatest.observe(log.querySelector('.column'))
}

function renderMessages(view, items, older) {
  const prev = view.rows
  const rows = new Map()
  for (const item of items) {
    const old = prev.get(item.id)
    const sig = JSON.stringify([item.role, item.text, item.attachments, item.media, item.questions, item.annotations])
    rows.set(item.id, old && old.sig === sig
      ? old : { ...item, sig, node: message(item, view.id) })
  }
  // Retain earlier pages up to the first message shared with the newest page.
  if (older) view.rows = new Map([...rows, ...prev])
  else {
    const prefix = []
    for (const entry of prev) {
      if (rows.has(entry[0])) break
      prefix.push(entry)
    }
    if (prefix.length === prev.size) view.paginated = false
    view.rows = prefix.length < prev.size ? new Map([...prefix, ...rows]) : rows
  }
  reconcile($('messages'), Array.from(view.rows.values(), entry => entry.node))
  if (voice && !voice.input.isConnected) cancelVoice()
}

function updateThreadRow(thread) {
  const idx = session.threads.findIndex(t => t.id === thread.id)
  const previous = session.threads[idx]
  if (!previous || thread.updatedAt < previous.updatedAt) return
  // A detail page can lack a visible message. Let the full list clear a
  // preview, but never carry a read revision across transcript updates.
  const next = { ...previous, ...thread, preview: thread.preview || previous.preview, readRevision: thread.readRevision }
  if (Object.keys(next).some(key => previous[key] !== next[key])) {
    session.threads[idx] = next
    renderList()
  }
}

function applyThread(v, data, older = false) {
  if (v !== current || !session) return
  const follow = !v.ready || atBottom()
  const before = log.scrollHeight
  const top = log.scrollTop
  const prevCount = v.rows.size
  const prevLast = prevCount ? Array.from(v.rows.values()).at(-1) : null
  renderMessages(v, data.messages, older)
  if (older) v.paginated = true
  if (older || !v.paginated) v.cursor = data.nextCursor
  $('earlier').hidden = !v.cursor
  if (!older) {
    const nextLast = v.rows.size ? Array.from(v.rows.values()).at(-1) : null
    const hasNew = v.ready && !follow && (v.rows.size > prevCount ||
      (nextLast && (!prevLast || nextLast.id !== prevLast.id || nextLast.text !== prevLast.text)))
    if (hasNew) v.unread = true
    v.directReady = data.directReady
    v.thread = data.thread
    v.queued = data.queued
    if (data.thread) updateThreadRow(data.thread)
    const ids = new Set(v.queued.map(q => q.requestId))
    const local = session.outbox.get(v.id)
    if (local.some(item => ids.has(item.requestId))) persist(v.id, local.filter(item => !ids.has(item.requestId)))
    v.accepted = v.accepted.filter(item => {
      if (ids.has(item.requestId) || Date.now() - item.time >= 12000) return false
      if (data.messages.length > (item.baselineCount ?? -1) &&
          data.messages.some(m => m.role === 'user' && m.text === item.text)) return false
      return true
    })
    v.ready = true
    updateHeader()
    $('send').disabled = !!voice || !$('draft').value.trim()
  }
  warning('chat-error')
  const status = $('status')
  status.replaceChildren()
  const pending = Array.from(v.rows.values()).findLast(row => row.questions?.some(q => q.state === 'pending'))
  if (pending) {
    if (pending.node !== $('messages').lastElementChild || pending.node.offsetHeight > log.clientHeight)
      status.append(button('查看待回答的问题', () => pending.node.scrollIntoView({block:'start'}), 'jump-question'))
  }
  else if (data.notice && !older) status.append(el('p', 'queue-note', data.notice))
  else if (v.thread?.status === 'active') status.append(el('div', 'running', 'Codex 正在处理…'))
  else if (!v.rows.size && !v.queued.length) status.append(el('p', 'placeholder', '此会话暂无消息'))
  renderOutgoing()
  updateLatestButton()
  if (older) log.scrollTop = top + log.scrollHeight - before
  else if (follow) bottom()
  log.onscroll()
}

async function refreshThread(manual = false, older = false) {
  const v = current
  if (!v || !session || (older && !v.cursor)) return
  if (v.loading) {
    if (manual) v.again = true
    if (older) v.loadEarlier = true
    return
  }
  v.loading = true
  $('earlier').disabled = older
  $('sync').classList.toggle('busy', manual)
  try {
    const data = await api(v.path + (older ? '?cursor=' + encodeURIComponent(v.cursor) : ''))
    applyThread(v, data, older)
  } catch (error) {
    if (v !== current) return
    if (!v.ready) $('status').replaceChildren()
    warning('chat-error', error, () => refreshThread(!older, older))
  } finally {
    v.loading = false
    if (v === current) {
      $('sync').classList.remove('busy')
      $('earlier').disabled = false
      if (v.loadEarlier) {
        v.loadEarlier = false
        refreshThread(false, true)
      } else if (v.again) {
        v.again = false
        refreshThread()
      }
    }
  }
}

$('earlier').onclick = () => refreshThread(false, true)
$('sync').onclick = () => refreshThread(true)

// Persist before handing a message to the network. Only an explicit tap can
// retry a submission, always with the same immutable text and request ID.
function persist(id, entries) {
  if (!save(session.prefix + 'out:' + id, entries.length ? entries : null)) return false
  session.outbox.set(id, entries)
  return true
}

function forget(id, requestId) {
  persist(id, session.outbox.get(id).filter(entry => entry.requestId !== requestId))
}

async function cancel(view, item) {
  if (!item.canCancel || view.cancelling.has(item.id)) return
  const ok = await confirmAction({
    title: item.isAnswer ? '撤回这条回答？' : '撤回这条消息？',
    message: item.isAnswer
      ? '只撤回这次提交。会话中已有的回答会保留，Codex 已接收的回答无法撤回。'
      : '将尝试从' + hostLabel + '的队列中撤回。已经开始处理的消息无法撤回。',
    confirmLabel: '撤回',
    danger: true
  })
  if (!ok || current !== view) return
  view.cancelling.add(item.id)
  renderOutgoing()
  try {
    await api(view.path + '/cancel', { id: item.id })
    if (current === view) {
      view.queued = view.queued.filter(q => q.id !== item.id)
      toast(item.isAnswer ? '已撤回回答' : '已从队列撤回')
    }
  } catch (error) {
    if (current === view) toast(error.message)
  } finally {
    if (current === view) {
      view.cancelling.delete(item.id)
      renderOutgoing()
      refreshThread(true)
    }
  }
}

function answerReceipt(view, item, onCard) {
  const receipt = el('div', 'answer-receipt')
  receipt.setAttribute('role','status')
  if (!onCard) receipt.append(el('div', 'receipt-text', item.text))
  const info = el('div', 'receipt-info')
  const time = item.submittedAt ? new Date(item.submittedAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}) : ''
  info.append(el('strong','',time ? '已回答 · ' + time : '已回答'))
  const waiting = view.cancelling.has(item.id)
  if (item.canCancel) {
    const undo = button(waiting ? '正在撤回…' : '撤回回答', () => cancel(view,item))
    undo.disabled = waiting
    info.append(undo)
  }
  const status = item.alsoAnswered
    ? '这道题在会话中已有回答。这条提交仍在等待接收。'
    : view.thread?.status === 'active'
      ? '等待本轮结束'
      : '等待 Codex 接收'
  receipt.append(info,el('p',item.alsoAnswered ? 'error' : '',status))
  return receipt
}

function renderOutgoing() {
  const v = current
  const out = $('outgoing')
  const local = session.outbox.get(v.id)
  const onCards = new Set()
  if (v.queued.some(q => q.isAnswer)) {
    for (const row of v.rows.values()) {
      for (const q of row.questions || []) if (q.queueId) onCards.add(q.queueId)
    }
  }
  const key = JSON.stringify([v.queued, v.accepted, local, [...session.pending], [...v.cancelling], v.thread?.status, [...onCards]])
  if (v.lastOutgoing === key) return
  v.lastOutgoing = key
  out.replaceChildren()
  function bubble(item, label, error) {
    const node = el('div', 'message user')
    const actions = el('div', 'actions')
    actions.append(el('span', error ? 'error' : '', label))
    node.append(userBubble(item), actions)
    out.append(node)
    return actions
  }
  for (const q of v.queued) {
    if (q.isAnswer) {
      out.append(answerReceipt(v, q, onCards.has(q.id) && !q.alsoAnswered))
      continue
    }
    const waiting = v.cancelling.has(q.id)
    const actions = bubble(q, waiting ? '正在撤回…' : '已排队')
    if (q.canCancel && !waiting) actions.append(button('撤回', () => cancel(v, q)))
  }
  for (const item of v.accepted) bubble(item, item.queued ? '已排队' : '已发送')
  for (const item of local) {
    if (session.pending.has(item.requestId)) {
      bubble(item, '正在发送…')
      continue
    }
    const expired = Date.now() - item.created >= 7 * 86400000
    const error = expired ? '已超过重试期限，请先在 ' + hostLabel + ' 核对记录。' : item.error || '发送结果待确认'
    const actions = bubble(item, error, true)
    actions.append(copyButton(item.text))
    if (!expired) actions.append(button('重试', () => send(v, item)))
    actions.append(button('移除', async () => {
      const ok = await confirmAction({
        title: '移除本地记录？',
        message: '这只会移除本机的待确认记录，不会撤回 ' + hostLabel + ' 已收到的消息。',
        confirmLabel: '移除',
        danger: true
      })
      if (!ok || current !== v) return
      forget(v.id, item.requestId)
      renderOutgoing()
      renderList()
    }, 'remove'))
  }
}

async function send(v, item) {
  const s = session
  const { requestId, text } = item
  if (s.pending.has(requestId) || v !== current) return
  s.pending.add(requestId)
  renderOutgoing()
  renderList()
  bottom()
  try {
    const result = await submitMessage(v, 'send', {text, requestId})
    if (session !== s) return
    const exists = s.outbox.get(v.id).includes(item)
    const {queued, direct} = result
    if (exists) forget(v.id, requestId)
    if (direct && current === v) {
      toast(result.started ? '已发送，Codex 开始处理' : '已直达当前任务')
      refreshThread(true)
    } else if (!direct && exists && current?.id === v.id) {
      current.accepted.push({ requestId, text, queued, time: Date.now(), baselineCount: current.rows.size })
      if (queued && stream?.connected) refreshThread(false)
    }
  } catch (error) {
    if (session !== s) return
    item.error = '发送未确认。' + error.message
    persist(v.id, s.outbox.get(v.id))
  } finally {
    s.pending.delete(requestId)
    if (session === s) {
      renderList()
      if (current?.id === v.id) {
        const follow = atBottom()
        renderOutgoing()
        if (follow) bottom()
        if (!stream?.connected) refreshThread(false)
      }
    }
  }
}

// Browser dictation edits the selected range. Interim results are previews:
// only a completed transcript goes through the normal draft input handler.
let voice = null, speechNotice = false
function voiceLabel(button, active) {
  const label = active ? '结束语音输入' : '语音输入'
  button.title = label
  button.setAttribute('aria-label', label)
  button.setAttribute('aria-pressed', String(active))
  button.replaceChildren(icon(active ? 'stop-voice' : 'mic'))
}
function finishVoice(v, keep, hint = '') {
  if (voice !== v) return
  voice = null
  clearTimeout(v.timer)
  try { v.engine.abort() } catch {}
  const { input, trigger, original, start, end } = v
  voiceLabel(trigger, false)
  $('voice-bar').hidden = true
  input.readOnly = false
  if (v.view !== current) return
  if (!input.isConnected) return updateDraft()
  const transcript = keep ? v.text : ''
  input.value = transcript ? original.slice(0,start) + transcript + original.slice(end) : original
  const cursor = start + transcript.length
  input.setSelectionRange(cursor, transcript ? cursor : end)
  if (transcript) input.oninput()
  if (!transcript || input !== $('draft')) updateDraft()
  if (hint) toast(hint)
}
function cancelVoice() {
  if (voice) finishVoice(voice, false)
}
function stopVoice(v) {
  if (voice !== v || v.stopping) return
  v.stopping = true
  clearTimeout(v.timer)
  $('voice-state').textContent = '正在整理文字…'
  v.timer = setTimeout(() => finishVoice(v, true, v.text ? '' : '没有听清，请重试'), 4000)
  try { v.engine.stop() } catch { finishVoice(v, true) }
}
async function dictate(input, trigger) {
  if (voice) {
    if (voice.trigger === trigger) stopVoice(voice)
    else toast('请先结束当前语音输入')
    return
  }
  const view = current
  if (!view || input.disabled || document.hidden) return
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
  if (!Recognition || !window.isSecureContext) {
    input.focus()
    toast('此浏览器不支持语音识别，请点键盘上的麦克风听写')
    return
  }
  if (!speechNotice) {
    const allowed = await confirmAction({
      title:'使用语音输入',
      message:'语音由浏览器或系统识别，可能由其在线服务处理。Relay 不接收录音。转写后可编辑，确认后再发送。',
      confirmLabel:'开始听写'
    })
    if (!allowed || view !== current || document.hidden || !input.isConnected || input.disabled || voice) return
    speechNotice = true
  }
  const original = input.value
  const start = input.selectionStart ?? original.length, end = input.selectionEnd ?? start
  const room = (input.maxLength > 0 ? input.maxLength : 16000) - original.length + end - start
  if (room <= 0) return toast('已经达到字数上限')
  let engine
  try { engine = new Recognition() } catch {
    input.focus()
    toast('语音识别不可用，请使用键盘听写')
    return
  }
  const v = voice = { engine, view, input, trigger, original, start, end, text:'' }
  input.blur()
  input.readOnly = true
  voiceLabel(trigger, true)
  $('send').disabled = true
  $('voice-bar').hidden = false
  $('voice-state').textContent = '正在启动麦克风…'
  const timeout = (ms, fn) => {
    clearTimeout(v.timer)
    v.timer = setTimeout(fn, ms)
  }
  engine.onstart = () => {
    if (voice !== v || v.stopping) return
    $('voice-state').textContent = '正在听写…'
    timeout(120000, () => stopVoice(v))
  }
  engine.onresult = event => {
    if (voice !== v || current !== view || document.hidden) return
    let text = ''
    for (const part of Array.from(event.results)) text += part[0]?.transcript || ''
    if (!text) return
    v.text = text.slice(0, room).replace(/[\uD800-\uDBFF]$/, '')
    input.value = original.slice(0,start) + v.text + original.slice(end)
    const cursor = start + v.text.length
    input.setSelectionRange(cursor, cursor)
    if (input === $('draft')) updateDraft()
    input.scrollTop = input.scrollHeight
    if (text.length > room) finishVoice(v, true, '已达到字数上限，后面的内容未写入')
  }
  engine.onerror = event => {
    const reason = {
      'not-allowed':'请允许麦克风和语音识别，或使用键盘听写',
      'service-not-allowed':'请检查 Siri 设置，或使用键盘听写',
      'audio-capture':'麦克风不可用，请检查权限或使用键盘听写',
      'network':'语音识别连接失败，请使用键盘听写',
      'no-speech':'没有听清，请重试'
    }[event.error]
    finishVoice(v, !!v.text, reason || '语音识别已中断，可使用键盘听写')
  }
  engine.onend = () => finishVoice(v, true, v.text ? '' : '没有听清，请重试或使用键盘听写')
  timeout(20000, () => finishVoice(v, false, '麦克风未启动，请检查权限或使用键盘听写'))
  try {
    engine.lang = 'zh-CN'
    engine.interimResults = true
    engine.continuous = true
    engine.start()
  } catch { finishVoice(v, false, '语音识别不可用，请使用键盘听写') }
}
$('voice').onclick = () => dictate($('draft'), $('voice'))
$('voice-cancel').onclick = cancelVoice
$('voice-done').onclick = () => { if (voice) stopVoice(voice) }
addEventListener('pagehide', cancelVoice)
document.addEventListener('visibilitychange', () => { if (document.hidden) cancelVoice() })

function updateDraft() {
  const draft = $('draft')
  const follow = atBottom()
  draft.style.height = 'auto'
  draft.style.height = draft.scrollHeight + 'px'
  $('limit').hidden = draft.value.length < 15000
  $('limit').textContent = '余 ' + (16000 - draft.value.length)
  $('send').disabled = !!voice || !current?.ready || !draft.value.trim()
  if (follow) bottom()
}

$('draft').oninput = () => {
  save(current.draftKey, $('draft').value || null)
  updateDraft()
}
$('draft').onfocus = () => {
  if (current && atBottom()) requestAnimationFrame(() => bottom())
}
$('draft').onkeydown = event => {
  if (event.isComposing || event.keyCode === 229 || event.key !== 'Enter' || event.shiftKey) return
  if (event.metaKey || event.ctrlKey || matchMedia('(hover:hover) and (pointer:fine)').matches) {
    event.preventDefault()
    if (!$('send').disabled) $('composer').requestSubmit()
  }
}
$('composer').onsubmit = event => {
  event.preventDefault()
  const text = $('draft').value.trim()
  if (voice || !current?.ready || !text || text.length > 16000) return
  const item = { text, requestId: crypto.randomUUID(), created: Date.now() }
  if (!persist(current.id, [...session.outbox.get(current.id), item])) return
  $('draft').value = ''
  $('draft').oninput()
  send(current, item)
}

// Safari's software keyboard can shrink and pan the visual viewport without
// changing the layout viewport. Keep both the conversation and composer visible.
function fitViewport() {
  const viewport = window.visualViewport
  if (!viewport) return
  if (viewport.scale !== 1) {
    document.documentElement.classList.remove('keyboard')
    return
  }
  const keyboardOpen = window.innerHeight - viewport.height > 120
  document.documentElement.classList.toggle('keyboard', keyboardOpen)
  const follow = current && atBottom()
  $('viewport').style.height = viewport.height + 'px'
  $('viewport').style.top = viewport.offsetTop + 'px'
  if (follow) bottom()
}
window.visualViewport?.addEventListener('resize', fitViewport)
window.visualViewport?.addEventListener('scroll', fitViewport)
addEventListener('resize', fitViewport)

function stopStream() {
  if (!stream) return
  clearTimeout(stream.timer)
  stream.closed = true
  stream.connected = false
  stream.controller.abort()
  stream = null
}

function handleStreamEvent(active, s, view, name, raw) {
  if (active.closed || session !== s) return
  if (name === 'unauthorized') {
    showPair('配对已失效，请重新配对。')
    return
  }
  let data
  try { data = JSON.parse(raw) } catch { return }
  if (name === 'threads') applyList(s, data)
  else if (name === 'thread' && view && view === current) applyThread(view, data, false)
  else if (name === 'thread_error' && view && view === current) {
    if (!view.ready) $('status').replaceChildren()
    warning('chat-error', new Error(data.error || '暂时无法读取会话。'), () => refreshThread(true))
  }
}

function startStream(backoff = 2000) {
  stopStream()
  if (document.hidden || !session || !token || typeof ReadableStream === 'undefined') return
  const s = session
  const view = current
  const epoch = generation
  const controller = new AbortController()
  const active = { controller, connected: false, closed: false, timer: null, backoff }
  stream = active
  const url = '/api/events' + (view ? '?thread=' + encodeURIComponent(view.id) : '')
  const reconnectStream = () => {
    if (active.closed || stream !== active || document.hidden || generation !== epoch) return
    active.connected = false
    setConnStatus(navigator.onLine === false ? 'offline' : 'polling')
    const delay = active.backoff
    const nextBackoff = Math.min(delay * 2, 15000)
    active.timer = setTimeout(() => {
      if (!active.closed && stream === active) startStream(nextBackoff)
    }, delay)
  }
  fetch(url, {
    headers: { Accept: 'text/event-stream', Authorization: 'Bearer ' + token },
    cache: 'no-store', redirect: 'error', credentials: 'omit', signal: controller.signal
  }).then(async response => {
    if (active.closed || generation !== epoch) return
    if (response.status === 401) {
      showPair('配对已失效，请重新配对。')
      return
    }
    if (!response.ok || !response.body) throw new Error('stream unavailable')
    active.connected = true
    active.backoff = 2000
    setConnStatus('live')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (!active.closed) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop() || ''
      for (const frame of frames) {
        let name = 'message'
        const lines = []
        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith('event:')) name = line.slice(6).trim()
          else if (line.startsWith('data:')) lines.push(line.slice(5).trimStart())
        }
        if (lines.length) handleStreamEvent(active, s, view, name, lines.join('\n'))
      }
    }
    reconnectStream()
  }).catch(() => {
    if (!active.closed) reconnectStream()
  })
}

function reconnect() {
  if (document.hidden) {
    stopStream()
    return
  }
  if (!session) return
  refreshList()
  refreshThread()
  startStream()
}
document.addEventListener('visibilitychange', reconnect)
addEventListener('online', reconnect)
addEventListener('offline', () => {
  stopStream()
  if (session) setConnStatus('offline')
})
addEventListener('storage', event => {
  if (event.key === tokenKey && read(tokenKey, '') !== token) location.reload()
})
setInterval(() => { if (!document.hidden && !stream?.connected) refreshList() }, 10000)
setInterval(() => { if (!document.hidden && !stream?.connected) refreshThread() }, 3000)
fitViewport()
boot()
