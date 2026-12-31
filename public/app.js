'use strict'

const $ = id => document.getElementById(id)
const phone = matchMedia('(max-width: 759px)')
const tokenKey = 'relay.token'
const stale = Symbol('session changed')
let generation = 0, token = '', host = '电脑', hostLabel = '电脑', allowPin = false, session = null, current = null
let stream = null
let toastTimer

function applyHostLabels() {
  if ($('splash-text')) $('splash-text').textContent = '正在连接 ' + hostLabel + '…'
  if ($('pair-title')) $('pair-title').textContent = '连接到 ' + hostLabel
  if ($('open-mac')) {
    const label = '在 ' + hostLabel + ' 上打开'
    $('open-mac').title = label
    $('open-mac').setAttribute('aria-label', label)
  }
  if ($('logout-note')) {
    $('logout-note').textContent = '置顶和草稿只保存在此设备。解除配对后，此处的草稿和发送记录将被清除，' + hostLabel + ' 上的会话不受影响。'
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

// Never interpret messages, paths or code as HTML.
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    toast('已复制')
  } catch {
    const field = el('textarea')
    field.readOnly = true
    field.value = text
    document.body.append(field)
    field.select()
    try { toast(document.execCommand('copy') ? '已复制' : '请长按选取文字复制') }
    catch { toast('请长按选取文字复制') }
    field.remove()
  }
}

function copyButton(text, label = '复制消息') {
  const node = button('', () => copy(text), 'copy')
  node.setAttribute('aria-label', label)
  node.append(icon('copy'))
  return node
}

function richText(text) {
  const body = el('div', 'body')
  let lines = [], language = null
  function flush() {
    const source = lines.join('\n')
    lines = []
    if (language !== null) {
      const block = el('div', 'code')
      const bar = el('div', 'code-bar', language || '代码')
      bar.append(copyButton(source, '复制代码'))
      block.append(bar, el('pre', '', source))
      body.append(block)
      language = null
    } else if (source) {
      const paragraph = el('div', 'text')
      const pieces = source.split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*)/g)
      pieces.forEach((piece, index) => {
        if (index % 2 === 0) paragraph.append(piece)
        else if (piece.startsWith('*')) paragraph.append(el('strong', '', piece.slice(2, -2)))
        else paragraph.append(el('code', '', piece.slice(1, -1)))
      })
      body.append(paragraph)
    }
  }
  for (const line of text.split(/\r?\n/)) {
    const fence = /^ {0,3}\x60{3}(.*)$/.exec(line)
    if (!fence || (language !== null && fence[1].trim())) lines.push(line)
    else if (language !== null) flush()
    else {
      flush()
      language = fence[1].trim().slice(0, 60)
    }
  }
  flush()
  return body
}

function message(item) {
  const node = el('article', 'message ' + item.role)
  if (item.role === 'assistant') {
    const sender = el('div', 'sender')
    const logo = el('img')
    logo.src = '/icon.svg'
    logo.alt = ''
    sender.append(logo, 'Codex', copyButton(item.text))
    node.append(sender, richText(item.text))
  } else {
    node.append(el('div', 'body', item.text), copyButton(item.text))
  }
  return node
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
  const request = { headers, cache: 'no-store', redirect: 'error', credentials: 'omit', signal: timeout.signal }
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
  if (!response.ok) throw new Error(data.error || '操作失败，请稍后重试。')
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
  $('app').hidden = $('splash').hidden = true
  $('welcome').hidden = $('pair').hidden = false
  $('pair-host').textContent = host
  $('pair-error').textContent = error
  $('pair-error').hidden = !error
  $('query').value = $('draft').value = ''
  if ($('code')) $('code').value = ''
  if ($('connect')) $('connect').disabled = true
  $('threads').replaceChildren()
  $('projects').replaceChildren(new Option('全部项目', ''))
  $('projects').onchange()
  closeThread()
  warning('chat-error')
  warning('list-error')
  $('title').title = $('project').title = ''
  document.title = 'Relay · 配对'
  if ($('manual')) $('manual').open = false
  let saved
  try { saved = JSON.parse(sessionStorage.getItem('relay.request')) } catch {}
  if (saved?.key && saved.number && saved.expires > Date.now()) awaitingMac(saved)
  else clearRequest()
}

const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches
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
function paired(key) {
  if (!key || !save(tokenKey, key)) throw new Error('请允许此网站保存数据后重新配对。')
  clearRequest()
  token = key
  if ($('code')) $('code').value = ''
  start()
}
function awaitingMac(ticket) {
  waiting = ticket
  try { sessionStorage.setItem('relay.request', JSON.stringify(ticket)) } catch {}
  $('pair-choices').hidden = $('pair-error').hidden = true
  $('pending').hidden = false
  $('pair-number').textContent = ticket.number.slice(0,3) + ' ' + ticket.number.slice(3)
  $('pair-status').textContent = '正在等待 ' + hostLabel + ' 确认…'
  checkPair(ticket)
}
async function checkPair(ticket) {
  if (waiting !== ticket || ticket.checking) return
  clearTimeout(checkTimer)
  ticket.checking = true
  try {
    const result = await api('pair/check', { key:ticket.key })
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
    awaitingMac(await api('pair/request', { standalone:standalone() }))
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
    await api('pair/cancel', {key:ticket.key})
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
    const result = await api('pair', { code: $('code').value, standalone:standalone() })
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
$('logout').onclick = async () => {
  if (!confirm('解除此设备的配对，并清除此处的草稿、发送记录和置顶？' + hostLabel + ' 上的会话及排队消息将保留。')) return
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
  try {
    const res = await api('session')
    host = res.host || '电脑'
    hostLabel = res.hostLabel || '电脑'
    allowPin = res.allowPin === true
    applyHostLabels()
    if (res.authenticated && token) start()
    else showPair(token ? '配对已失效，请重新配对。' : '')
  } catch (error) {
    if (error === stale) return
    $('splash').replaceChildren(el('p', '', error.message), button('重新连接', boot, 'primary'))
  }
}

function start() {
  generation++
  save('relay.host', host)
  const prefix = 'relay:' + host + ':'
  session = {
    prefix, pins: new Set(read(prefix + 'pins', [])), threads: [], rows: new Map(),
    labels: new Map(), outbox: new Map(), pending: new Set(), initial: true
  }
  $('app').hidden = false
  $('welcome').hidden = true
  $('host').textContent = $('device').textContent = host
  $('count').textContent = ''
  warning('list-error')
  $('threads').replaceChildren(el('p', 'placeholder', '正在加载会话…'))
  route()
  refreshList()
  startStream()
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

function stamp(seconds) {
  const date = new Date(seconds * 1000)
  const today = new Date()
  const hm = date.toTimeString().slice(0, 5)
  if (today.toDateString() === date.toDateString()) return ['今天', hm]
  today.setDate(today.getDate() - 1)
  if (today.toDateString() === date.toDateString()) return ['昨天', hm]
  const year = date.getFullYear() === new Date().getFullYear() ? '' : date.getFullYear() + '/'
  return ['更早', year + (date.getMonth() + 1) + '/' + date.getDate()]
}

function localStatus(id) {
  const queue = session.outbox.get(id)
  if (queue?.length) return queue.some(item => !session.pending.has(item.requestId)) ? '待确认' : '发送中'
  return read(session.prefix + 'draft:' + id, '') ? '草稿' : ''
}

function rowFor(thread, time) {
  const { id, title, project, preview, status } = thread
  const local = localStatus(id)
  const signature = JSON.stringify([title, project, preview, time, status, local])
  let cached = session.rows.get(id)
  if (cached?.signature !== signature) {
    const row = button('', () => {
      if (id === current?.id) return
      history.pushState({ relay: !current }, '', '#/' + encodeURIComponent(id))
      openThread(id)
    }, 'row')
    const top = el('span', 'row-top')
    top.append(el('span', 'truncate', title), el('time', '', time))
    const meta = el('span', 'meta')
    meta.append(icon('folder'), el('span', 'truncate', project))
    if (local) meta.append(el('span', 'local', local))
    if (status === 'active') meta.append(el('span', 'running', '进行中'))
    row.append(top)
    if (preview && !preview.startsWith(title)) row.append(el('span', 'preview truncate', preview))
    row.append(meta)
    cached = { signature, row }
    session.rows.set(id, cached)
  }
  if (id === current?.id) cached.row.setAttribute('aria-current', 'true')
  else cached.row.removeAttribute('aria-current')
  return cached.row
}

function renderList() {
  if (!session) return
  const query = $('query').value.toLowerCase().trim()
  const filter = $('projects').value
  const groups = new Map(['置顶','今天','昨天','更早'].map(label => [label, []]))
  let n = 0
  for (const thread of session.threads) {
    if (filter && thread.cwd !== filter) continue
    if (query && ![thread.title, thread.project, thread.preview, thread.cwd].join('\n').toLowerCase().includes(query)) continue
    const [group, time] = stamp(thread.updatedAt)
    groups.get(session.pins.has(thread.id) ? '置顶' : group).push(rowFor(thread, time))
    n++
  }
  $('count').textContent = n
  const nodes = []
  for (const [group, rows] of groups) {
    if (!rows.length) continue
    if (!session.labels.has(group)) {
      const heading = el('h2', 'group', group)
      if (group === '置顶') heading.prepend(icon('pin'))
      session.labels.set(group, heading)
    }
    nodes.push(session.labels.get(group), ...rows)
  }
  if (!n) nodes.push(el('p', 'placeholder', query || filter ? '没有匹配的会话' : '暂无会话，请先在 ' + hostLabel + ' 上打开 Codex'))
  reconcile($('threads'), nodes)
}

function updateFilters(threads) {
  const select = $('projects')
  const paths = new Map(threads.filter(t => t.cwd).map(t => [t.cwd, t.project]))
  const names = new Set(), repeated = new Set()
  for (const project of paths.values()) {
    if (names.has(project)) repeated.add(project)
    names.add(project)
  }
  const list = [...paths].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN'))
  const signature = JSON.stringify(list)
  if (session.projects === signature) return
  session.projects = signature
  const prev = select.value
  const options = list.map(([cwd, project]) => new Option(repeated.has(project) ? cwd : project, cwd))
  select.replaceChildren(new Option('全部项目', ''), ...options)
  if (paths.has(prev)) select.value = prev
  showFilter()
}

function showFilter() {
  const select = $('projects')
  $('filter-name').textContent = select.value.split('/').filter(Boolean).pop() || select.selectedOptions[0].text
  select.parentElement.classList.toggle('filtered', !!select.value)
}
$('query').oninput = () => { $('threads').scrollTop = 0; renderList() }
$('projects').onchange = () => { showFilter(); $('query').oninput() }

function applyList(s, { threads }) {
  if (s !== session || !Array.isArray(threads)) return
  s.threads = threads
  for (const { id } of threads) {
    if (!s.outbox.has(id)) s.outbox.set(id, read(s.prefix + 'out:' + id, []))
  }
  updateFilters(threads)
  renderList()
  warning('list-error')
  $('settings').classList.remove('disconnected')
  if (s.initial && !current && !phone.matches && threads.length) {
    const first = threads.find(t => s.pins.has(t.id)) || threads[0]
    history.replaceState(null, '', '#/' + encodeURIComponent(first.id))
    openThread(first.id)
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
    $('settings').classList.add('disconnected')
    warning('list-error', error, () => refreshList(true))
  } finally {
    s.loading = false
    if (s === session) $('reload').classList.remove('busy')
  }
}

$('reload').onclick = () => refreshList(true)

// A view object owns all in-flight work for one visit to a thread. A delayed
// response cannot overwrite another thread, even if the user comes back to it.
function route() {
  if (!session) return
  const id = /^#\/([A-Za-z0-9_-]+)$/.exec(location.hash)?.[1]
  if (!id) closeThread()
  else if (id !== current?.id) openThread(id)
}

function closeThread() {
  const hadThread = !!current
  $('draft').blur()
  current = null
  $('app').classList.remove('reading')
  $('empty').hidden = false
  $('chat').hidden = true
  for (const id of ['messages','outgoing','status','title','project','activity']) $(id).replaceChildren()
  $('draft').value = ''
  document.title = 'Relay · Codex 会话'
  renderList()
  if (hadThread && session) startStream()
}

function openThread(id) {
  $('draft').blur()
  const s = session
  const thread = s.threads.find(item => item.id === id)
  const draftKey = s.prefix + 'draft:' + id
  current = {
    id, path: 'threads/' + encodeURIComponent(id), thread, draftKey, rows: new Map(),
    queued: [], cursor: null, ready: false, accepted: [], cancelling: new Set()
  }
  if (!s.outbox.has(id)) s.outbox.set(id, read(s.prefix + 'out:' + id, []))
  $('app').classList.add('reading')
  $('empty').hidden = true
  $('chat').hidden = false
  $('messages').replaceChildren()
  $('outgoing').replaceChildren()
  $('status').replaceChildren(el('p', 'placeholder', '正在加载消息…'))
  $('earlier').hidden = $('latest').hidden = true
  $('earlier').disabled = false
  $('sync').classList.remove('busy')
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
  const pinned = session.pins.has(id)
  const title = thread?.title || '会话'
  document.title = title + ' · Relay'
  $('title').textContent = $('title').title = title
  $('project').textContent = thread?.project || host
  $('project').title = thread?.cwd || ''
  $('activity').textContent = thread?.status === 'active' ? '进行中' : ''
  $('activity').classList.toggle('running', thread?.status === 'active')
  $('toggle-pin').setAttribute('aria-pressed', String(pinned))
  $('toggle-pin').setAttribute('aria-label', pinned ? '取消置顶' : '置顶会话')
}

$('open-mac').onclick = async () => {
  const view = current
  if (!view?.ready || !confirm('在 ' + host + ' 的屏幕上打开当前会话？')) return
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
  const id = current.id
  const pins = session.pins
  if (pins.has(id)) pins.delete(id)
  else pins.add(id)
  if (save(session.prefix + 'pins', [...pins])) toast(pins.has(id) ? '已置顶' : '已取消置顶')
  updateHeader()
  renderList()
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
const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80
function bottom() { log.scrollTop = log.scrollHeight; $('latest').hidden = true }
log.onscroll = () => { $('latest').hidden = atBottom() }
$('latest').onclick = bottom

function renderMessages(view, items, older) {
  const prev = view.rows
  const rows = new Map()
  for (const item of items) {
    const old = prev.get(item.id)
    rows.set(item.id, old && old.text === item.text && old.role === item.role
      ? old : { ...item, node: message(item) })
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
}

function applyThread(v, data, older = false) {
  if (v !== current || !session) return
  const follow = !v.ready || atBottom()
  const before = log.scrollHeight
  const top = log.scrollTop
  renderMessages(v, data.messages, older)
  if (older) v.paginated = true
  if (older || !v.paginated) v.cursor = data.nextCursor
  $('earlier').hidden = !v.cursor
  if (!older) {
    v.thread = data.thread
    v.queued = data.queued
    const ids = new Set(v.queued.map(q => q.requestId))
    const local = session.outbox.get(v.id)
    if (local.some(item => ids.has(item.requestId))) persist(v.id, local.filter(item => !ids.has(item.requestId)))
    v.accepted = v.accepted.filter(item => !ids.has(item.requestId) && Date.now() - item.time < 12000 &&
      !data.messages.some(m => m.role === 'user' && m.text === item.text))
    v.ready = true
    updateHeader()
    $('send').disabled = !$('draft').value.trim()
  }
  warning('chat-error')
  const status = $('status')
  status.replaceChildren()
  if (v.thread?.status === 'active') status.append(el('div', 'running', 'Codex 正在处理…'))
  else if (!v.rows.size && !v.queued.length) status.append(el('p', 'placeholder', '此会话暂无消息'))
  renderOutgoing()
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
  if (!confirm('从 ' + hostLabel + ' 的队列中撤回这条消息？已经开始处理的消息无法撤回。')) return
  view.cancelling.add(item.id)
  renderOutgoing()
  try {
    await api(view.path + '/cancel', { id: item.id })
    if (current === view) {
      view.queued = view.queued.filter(q => q.id !== item.id)
      toast('已从队列撤回')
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

function renderOutgoing() {
  const v = current
  const out = $('outgoing')
  const local = session.outbox.get(v.id)
  const key = JSON.stringify([v.queued, v.accepted, local, [...session.pending], [...v.cancelling]])
  if (v.lastOutgoing === key) return
  v.lastOutgoing = key
  out.replaceChildren()
  function bubble(text, label, error) {
    const node = el('div', 'message user')
    const actions = el('div', 'actions')
    actions.append(el('span', error ? 'error' : '', label))
    node.append(el('div', 'body', text), actions)
    out.append(node)
    return actions
  }
  for (const q of v.queued) {
    const waiting = v.cancelling.has(q.id)
    const actions = bubble(q.text, waiting ? '正在撤回…' : '已排队')
    if (q.canCancel && !waiting) actions.append(button('撤回', () => cancel(v, q)))
  }
  if (v.queued.length) out.append(el('p', 'queue-note', '由 ' + hostLabel + ' 处理。若长时间未启动，请在 ' + hostLabel + ' 打开原会话。'))
  for (const item of v.accepted) bubble(item.text, item.queued ? '已排队' : '已发送')
  for (const item of local) {
    if (session.pending.has(item.requestId)) {
      bubble(item.text, '正在发送…')
      continue
    }
    const expired = Date.now() - item.created >= 7 * 86400000
    const error = expired ? '已超过重试期限，请先在 ' + hostLabel + ' 核对记录。' : item.error || '发送结果待确认'
    const actions = bubble(item.text, error, true)
    actions.append(copyButton(item.text))
    if (!expired) actions.append(button('重试', () => send(v, item)))
    actions.append(button('移除', () => {
      if (!confirm('移除本机的这条记录？这不会撤回 ' + hostLabel + ' 已收到的消息。')) return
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
    const { queued } = await api(v.path + '/send', { text, requestId })
    const exists = s.outbox.get(v.id).includes(item)
    if (exists) forget(v.id, requestId)
    if (exists && current?.id === v.id) current.accepted.push({ requestId, text, queued, time: Date.now() })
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
        refreshThread(true)
      }
    }
  }
}

function updateDraft() {
  const draft = $('draft')
  const follow = atBottom()
  draft.style.height = 'auto'
  draft.style.height = draft.scrollHeight + 'px'
  $('limit').hidden = draft.value.length < 15000
  $('limit').textContent = '余 ' + (16000 - draft.value.length)
  $('send').disabled = !current?.ready || !draft.value.trim()
  if (follow) bottom()
}

$('draft').oninput = () => {
  save(current.draftKey, $('draft').value || null)
  updateDraft()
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
  if (!current?.ready || !text || text.length > 16000) return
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
  if (!viewport || viewport.scale !== 1) return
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
addEventListener('storage', event => {
  if (event.key === tokenKey && read(tokenKey, '') !== token) location.reload()
})
setInterval(() => { if (!document.hidden && !stream?.connected) refreshList() }, 10000)
setInterval(() => { if (!document.hidden && !stream?.connected) refreshThread() }, 3000)
fitViewport()
boot()
