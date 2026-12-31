import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, cpSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext, Script } from 'node:vm'
import { managerServer } from '../lib/manager.mjs'
import { createUpdater } from '../lib/updates.mjs'
import { State } from '../lib/state.mjs'
import { makeHandler } from '../plugins/relay/sidebar.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'relay-sidebar-'))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  return root
}

test('standalone global entry opens with empty args and self-contained assets, no device actions', async t => {
  const root = fixture(t)
  cpSync(new URL('../manager',import.meta.url), join(root,'manager'), {recursive:true})
  cpSync(new URL('../../manager/manage.js',import.meta.url), join(root,'manager/manage.js'))
  cpSync(new URL('../../public',import.meta.url), join(root,'public'), {recursive:true})
  const handle = makeHandler(assert.fail, root)
  const {tools} = await handle('tools/list')
  const [tool] = tools
  assert.equal(tool.title,'配对管理')
  assert.ok(tool.icons[0].src.startsWith('data:image/png'))
  assert.deepEqual(tool._meta['openai/ui'].entrypoints,[{type:'global'}])
  assert.deepEqual(tools.flatMap(item=>item._meta.ui.entrypoints || []),[{type:'global'}])
  assert.ok(tools.every(item=>item._meta.ui.visibility.join() === 'app'))
  assert.deepEqual(await handle('tools/call',{name:tool.name,arguments:{}}),{content:[]})
  const uri = tool._meta.ui.resourceUri
  const {contents:[page]} = await handle('resources/read',{uri})
  assert.equal(page.mimeType,'text/html;profile=mcp-app')
  assert.ok(page.text.includes('id="refresh-label">刷新</span>'))
  assert.match(page.text,/<title>配对管理<\/title>/)
  assert.ok(page.text.includes('qr.createDataURL'))
  assert.doesNotMatch(page.text,/(src|href)="\/|ui\/message|update-model-context|__RELAY_VERSION__/)
  const scripts = [...page.text.matchAll(/<script>([^]*?)<\/script>/g)]
  assert.equal(scripts.length,3)
  assert.ok(scripts[2][1].includes('return relaySidebarRequest(path, body)'))
  for (const [,script] of scripts) new Script(script)
  await assert.rejects(handle('resources/read',{uri:'file:///tmp/other'}), {code:-32602})
})

test('manager actions require an app handle, a fixed action and a valid target',async () => {
  const calls=[]
  const handle=makeHandler(async path=>{calls.push(path); return {sessions:[]}})
  const read=await handle('tools/call',{name:'pairing_status',arguments:{}})
  assert.deepEqual(read.content,[])
  const {confirmation}=read._meta
  for (const args of [
    {action:'revoke-all',id:'all'}, {action:'revoke-all',id:'all',confirmation:'bad'},
    {action:'remove',id:'all',confirmation}, {action:'../remove',id:'all',confirmation},
    {action:'approve',id:'123456',confirmation}, {action:'revoke-all',id:'all',confirmation,url:'evil'}
  ]) await assert.rejects(handle('tools/call',{name:'pairing_action',arguments:args}),{code:-32602})
  await assert.rejects(handle('tools/call',{name:'thread/send',arguments:{}}),{code:-32602})
  for (const args of [
    {action:'update/check',id:'latest'}, {action:'update/check',id:'latest',confirmation,url:'other'},
    {action:'update/install',id:'../test',confirmation}, {action:'update/check',id:'other',confirmation}
  ]) await assert.rejects(handle('tools/call',{name:'relay_update',arguments:args}),{code:-32602})
  const edit={id:'11111111-1111-4111-8111-111111111111',revision:0,alias:'手机',validity:'never',confirmation}
  for(const bad of [{confirmation:'wrong'},{id:'other'},{alias:7},{validity:'0d'},{revision:null},{url:'other'}])
    await assert.rejects(handle('tools/call',{name:'pairing_edit',arguments:{...edit,...bad}}),{code:-32602})
  assert.deepEqual(calls,['status'])
})

test('app bridge uses only local manager RPC, including approve, reject, remove and revoke all', async t => {
  const dir=fixture(t)
  const state = new State(dir)
  const config={host:'mac.example.ts.net:7449',name:'Demo',devices:[{id:'mac'},{id:'phone'}]}
  let checks=0
  let installs=0
  const updates=createUpdater({version:'1.6.0',file:join(dir,'update.json'),start:()=>installs++,latest:async()=>{
    checks++
    return {version:'1.7.0',notes:'新增更新内容。'}
  }})
  const server=managerServer(config,state,{updates,verify:async()=>true,network:async()=>({online:true,peers:[]})})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const origin='http://127.0.0.1:'+server.address().port
  const handle=makeHandler(async (path,body) => {
    const r=await fetch(origin+'/'+path,{method:body?'POST':'GET',body:body && JSON.stringify(body),
      headers:{Origin:origin,'Content-Type':'application/json','X-Relay-Manager':'1'}})
    if (path==='update/install' && r.status===409) throw new Error('Install blocked')
    assert.equal(r.status,path.startsWith('update/')?202:200)
    return r.json()
  })
  const messages=[]
  let receive
  const host={postMessage:async ({id,method,params},target) => {
    messages.push(method)
    if (method==='ui/notifications/initialized') return
    const result=method==='ui/initialize' ? {} : await handle(method,params)
    const reply={source:host,origin:'https://host.example',data:{jsonrpc:'2.0',id,result}}
    receive({...reply,source:{},data:{jsonrpc:'2.0',id,error:{}}})
    if (method!=='ui/initialize') {
      assert.equal(target,reply.origin)
      receive({...reply,origin:'https://other.example',data:{jsonrpc:'2.0',id,error:{}}})
    }
    receive(reply)
  }}
  const script=readFileSync(new URL('../../plugins/relay/bridge.js',import.meta.url),'utf8')
  const api=runInNewContext(script+'\nrelaySidebarRequest',{
    window:{parent:host,addEventListener:(_,fn)=>{receive=fn}},setTimeout,clearTimeout
  })
  const first=state.requestPair('phone','Safari')
  const initial=await api('status')
  assert.equal(initial.requests[0].number,first.number)
  assert.equal(initial.update.phase,'idle')
  assert.equal(checks,0)
  assert.equal((await api('update/check',{id:'latest'})).update.phase,'checking')
  const next=(await api('status')).update
  assert.equal(next.phase,'available')
  assert.equal(next.notes,'新增更新内容。')
  assert.equal(checks,1)
  await assert.rejects(api('update/install',{id:'1.7.0'}),/操作未完成/)
  assert.equal(installs,0)
  assert.ok(!JSON.stringify(initial).includes(first.key))
  assert.equal(state.data.sessions.length,0)
  await api('reject',{id:initial.requests[0].id})
  assert.equal(state.pairStatus('phone',first.key).status,'closed')
  const second=state.requestPair('phone','App')
  await api('approve',{id:(await api('status')).requests[0].id})
  assert.equal(state.pairStatus('phone',second.key).status,'approved')
  const paired=(await api('status')).sessions[0]
  await api('edit',{id:paired.id,revision:paired.revision,alias:'主屏幕',validity:'never'})
  const saved=(await api('status')).sessions[0]
  assert.equal(saved.alias,'主屏幕')
  assert.equal(saved.expires,null)
  await api('remove',{id:paired.id})
  assert.equal(state.data.sessions.length,0)
  state.pair(state.newPin(),'phone')
  state.pair(state.newPin(),'phone')
  assert.equal((await api('status')).sessions.length,2)
  await api('revoke-all',{id:'all'})
  assert.equal((await api('status')).sessions.length,0)
  await assert.rejects(api('update/install',{id:'9.9.9'}),/操作未完成/)
  assert.equal(installs,0)
  assert.equal((await api('update/install',{id:'1.7.0'})).update.phase,'downloading')
  assert.equal(installs,1)
  assert.deepEqual([...new Set(messages)],['ui/initialize','ui/notifications/initialized','tools/call'])
})

test('sidebar refresh reads only matching, installed assets after the service restarts', async t => {
  const root = fixture(t)
  cpSync(new URL('../manager',import.meta.url), join(root,'manager'), {recursive:true})
  cpSync(new URL('../../manager/manage.js',import.meta.url), join(root,'manager/manage.js'))
  cpSync(new URL('../../public',import.meta.url), join(root,'public'), {recursive:true})
  writeFileSync(join(root,'manager/address.png'), 'fixture-qr')
  const version = JSON.parse(readFileSync(new URL('../package.json',import.meta.url))).version
  const update = {current:version, busy:true, notes:'private-test-notes'}
  const handle = makeHandler(async path => {
    assert.equal(path,'status')
    return {update}
  }, root)
  const {confirmation} = (await handle('tools/call',{name:'pairing_status'}))._meta
  const view = args => handle('tools/call',{name:'pairing_view',arguments:{version,confirmation,...args}})
  for (const args of [{confirmation:'bad'},{version:'../other'},{url:'https://example.com'}])
    await assert.rejects(view(args), {code:-32602})
  assert.equal((await view()).isError,true)
  update.busy = false
  assert.equal((await view({version:'0.0.1'})).isError,true)
  const file = join(root,'manager/index.html')
  const original = readFileSync(file,'utf8')
  writeFileSync(file,original.replace(version,'0.0.1'))
  assert.equal((await view()).isError,true)
  writeFileSync(file,original.replace('<h1>','<h1>updated-'))
  const result = await view()
  assert.deepEqual(result.content,[])
  const {template,scripts} = result._meta.relay
  assert.match(template,/<h1>updated-/)
  assert.doesNotMatch(template,/<script|(?:src|href)="\//)
  assert.doesNotMatch(JSON.stringify(result),/private-test-notes|ui\/initialize/)
  assert.equal(scripts.at(-1),readFileSync(join(root,'manager/manage.js'),'utf8'))
  new Script('document.currentScript.mount = function(){\n'+scripts.join('\n;\n')+'\n}')
})
