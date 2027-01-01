import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { State, sha, jsonWrite, day } from '../lib/state.mjs'
import { managerServer } from '../lib/manager.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'relay-pair-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  return new State(dir)
}
const phone='iphone', mac='mac'
const config={host:'mac.test.ts.net:7449',name:'Demo',devices:[{id:mac,name:'Demo'},{id:phone,name:'Phone'}]}
const network = async () => ({online:true,peers:[]})
async function serving(t,server) {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const origin='http://127.0.0.1:'+server.address().port
  return (path, body, extra={})=>fetch(origin+path,{
    headers:{'X-Relay-Manager':'1',Origin:origin,'Content-Type':'application/json',...extra},
    method: body?'POST':'GET',body: body?JSON.stringify(body):undefined
  })
}

test('a phone must be approved on Mac, and only that phone can use its unique key', async t=>{
  const state=fixture(t)
  const manager=await serving(t,managerServer(config,state,{network,verify:async()=>true}))
  const ticket=state.requestPair(phone,'Safari')
  const bearer='Bearer '+ticket.key
  assert.equal(state.authenticate(bearer,phone),null)
  assert.equal(state.pairStatus(mac,ticket.key).status,'closed')
  assert.equal(state.pairStatus(phone,ticket.key).status,'pending')
  assert.equal((await manager('/approve',{id:ticket.number})).status,409)
  const view=await (await manager('/status')).json()
  assert.equal(view.requests[0].number,ticket.number)
  assert.ok(!JSON.stringify(view).includes(ticket.key))
  assert.ok(!JSON.stringify(view).includes(sha(ticket.key)))
  const id=view.requests[0].id
  assert.equal((await manager('/approve',{id})).status,200)
  assert.equal((await manager('/approve',{id})).status,409)
  assert.equal(state.pairStatus(phone,ticket.key).status,'approved')
  assert.equal(state.authenticate(bearer,mac),null)
  assert.ok(state.authenticate(bearer,phone))
  assert.ok(!readFileSync(state.file,'utf8').includes(ticket.key))
  const second=state.pair(state.newPin(),phone)
  const list=await (await manager('/status')).json()
  assert.equal(list.sessions.length,2)
  assert.ok(!JSON.stringify(list).includes(sha(ticket.key)))
  assert.equal((await manager('/remove',{id:list.sessions[0].id})).status,200)
  assert.equal(state.authenticate(bearer,phone),null)
  assert.ok(state.authenticate('Bearer '+second,phone))
})

test('one Home Screen token shares the approved browser grant, edits and revocation across restarts', async t=>{
  const state=fixture(t)
  const manager=await serving(t,managerServer(config,state,{network,verify:async()=>true}))
  const browser=state.requestPair(phone,'Safari').key
  const auth='Bearer '+browser
  assert.equal(state.prepareHome(state.authenticate(auth,phone)),null)
  state.decide([...state.requests.keys()][0],true)
  const grant=state.authenticate(auth,phone)
  const expires=grant.expires
  const key=state.prepareHome(grant)
  assert.equal(state.claimHome(key,mac),null)
  assert.equal(state.authenticate('Bearer '+key,phone),null)
  const token=state.claimHome(key,phone)
  assert.ok(token && token!==browser && token!==key)
  assert.equal(state.claimHome(key,phone),null)
  assert.equal(state.prepareHome(grant),null)
  assert.equal(state.authenticate('Bearer '+token,mac),null)
  assert.equal(state.authenticate('Bearer '+token,phone),grant)
  const view=await (await manager('/status')).json()
  assert.equal(view.sessions.length,1)
  assert.equal(view.sessions[0].client,'Safari + 主屏幕')
  assert.equal(view.sessions[0].expires,expires)
  assert.ok(!JSON.stringify(view).includes(sha(token)))
  for(const secret of [token,browser,key]) assert.ok(!readFileSync(state.file,'utf8').includes(secret))
  state.editSession({id:grant.id,revision:0,alias:'iPhone',validity:'1d'})
  const restored=new State(join(state.file,'..'))
  const home=restored.authenticate('Bearer '+token,phone)
  assert.equal(home,restored.authenticate(auth,phone))
  assert.equal(home.alias,'iPhone')
  assert.ok(home.expires<expires)
  restored.logout(home)
  assert.equal(restored.authenticate(auth,phone),null)
  assert.equal(restored.authenticate('Bearer '+token,phone),null)
})

test('Home Screen tickets cannot outlive their browser grant, timeout, replacement or server', t=>{
  const state=fixture(t)
  const pair=client=>state.authenticate('Bearer '+state.pair(state.newPin(),phone,client),phone)
  assert.equal(state.prepareHome(pair('主屏幕')),null)
  const grant=pair('Safari')
  const first=state.prepareHome(grant)
  const next=state.prepareHome(grant)
  assert.equal(state.claimHome(first,phone),null)
  assert.equal(new State(join(state.file,'..')).claimHome(next,phone),null)
  state.homeTickets.get(grant).expires=0
  assert.equal(state.claimHome(next,phone),null)
  const key=state.prepareHome(grant)
  grant.expires=Date.now()-1
  assert.equal(state.claimHome(key,phone),null)
  for(const all of [false,true]){
    const s=pair('Safari')
    const ticket=state.prepareHome(s)
    if(all) state.revoke()
    else state.logout(s)
    assert.equal(state.claimHome(ticket,phone),null)
    assert.equal(state.homeTickets.size,0)
  }
})

test('rejected, cancelled, expired, and globally revoked requests cannot be used', t=>{
  const state=fixture(t)
  for (const mode of ['reject','cancel','expire','revoke']) {
    const req=state.requestPair(phone,'主屏幕')
    const [id]=state.requests.keys()
    if (mode==='reject') state.decide(id,false)
    if (mode==='cancel') state.pairStatus(phone,req.key,true)
    if (mode==='expire') state.requests.get(id).expires=0
    if (mode==='revoke') state.revoke()
    assert.throws(()=>state.decide(id,true),{status:409})
    assert.equal(state.pairStatus(phone,req.key).status,'closed')
    assert.equal(state.authenticate('Bearer '+req.key,phone),null)
  }
})

test('local manager rejects foreign origins, forwarded requests and other Mac users', async t=>{
  const state=fixture(t)
  const api=await serving(t,managerServer(config,state,{network,verify:async()=>true}))
  const bad=await serving(t,managerServer(config,state,{network,verify:async()=>false}))
  assert.equal((await bad('/status')).status,403)
  assert.equal((await api('/status',null,{'X-Forwarded-For':'100.76.1.1'})).status,403)
  assert.equal((await api('/status',null,{'X-Relay-Manager':''})).status,403)
  assert.equal((await api('/revoke-all',{},{Origin:'https://evil.invalid'})).status,403)
  assert.equal((await api('/revoke-all',{},{'Sec-Fetch-Site':'cross-site'})).status,403)
  assert.equal((await api('/pin',{})).status,404)
  assert.equal((await api('/api/threads')).status,403)
  assert.equal((await api('/')).status,200)
})

test('grants from the previous version are individually removable with their tokens intact', t=>{
  const old=fixture(t)
  const token='x'.repeat(43)
  jsonWrite(old.file,{sessions:[{hash:sha(token),device:phone,expires:Date.now()+day}],receipts:{}})
  const s=new State(join(old.file,'..'))
  const previous=s.authenticate('Bearer '+token,phone)
  assert.ok(previous.id)
  assert.ok(previous.created)
  s.logout(previous)
  assert.equal(s.authenticate('Bearer '+token,phone),null)
})

test('editing is per pairing, persistent and independent of the device identity',async t=>{
  const state=fixture(t)
  const manager=await serving(t,managerServer(config,state,{network,verify:async()=>true}))
  const bearer='Bearer '+state.pair(state.newPin(),phone,'Safari')
  const other='Bearer '+state.pair(state.newPin(),phone,'App')
  const view=async()=> (await (await manager('/status')).json()).sessions
  const [before,second]=await view()
  assert.equal(before.expires-before.created,30*day)
  const edit={id:before.id,alias:'  随身手机 📱 ',revision:0,validity:'keep'}
  assert.equal((await manager('/edit',edit)).status,200)
  const [named,untouched]=await view()
  assert.equal(named.alias,'随身手机 📱')
  assert.equal(named.name,before.name)
  assert.equal(named.expires,before.expires)
  assert.equal(named.revision,1)
  assert.deepEqual(untouched,second)
  assert.equal((await manager('/edit',edit)).status,409)
  assert.equal((await manager('/edit',{...edit,revision:1,validity:'never'})).status,200)
  assert.equal((await view())[0].expires,null)
  const restarted=new State(join(state.file,'..'))
  assert.equal(restarted.authenticate(bearer,mac),null)
  assert.equal(restarted.authenticate(bearer,phone).alias,named.alias)
  assert.ok(restarted.authenticate(other,phone))
  const active=restarted.authenticate(bearer,phone)
  restarted.logout(active)
  assert.equal(restarted.authenticate(bearer,phone),null)
  assert.ok(restarted.authenticate(other,phone))
  assert.throws(()=>restarted.editSession({...edit,revision:2,validity:'never'}),{status:409})
})

test('permanent and timed grants can be changed back, but expired grants stay closed',t=>{
  const state=fixture(t)
  const header='Bearer '+state.pair(state.newPin(),phone)
  const s=state.authenticate(header,phone)
  const edit=(validity,alias='')=>state.editSession({id:s.id,revision:s.revision||0,alias,validity})
  edit('never','个人手机')
  assert.equal(state.authenticate(header,phone),s)
  for (const days of [1,7,30,90,180,365]) {
    const start=Date.now()
    edit(days+'d')
    assert.ok(s.expires>=start+days*day && s.expires<=Date.now()+days*day)
    assert.equal(s.alias,'')
  }
  const target=Date.now()+day*2
  edit(new Date(target).toISOString())
  assert.equal(s.expires,target)
  s.expires=Date.now()-1
  assert.equal(state.authenticate(header,phone),null)
  assert.throws(()=>edit('never'),{status:409})
  assert.equal(state.data.sessions.length,0)
})

test('local edits validate origin, fields, time and persistence before changing access',async t=>{
  const state=fixture(t)
  const manager=await serving(t,managerServer(config,state,{network,verify:async()=>true}))
  state.pair(state.newPin(),phone)
  const snapshot=structuredClone(state.data.sessions)
  const edit={id:snapshot[0].id,alias:'测试',revision:0,validity:'never'}
  assert.equal((await manager('/edit',edit,{Origin:'https://other.example'})).status,403)
  assert.equal((await manager('/edit',edit,{'X-Relay-Manager':'0'})).status,403)
  for(const patch of [{id:'invalid'},{alias:'x'.repeat(49)},{alias:'a\nb'},{alias:'\u202e'},
    {alias:null},{device:mac},{revision:-1},{validity:0},{validity:'0d'},{validity:'forever'},
    {validity:new Date(0).toISOString()},{validity:'2037-02-31T00:00:00.000Z'}])
    assert.equal((await manager('/edit',{...edit,...patch})).status,400)
  state.file=join(state.file,'unwritable')
  assert.equal((await manager('/edit',edit)).status,500)
  assert.deepEqual(state.data.sessions,snapshot)
})
