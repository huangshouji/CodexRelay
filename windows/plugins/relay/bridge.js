// Runs only in the standalone MCP App. No requests to the phone's HTTPS URL.
const relaySidebarRequest = (() => {
  'use strict'
  const host = window.parent
  const pending = new Map()
  let hostOrigin, ready, confirmation, closed = false, next = 0
  const disconnected = () => new Error('配对管理未连接，请重新打开页面。')
  function post(message) {
    const target = hostOrigin && hostOrigin !== 'null' ? hostOrigin : '*'
    host.postMessage({jsonrpc:'2.0', ...message}, target)
  }
  function rpc(method, params, timeout = 12000) {
    return new Promise((resolve, reject) => {
      if (closed || host === window) return reject(disconnected())
      const id = ++next
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(disconnected())
      }, timeout)
      pending.set(id, {resolve, reject, timer})
      post({id, method, params})
    })
  }
  window.addEventListener('message', event => {
    const msg = event.data
    if (event.source !== host || msg?.jsonrpc !== '2.0' || closed ||
        (hostOrigin !== undefined && event.origin !== hostOrigin)) return
    if (msg.method === 'ui/resource-teardown') {
      closed = true
      for (const entry of pending.values()) {
        clearTimeout(entry.timer)
        entry.reject(disconnected())
      }
      pending.clear()
      post({id:msg.id, result:{}})
      return
    }
    if (msg.method === 'ping') return post({id:msg.id,result:{}})
    if (msg.method) {
      if (msg.id != null) post({id:msg.id,error:{code:-32601,message:'Method not found'}})
      return
    }
    const entry = pending.get(msg.id)
    if (!entry) return
    hostOrigin = event.origin
    pending.delete(msg.id)
    clearTimeout(entry.timer)
    if (msg.error) entry.reject(disconnected())
    else entry.resolve(msg.result)
  })
  async function connect() {
    await rpc('ui/initialize', {
      protocolVersion:'2026-01-26',
      appInfo:{name:'relay-pairing',version:'__RELAY_VERSION__'}, appCapabilities:{}
    })
    post({method:'ui/notifications/initialized',params:{}})
  }
  return async (path, body) => {
    if (!ready) ready = connect().catch(err => { ready = undefined; throw err })
    await ready
    const read = path === 'status'
    if (!read && !confirmation) throw disconnected()
    const edit = path === 'edit'
    const view = path === 'view'
    const result = await rpc('tools/call', {
      name: read ? 'pairing_status' : view ? 'pairing_view' : edit ? 'pairing_edit' : path.startsWith('update/') ? 'relay_update' : 'pairing_action',
      arguments: read ? {} : view ? {version:body.version, confirmation} : edit
        ? {id:body.id, revision:body.revision, alias:body.alias, validity:body.validity, confirmation}
        : {action:path, id:body.id, confirmation}
    }, read || view ? 12000 : 65000)
    if (result?.isError || !result?._meta?.relay) throw new Error('操作未完成，请刷新并检查配对状态。')
    if (read) confirmation = result._meta.confirmation
    return result._meta.relay
  }
})()

// Reloading an embedded resource can replay the host's cached HTML. Keep the
// initialized bridge and stage the installed manager before replacing its DOM.
function relaySidebarMount({template, scripts}, version) {
  const next = new DOMParser().parseFromString(template, 'text/html')
  const marker = 'meta[name="relay-version"]'
  const style = document.getElementById('relay-css')
  const css = next.getElementById('relay-css')
  if (!css || !style || next.querySelector(marker)?.content !== version ||
      next.querySelector('script') || !Array.isArray(scripts) || !scripts.length)
    throw new Error('新版界面不完整。')

  const script = document.createElement('script')
  script.textContent = 'document.currentScript.mount = function () {\n' + scripts.join('\n;\n') + '\n}'
  document.head.append(script)
  script.remove()
  if (typeof script.mount !== 'function') throw new Error('无法加载新版界面。')

  const body = document.body
  const meta = document.querySelector(marker)
  const previous = meta.content
  try {
    meta.content = version
    style.replaceWith(css)
    body.replaceWith(next.body)
    script.mount()
  } catch (error) {
    meta.content = previous
    css.replaceWith(style)
    document.body.replaceWith(body)
    throw error
  }
}
