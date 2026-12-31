'use strict'
const uiVersion = document.querySelector('meta[name="relay-version"]').content
const embedded = typeof relaySidebarRequest === 'function'
const $ = id => document.getElementById(id)
const el = (kind, cls, text) => {
  const n = document.createElement(kind)
  if (cls) n.className = cls
  if (text) n.textContent = text
  return n
}
const symbol = name => {
  const ns = 'http://www.w3.org/2000/svg'
  const icon = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  use.setAttribute('href', '#' + name)
  icon.classList.add('icon')
  icon.append(use)
  return icon
}
let address, tick, lastView, inFlight = false, seq = 0
let decisions = new Set()
function toast(text) {
  clearTimeout(tick)
  $('toast').textContent = text
  $('toast').hidden = false
  tick = setTimeout(() => { $('toast').hidden = true }, 3000)
}

async function api(path, body) {
  if (typeof relaySidebarRequest === 'function') return relaySidebarRequest(path, body)
  const r = await fetch('/' + path, {
    method: body ? 'POST' : 'GET', credentials:'omit', redirect:'error', cache:'no-store',
    headers:{ 'X-Relay-Manager':'1', 'Content-Type':'application/json' },
    signal:AbortSignal.timeout(10000), body:body ? JSON.stringify(body) : undefined
  })
  const result = await r.json()
  if (!r.ok) throw new Error(result.error || '请求失败')
  return result
}

function device(data, label, detail) {
  const row = el('div','device')
  const badge = el('div','badge')
  badge.append(symbol(data.phone ? 'phone' : 'mac'))
  const info = el('div','info')
  info.append(el('strong','',label), el('span','detail',detail))
  row.append(badge,info)
  return row
}
function date(ms) {
  return new Date(ms).toLocaleString('zh-CN',{ month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit', hour12:false })
}
function action(label, cls, fn) {
  const button = el('button',cls,label)
  button.onclick = fn
  return button
}
async function change(path, id, success) {
  if (decisions.has(id)) return
  decisions.add(id)
  seq++
  try {
    await api(path,{ id })
    toast(success)
  } catch (e) { toast(e.message || '操作失败，请重新检查状态') }
  finally { decisions.delete(id); refresh(true) }
}
function formatExpiry(ms) {
  return ms === null ? '永不过期' : new Date(ms).toLocaleString('zh-CN',{
    year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false
  }) + ' 到期'
}
function localMinute(ms) {
  const d = new Date(ms)
  return new Date(ms - d.getTimezoneOffset()*60000).toISOString().slice(0,16)
}
function editDevice(s) {
  const dialog = $('editor'), form = $('device-form'), input = $('device-name')
  const term = $('validity'), custom = $('expires-at'), hint = $('expiry-help')
  const save = $('save-edit'), error = $('edit-error')
  const original = s.alias || ''
  $('device-source').textContent = s.name + ' · ' + s.client
  input.value = original
  input.placeholder = s.name
  term.value = 'keep'
  custom.value = localMinute(s.expires && s.expires > Date.now()+60000 ? s.expires : Date.now()+30*86400000)
  custom.min = localMinute(Date.now()+60000)
  custom.max = '9999-12-31T23:59'
  const busy = value => {
    save.disabled = input.disabled = term.disabled = $('cancel-edit').disabled = value
    custom.disabled = value || term.value !== 'custom'
  }
  function preview() {
    const value = term.value
    custom.hidden = custom.disabled = value !== 'custom'
    custom.required = !custom.hidden
    hint.className = value === 'never' ? 'warn' : ''
    save.textContent = value === 'never' && s.expires !== null ? '确认永不过期' : '保存'
    save.disabled = value === 'keep' && input.value.trim() === original
    error.hidden = true
    if (value === 'keep') hint.textContent = '当前授权' + (s.expires === null ? '永不过期' : '于 ' + formatExpiry(s.expires))
    else if (value === 'never') hint.textContent = '请仅为自己的设备启用。解除配对可随时收回访问权限。'
    else if (value === 'custom') hint.textContent = '按本机所在时区选择未来的日期和时间。'
    else hint.textContent = '从保存时起计算，预计 ' + formatExpiry(Date.now()+parseInt(value,10)*86400000)
  }
  busy(false)
  preview()
  term.onchange = input.oninput = custom.oninput = preview
  dialog.oncancel = event => { if (decisions.has(s.id)) event.preventDefault() }
  $('cancel-edit').onclick = () => dialog.close()
  form.onsubmit = async event => {
    event.preventDefault()
    if (decisions.has(s.id) || save.disabled) return
    let validity = term.value
    if (validity === 'custom') {
      const ms = new Date(custom.value).getTime()
      if (!Number.isFinite(ms) || ms <= Date.now() || localMinute(ms) !== custom.value) {
        error.textContent = '请选择有效的未来时间。'
        error.hidden = false
        return
      }
      validity = new Date(ms).toISOString()
    }
    decisions.add(s.id)
    seq++
    busy(true)
    try {
      await api('edit',{id:s.id,revision:s.revision,alias:input.value.trim(),validity})
      dialog.close()
      toast('配对设置已保存')
    } catch (e) {
      error.textContent = e.message || '保存失败，请重试。'
      error.hidden = false
    } finally {
      busy(false)
      decisions.delete(s.id)
      refresh(true)
    }
  }
  dialog.showModal()
  input.focus()
  input.select()
}
function confirmRemove(s) {
  const dialog = $('confirm')
  $('dialog-title').textContent = s ? '解除这个配对？' : '解除所有配对？'
  $('dialog-body').textContent = (s ? (s.alias || s.name) + ' · ' + s.client + ' 将失去访问权限。'
    : '所有设备将失去访问权限，待确认的请求和备用配对码也会失效。') + '已提交的任务会继续运行。'
  $('no').onclick = () => dialog.close()
  $('yes').onclick = () => {
    dialog.close()
    change(s ? 'remove' : 'revoke-all', s?.id ?? 'all', s ? '已解除配对' : '已解除全部配对')
  }
  dialog.showModal()
  $('no').focus()
}
function countdown() {
  document.querySelectorAll('time[data-until]').forEach(node => {
    const left = Math.max(0,Math.ceil((Number(node.dataset.until) - Date.now())/1000))
    node.textContent = left ? Math.floor(left/60) + ' 分 ' + left%60 + ' 秒后失效' : '请求已过期'
    if (!left) node.closest('.request').querySelector('.approve').disabled = true
  })
}
function renderRequest(r) {
  const row = el('section','panel request')
  const title = device(r, r.name + ' 请求配对', r.client)
  const time = el('time')
  time.dataset.until = r.expires
  title.querySelector('.detail').append(time)
  const buttons = el('div','buttons')
  buttons.append(action('拒绝','',()=>change('reject',r.id,'已拒绝请求')),
    action('允许配对','approve',()=>change('approve',r.id,'已允许配对')))
  row.append(title, el('div','number',r.number.slice(0,3)+' '+r.number.slice(3)),
    el('p','','请核对手机上的数字。仅在两端一致时允许配对。'), buttons)
  return row
}
let updateState, updatePending = false, reconnectUntil = 0, hasRequests = false
const updateSteps = {
  checking:'正在检查 GitHub 正式版…', downloading:'正在下载更新…',
  verifying:'正在核对安装包…', building:'正在构建配对组件…',
  installing:'正在安装新版插件…', restarting:'正在重启 Relay…', rollback:'正在恢复原版本…'
}
function showNotes(value) {
  const visible = value.phase === 'available'
  $('release-notes').hidden = !visible
  const body = $('release-body')
  const text = visible ? (value.notes || '此版本未提供更新说明。') : ''
  if (body.textContent !== text) {
    body.textContent = text
    body.scrollTop = 0
  }
}
function showUpdate(value) {
  if (!value || updatePending) return
  updateState = value
  showNotes(value)
  const {current,latest,target,phase,busy,message,checkedAt} = value
  const available = phase === 'available'
  const panel = $('update-panel')
  $('version').textContent = 'v' + current
  $('check-update').disabled = !!busy
  $('check-update').textContent = phase === 'checking' ? '检查中…' : '检查更新'
  $('install-update').hidden = !available
  $('install-update').disabled = hasRequests || !available
  let title = updateSteps[phase] || message || ''
  let note = ''
  if (available) {
    title = '发现新版本 v' + latest
    note = hasRequests ? '请先处理待确认的配对请求。' : '升级会短暂重启 Relay，保留已配对设备和 Tailscale 配置。'
  } else if (phase === 'current') {
    title = latest === current ? '已是最新版本' : '本机版本高于 GitHub 正式版'
    note = 'GitHub 正式版 v' + latest + ' · ' + date(checkedAt) + ' 检查'
  } else if (phase === 'succeeded') {
    title = '已升级至 v' + current
    note = '设备无需重新配对。'
  } else if (busy && target) {
    note = '目标版本 v' + target + ' · 完成后会自动重新连接。'
  }
  reconnectUntil = busy && target ? Date.now()+90000 : 0
  panel.hidden = !title
  panel.dataset.phase = phase
  panel.dataset.busy = String(!!busy)
  if ($('update-title').textContent !== title) $('update-title').textContent = title
  if ($('update-note').textContent !== note) $('update-note').textContent = note
}
async function update(install) {
  if (!updateState || updatePending || updateState.busy ||
      (install && (hasRequests || updateState.phase !== 'available'))) return
  updatePending = true
  $('check-update').disabled = $('install-update').disabled = true
  let status
  try {
    const result = await api(install ? 'update/install' : 'update/check',
      {id:install ? updateState.latest : 'latest'})
    status = result.update
  } catch (e) { toast(e.message || '请重新检查更新。') }
  finally {
    updatePending = false
    showUpdate(status || updateState)
    refresh(true)
  }
}
$('check-update').onclick = () => update(false)
$('install-update').onclick = () => update(true)
let previousQr
const handoff = /^#\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(location.hash) ? location.hash : ''
function render(data) {
  const {sessions,requests,phones,online} = data
  const windowsMode = 'tail' in data
  hasRequests = requests.length > 0
  showUpdate(data.update)
  $('host').textContent = data.name
  if (windowsMode) {
    const active = data.tail
    $('network').className = active ? 'online' : 'off'
    $('network').textContent = active ? 'Tailscale 在线' : '私网未连接'
    if ($('health')) $('health').textContent = data.note || ''
    if ($('connect')) $('connect').hidden = !active
    if ($('detail')) $('detail').hidden = !active
    if ($('action-title')) $('action-title').textContent = handoff ? '接力当前会话' : '配对 iPhone'
    if ($('apply')) $('apply').textContent = handoff ? '已配对的手机将打开当前会话。' : '在手机上轻点「请求配对」。'
    if ($('compare')) $('compare').textContent = handoff ? '首次使用请申请配对并核对数字。' : '核对两端的六位数字，再允许配对。'
    address = active ? active.url + handoff : ''
    if (address && previousQr !== address && $('qr') && typeof qrcode === 'function') {
      const qr = qrcode(0, 'M')
      qr.addData(address)
      qr.make()
      $('qr').src = qr.createDataURL(6, 24)
    }
    previousQr = address || 'disabled'
    if ($('phone-url')) $('phone-url').textContent = address
    $('copy').disabled = !active
    $('error').hidden = true
  } else {
    $('network').className = online ? 'online' : 'off'
    $('network').textContent = online ? 'Tailscale 在线' : online === null ? '状态未知' : '私网未连接'
    address = data.address
    $('copy').disabled = false
    const message = !online ? '请检查 Mac 的 Tailscale 连接和 HTTPS 转发。'
      : !phones.length ? '没有找到 iPhone。请先将手机连接至同一 Tailscale 账号，再更新 Relay 的设备列表。'
      : phones.every(p=>p.online === false) ? 'iPhone 暂时离线，请先在手机上连接 Tailscale。' : ''
    $('error').textContent = message
    $('error').hidden = !message
  }
  const view = JSON.stringify(windowsMode ? [sessions,requests] : [sessions,requests,phones])
  if (lastView === view) return
  lastView = view
  $('requests').replaceChildren(...requests.map(renderRequest))
  $('count').textContent = sessions.length
  $('all').hidden = sessions.length < 2
  $('all').onclick = () => confirmRemove(null)
  const rows = sessions.map(s => {
    const label = (s.alias || s.name) + ' · ' + s.client
    const detail = (s.seen ? '上次使用 ' + date(s.seen) : '授权于 ' + date(s.created)) + ' · ' + formatExpiry(s.expires)
    const row = device(s,label,detail)
    const edit = action('编辑','edit',()=>editDevice(s))
    edit.setAttribute('aria-label','编辑 ' + label + ' 的名称和授权有效期')
    const remove = action('解除','remove',()=>confirmRemove(s))
    remove.setAttribute('aria-label','解除 ' + label + ' 的配对')
    const buttons = el('div','session-actions')
    buttons.append(edit,remove)
    row.append(buttons)
    return row
  })
  if (!rows.length) rows.push(device({phone:true},'暂无已配对设备',requests.length ? '请先核对上方的请求' : '配对完成后可在这里管理授权'))
  $('sessions').replaceChildren(...rows)
  countdown()
}

let retryViewAt = 0, disposed = false
function canSwitchView() {
  return !disposed && !decisions.size && !updatePending && !$('editor').open && !$('confirm').open
}
async function syncView(update, n, manual) {
  const current = update?.current
  if (!current || (!manual && current === uiVersion)) return
  if (update.busy || !canSwitchView()) {
    if (manual) toast('请等当前操作完成后再刷新')
    return
  }
  const note = $('update-note')
  const retry = '暂时无法加载新版界面，稍后将自动重试。也可以点击「刷新」。'
  if (current !== uiVersion) {
    $('update-panel').hidden = false
    $('update-title').textContent = '正在加载 v' + current + ' 界面…'
    note.textContent = '设备无需重新配对。'
    if (!manual && Date.now() < retryViewAt) {
      note.textContent = retry
      return
    }
  }
  try {
    if (embedded) {
      const view = await api('view', {version:current})
      if (seq !== n || !canSwitchView()) return
      relaySidebarMount(view, current)
    } else {
      // During an app directory swap the running process and disk can briefly differ.
      if (current !== uiVersion) {
        const page = await fetch('/', {cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(10000)})
        if (!page.ok || !(await page.text()).includes('<meta name="relay-version" content="' + current + '">'))
          throw new Error('新版界面尚未就绪。')
        if (seq !== n || !canSwitchView()) return
      }
      location.reload()
    }
    dispose()
  } catch {
    if (seq !== n) return
    retryViewAt = Date.now() + 10000
    if (current === uiVersion) toast('刷新失败，请稍后重试或重新打开配对管理')
    else note.textContent = retry
  }
}
async function refresh(force = false, manual = false) {
  if (disposed || (!force && (inFlight || decisions.size || (document.hidden && !embedded)))) return
  const n = ++seq
  inFlight = true
  try {
    const data = await api('status')
    if (n !== seq) return
    render(data)
    await syncView(data.update, n, manual)
  } catch (e) {
    if (n !== seq) return
    if (Date.now() < reconnectUntil) {
      $('network').textContent = '正在重连'
      $('network').className = ''
      $('update-title').textContent = '正在重新连接 Relay…'
      return
    }
    $('check-update').disabled = $('install-update').disabled = true
    if ($('qr') && $('connect')) $('connect').hidden = true
    if ($('qr') && $('detail')) $('detail').hidden = true
    $('network').textContent = '连接中断'
    $('network').className = 'off'
    $('error').hidden = false
    $('error').textContent = '暂时无法读取配对状态，请确认本机 Relay 服务正在运行。'
    $('requests').replaceChildren()
    lastView = null
  } finally { if (n === seq) inFlight = false }
}
$('refresh').onclick = async () => {
  const button = $('refresh'), label = $('refresh-label')
  button.disabled = true
  label.textContent = '刷新中…'
  try { await refresh(true, true) }
  finally {
    label.textContent = '刷新'
    button.disabled = false
  }
}
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(address); toast('已复制手机网址') }
  catch { toast(address) }
}
const poll = setInterval(refresh, 2000)
const clock = setInterval(countdown, 1000)
function wake() { if (!document.hidden) refresh() }
document.addEventListener('visibilitychange', wake)
window.addEventListener('pageshow', wake)
window.addEventListener('focus', wake)
function dispose() {
  disposed = true
  seq++
  clearInterval(poll)
  clearInterval(clock)
  clearTimeout(tick)
  document.removeEventListener('visibilitychange', wake)
  window.removeEventListener('pageshow', wake)
  window.removeEventListener('focus', wake)
}
refresh(true)
