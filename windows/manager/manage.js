'use strict'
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
function confirmRemove(s) {
  const dialog = $('confirm')
  $('dialog-title').textContent = s ? '解除这个配对？' : '解除所有配对？'
  $('dialog-body').textContent = (s ? s.name + ' 的' + s.client + '将失去访问权限。'
    : '所有设备将失去访问权限，待确认的请求也会失效。') + '已提交的任务会继续运行。'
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
let route='lan', latest, previous
const handoff=/^#\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(location.hash)?location.hash:''
for (const name of ['lan','tail']) $(name).onclick=()=>{route=name;if(latest)render(latest)}
function render(data){
  latest=data
  const {sessions,requests,lan,tail}=data
  if(!previous && (data.mode==='tail'||(!lan && tail)))route='tail'
  const active=route==='lan'?lan:tail
  const local=route==='lan'
  $('tail').setAttribute('aria-pressed',String(!local))
  $('lan').setAttribute('aria-pressed',String(local))
  $('network').className=active?'online':'off'
  $('network').textContent=active?(local?'局域网可用':'Tailscale 可用'):'入口暂停'
  $('host').textContent=data.name
  const attempts=lan?.attempts||[]
  const last=attempts.at(-1)
  let hint='等待局域网设备连接。'
  if(last){
    const stamp=new Date(last.at).toLocaleTimeString('zh-CN',{hour12:false})
    const messages={tcp:'已收到连接，正在建立 HTTPS。',outside:'来源不在允许的局域网范围内。',tls:'HTTPS 已连接。',tlsError:'HTTPS 握手未完成，请检查手机端的证书提示。',page:'已响应网页请求。',session:'已响应连接检查。',pair:'已收到配对申请。',http:'已响应手机端请求。'}
    hint=stamp+' · '+(typeof last.code==='number'&&last.code>=400?'请求返回 HTTP '+last.code+'。':messages[last.stage]||'已收到请求。')
  }
  const scope=lan?.routed?'手机入口允许 192.168.*.* 访问。':'手机入口仅允许当前子网访问。'
  $('health').textContent=local?(data.mode==='tail'?'已切换至 Tailscale 私网。':scope+hint):data.note
  $('connect').hidden=$('detail').hidden=!active
  $('certificate').hidden=!local
  $('scan').textContent=local?'连接可访问本机的 Wi-Fi，扫码并核对证书。':'打开 iPhone 上的 Tailscale，扫码连接。'
  $('action-title').textContent=handoff?'接力当前会话':'配对 iPhone'
  $('apply').textContent=handoff?'已配对的手机将打开当前会话。':'在手机上轻点「请求配对」。'
  $('compare').textContent=handoff?'首次使用请申请配对并核对数字。':'核对两端的六位数字，再允许配对。'
  $('fingerprint').textContent=lan?.fingerprint||''
  address=active?active.url+handoff:''
  if(address && previous!==address) {
    const qr=qrcode(0,'M')
    qr.addData(address)
    qr.make()
    $('qr').src=qr.createDataURL(6,24)
  }
  previous=address||'disabled'
  $('phone-url').textContent=address
  $('copy').disabled=!active
  $('tip').textContent=local?'局域网授权绑定手机 IP，地址改变后需重新配对。':'请使用已登记的 iPhone，在 Tailscale 显示已连接后用相机扫码。无需安装根证书。'
  const message=active?'':local?(data.mode==='tail'?'局域网直连已暂停。请切换到 Tailscale 扫码。':'当前网络与安装时不同，或证书已过期。请检查网络连接和电脑地址。'):'请在运行目录执行 node tailscale-setup.mjs 检查私网设置。'
  $('error').textContent = message
  $('error').hidden = !message
  const view = JSON.stringify([sessions,requests])
  if (lastView === view) return
  lastView = view
  $('requests').replaceChildren(...requests.map(renderRequest))
  $('count').textContent = sessions.length
  $('all').hidden = sessions.length < 2
  $('all').onclick = () => confirmRemove(null)
  const rows = sessions.map(s => {
    const label = s.name + ' · ' + s.client
    const detail = (s.seen ? '上次使用 ' + date(s.seen) : '授权于 ' + date(s.created)) + ' · 到期 ' + date(s.expires)
    const row = device(s,label,detail)
    const remove = action('解除','remove',()=>confirmRemove(s))
    remove.setAttribute('aria-label','解除 ' + label + ' 的配对')
    row.append(remove)
    return row
  })
  if (!rows.length) rows.push(device({phone:true},'暂无已配对设备',requests.length ? '请先核对上方的请求' : '配对完成后可在这里管理授权'))
  $('sessions').replaceChildren(...rows)
  countdown()
}

async function refresh(force = false) {
  if (!force && (document.hidden || inFlight || decisions.size)) return
  const n = ++seq
  inFlight = true
  try {
    const data = await api('status')
    if (n === seq) render(data)
  } catch (e) {
    if (n !== seq) return
    $('connect').hidden=$('detail').hidden=true
    $('network').textContent = '连接中断'
    $('network').className = 'off'
    $('error').hidden = false
    $('error').textContent = '暂时无法读取配对状态，请确认本机 Relay 服务正在运行。'
    $('requests').replaceChildren()
    latest=null
    lastView = null
  } finally { if (n === seq) inFlight = false }
}
$('refresh').onclick = () => refresh(true)
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(address); toast('已复制手机网址') }
  catch { toast(address) }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(true) })
setInterval(refresh, 2000)
setInterval(countdown, 1000)
refresh(true)
