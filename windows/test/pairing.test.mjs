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
