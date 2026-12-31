import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { setImmediate as settle } from 'node:timers/promises'

// Exercise the installed manager's polling and manual refresh without a real
// Codex profile, device, browser or GitHub update request.
function manager(platform, sidebar) {
  const source = readFileSync(new URL('../manager/manage.js',import.meta.url),'utf8')
  const update = {current:'1.0.0', latest:'1.1.0', phase:'available'}
  const data = {name:'demo', phones:[], requests:[], sessions:[], update,
    ...(platform ? {tail:{url:'https://demo.ts.net:7449/'}, note:'ok'} : {})}
  const elements = new Map(), timers = new Map(), events = new Map()
  const element = () => ({dataset:{}, classList:{add(){}}, setAttribute(){}, append(){}, replaceChildren(){}})
  function get(id) {
    if (!elements.has(id)) elements.set(id,element())
    return elements.get(id)
  }
  const page = {
    addEventListener:(key,fn) => events.set(key,fn),
    removeEventListener:key => events.delete(key),
    createElement:element, createElementNS:element, getElementById:get,
    querySelector:() => ({content:'1.0.0'}), querySelectorAll:() => []
  }
  const calls = []
  let disk = '1.0.0', now = Date.now()
  const app = {
    Date:class extends Date { static now() { return now } },
    window:page, document:page, location:{hash:'',reload:() => calls.push('reload')},
    AbortSignal, setTimeout, clearTimeout,
    qrcode: () => ({ addData(){}, make(){}, createDataURL: () => 'data:image/png;base64,ok' }),
    setInterval:(fn,ms) => {timers.set(ms,fn); return ms},
    clearInterval:ms => timers.delete(ms),
    fetch:async path => {
      if (path === '/status') return {ok:true,json:async () => data}
      assert.equal(path,'/')
      return {ok:true,text:async () => '<meta name="relay-version" content="'+disk+'">'}
    }
  }
  if (sidebar) {
    page.hidden = true
    app.relaySidebarRequest = async (path, body) => {
      if (path === 'status') return data
      assert.equal(path,'view')
      return {version:body.version}
    }
    app.relaySidebarMount = (view,version) => {
      assert.equal(view.version,version)
      calls.push('mount '+version)
    }
  }
  runInNewContext(source,app)
  return {get,update,calls,timers,events,poll:timers.get(2000),install:v => {disk=v},advance:ms => {now+=ms}}
}

for (const platform of ['','windows/']) {
  const name = platform ? 'Windows' : 'macOS'
  test(name+' sidebar switches once after upgrade, defers during editing and disposes previous timers',async () => {
    const {get,update,calls,timers,events,poll} = manager(platform,true)
    await settle()
    await poll()
    Object.assign(update,{current:'1.1.0',phase:'restarting',busy:true})
    await poll()
    Object.assign(update,{phase:'succeeded',busy:false})
    get('editor').open = true
    await poll()
    get('editor').open = false
    get('confirm').open = true
    await poll()
    assert.deepEqual(calls,[])
    get('confirm').open = false
    await poll()
    await poll()
    assert.deepEqual(calls,['mount 1.1.0'])
    assert.equal(timers.size+events.size,0)
  })
  test(name+' browser upgrade waits for matching files and rechecks on focus',async () => {
    const {update,events,poll,install,calls,advance} = manager(platform,false)
    await settle()
    Object.assign(update,{current:'1.1.0',phase:'succeeded'})
    await poll()
    assert.deepEqual(calls,[])
    install('1.1.0')
    events.get('focus')()
    await settle()
    assert.deepEqual(calls,[])
    advance(10000)
    events.get('focus')()
    await settle()
    assert.deepEqual(calls,['reload'])
  })
  test(name+' refresh button reloads even when already up to date',async () => {
    for (const sidebar of [false,true]) {
      const {get,calls,poll,update} = manager(platform,sidebar)
      await settle()
      update.phase = 'succeeded'
      await poll()
      assert.deepEqual(calls,[])
      await get('refresh').onclick()
      assert.deepEqual(calls,[sidebar?'mount 1.0.0':'reload'])
    }
  })
}
