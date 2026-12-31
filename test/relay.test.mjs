import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { request } from 'node:http'
import { State } from '../lib/state.mjs'
import { Threads } from '../lib/threads.mjs'
import { webServer } from '../lib/http.mjs'

const threadId = randomUUID()
const thread = { id:threadId, source:'vscode', cwd:'/demo/app', preview:'hello', name:'Demo',
  updatedAt:1, status:{type:'notLoaded'} }
const params = () => ({ requestId: randomUUID(), text: 'test input' })
const entry = (t, id, text) => ({ type:t, id, text })
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'relay-unit-'))
  t.after(() => rmSync(dir, { recursive:true, force:true }))
  const state = new State(dir)
  const calls = []
  const items = []
  const rpc = { async call(method, args) {
    calls.push([method, args])
    if (method === 'thread/list') return { data:[thread, {...thread,id:randomUUID(),parentThreadId:threadId}] }
    if (method === 'thread/queue/list') return { data:items }
    if (method === 'thread/queue/add') {
      const q = { id:randomUUID(), ...args }
      items.push(q)
      if (rpc.drop) throw new Error('Connection lost')
      return { queuedSubmission:q }
    }
    if (method === 'thread/queue/delete') {
      const index=items.findIndex(x=>x.id===args.queuedSubmissionId)
      if (index>=0) items.splice(index,1)
      return {deleted:index>=0}
    }
    if (method === 'thread/turns/list') return { data:rpc.turns ?? [], nextCursor:'older' }
    if (method === 'thread/items/list') return { data: [{item:entry('agentMessage','live','Working')}] }
    throw new Error('Unexpected call ' + method)
  }}
  const threads = new Threads(rpc, state, () => {})
  t.after(() => threads.timers.forEach(clearTimeout))
  return {threads,state,rpc,calls,items,dir}
}

test('one-use PIN expires, locks on five bad attempts, token is device-bound, persisted hashed and revocable', t => {
  const {state,dir} = fixture(t)
  const first = state.newPin()
  for (let i=0; i<5; i++) assert.throws(() => state.pair('bad','phone'), {status:403})
  assert.throws(() => state.pair(first,'phone'), {status:403})
  const expired = state.newPin()
  state.pin.expires = Date.now()-1
  assert.throws(() => state.pair(expired,'phone'), {status:403})
  const pin = state.newPin()
  const token = state.pair(pin,'phone')
  assert.throws(() => state.pair(pin,'phone'), {status:403})
  const saved = new State(dir)
  const header = 'Bearer ' + token
  // Windows uses directory ACLs instead of POSIX owner permission bits.
  if (process.platform !== 'win32') assert.equal(statSync(state.file).mode & 0o777, 0o600)
  assert.ok(!readFileSync(state.file,'utf8').includes(token))
  assert.equal(saved.authenticate(header,'mac'),null)
  assert.ok(saved.authenticate(header,'phone'))
  saved.revoke()
  assert.equal(new State(dir).authenticate(header,'phone'), null)
})

test('only current account and interactive threads, chronological page, no raw tools or hidden messages', async t => {
  const {threads,rpc,calls} = fixture(t)
  rpc.turns = [
    {id:'b',status:'completed',items:[
      entry('agentMessage','a','text'),
      {...entry('agentMessage','b','private'),moderation:{display:{mode:'hide'}}},
      entry('reasoning','c','private'),entry('commandExecution','d','private')]},
    {id:'a',status:'completed',items:[{type:'userMessage',id:'1',content:[{type:'text',text:'start'}]}]}
  ]
  assert.equal((await threads.list()).threads.length,1)
  assert.equal(calls[0][1].currentAccountOnly,true)
  assert.equal(calls[0][1].archived,false)
  const page = await threads.detail(threadId)
  assert.deepEqual(page.messages.map(m=>m.text),['start','text','［此内容不可显示］'])
  assert.equal(page.nextCursor,'older')
  assert.equal(page.thread.project,'app')
  assert.doesNotMatch(JSON.stringify(page),/private/)
  await assert.rejects(threads.detail(randomUUID()),{status:404})
  await assert.rejects(threads.send('../bad',params()),{status:400})
  await assert.rejects(threads.send(threadId,{...params(),text:'X'.repeat(16001)}),{status:400})
  assert.ok(!calls.some(([m]) => m==='thread/resume' || m==='thread/queue/add'))
  rpc.turns = [{id:'live',status:'interrupted',startedAt:Date.now()/1000,completedAt:null,items:[]}]
  const live = await threads.detail(threadId)
  assert.equal(live.thread.status,'active')
  assert.equal(live.messages.at(-1).text,'Working')
})

test('concurrent retry, restart, content mismatch, scoped cancellation and native queue', async t => {
  const {threads,items,calls,dir,rpc,state} = fixture(t)
  const data=params()
  await Promise.all([threads.send(threadId,data),threads.send(threadId,data)])
  assert.equal(items.length,1)
  assert.equal(items[0].clientUserMessageId,data.requestId)
  assert.ok(!readFileSync(state.file,'utf8').includes(data.text))
  const again = new Threads(rpc,new State(dir),()=>{})
  assert.ok((await again.send(threadId,data)).queued)
  await assert.rejects(threads.send(threadId,{...data,text:'other'}),{status:409})
  items.push({id:'other',input:[{type:'text',text:'from Mac'}]})
  await assert.rejects(threads.cancel(threadId,'other'),{status:409})
  await threads.cancel(threadId,items[0].id)
  assert.equal(items.length,1)
  assert.equal(items[0].id,'other')
  assert.equal((await threads.send(threadId,data)).queued,false)
  assert.equal(calls.filter(([m])=>m==='thread/queue/add').length,1)
})

test('ambiguous lost response never re-enqueues and can be reconciled by original client ID', async t => {
  const {threads,items,rpc,calls}=fixture(t)
  const data=params()
  rpc.drop=true
  await assert.rejects(threads.send(threadId,data),{status:409})
  assert.equal((await threads.send(threadId,data)).queued,true)
  items.pop()
  await assert.rejects(threads.send(threadId,data),{status:409})
  rpc.turns=[{items:[{type:'userMessage',clientId:data.requestId}]}]
  assert.equal((await threads.send(threadId,data)).queued,false)
  assert.equal(calls.filter(([m])=>m==='thread/queue/add').length,1)
})

test('Serve headers, origin, identity, pairing, method and API boundaries', async t => {
  const {threads,state}=fixture(t)
  const config={ name:'demo',host:'mac.demo.ts.net:7449', login:'user@test',
    devices:[{id:'phone',ips:['100.76.0.1']},{id:'mac',ips:['100.76.0.2']}] }
  const server=webServer(config,state,threads)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const api=(path,body,extra={})=>new Promise((resolve,reject)=>{
    const headers={host:config.host,'x-forwarded-proto':'https','x-forwarded-for':'100.76.0.1',
      'tailscale-user-login':config.login,'content-type':'application/json','x-relay':'1',
      origin:'https://'+config.host,...extra}
    const req=request({host:'127.0.0.1',port:server.address().port,path,headers,method:body?'POST':'GET'},res=>{
      let raw=''
      res.on('data',buf=>{raw+=buf})
      res.on('end',()=>resolve({code:res.statusCode,headers:res.headers,body:raw}))
    })
    req.on('error',reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
  assert.equal((await api('/api/threads')).code,401)
  assert.equal((await api('/api/session',null,{'tailscale-user-login':'someone'})).code,403)
  assert.equal((await api('/api/session',null,{'x-forwarded-for':'100.76.0.1, 100.65.0.5'})).code,403)
  assert.equal((await api('/api/session',null,{host:'elsewhere'})).code,403)
  const code=state.newPin()
  assert.equal((await api('/api/pair',{code},{origin:'https://mac.demo.ts.net'})).code,403)
  assert.equal((await api('/api/pair',{code},{'x-relay':'no'})).code,403)
  const r=await api('/api/pair',{code})
  assert.equal(r.code,200)
  assert.equal(r.headers['set-cookie'],undefined)
  const auth={authorization:'Bearer '+JSON.parse(r.body).token}
  assert.equal((await api('/api/threads',null,{...auth,'x-forwarded-for':'100.76.0.2'})).code,401)
  assert.equal((await api('/api/threads',null,auth)).code,200)
  assert.equal((await api('/api/threads/'+threadId+'/send',params(),auth)).code,200)
  const opened=[]
  threads.open=(id,background)=>opened.push({id,background})
  assert.equal((await api('/api/threads/'+randomUUID()+'/open',{},auth)).code,404)
  assert.equal((await api('/api/threads/'+threadId+'/open',{url:'https://example.org'},auth)).code,200)
  assert.deepEqual(opened,[{id:threadId,background:false}])
  assert.equal((await api('/api/rpc',{method:'turn/start'},auth)).code,404)
  assert.equal((await api('/pin',{},auth)).code,404)
  assert.equal((await api('/../config.json',null,auth)).code,404)
  assert.equal((await api('/api/logout',{},auth)).code,200)
  assert.equal((await api('/api/threads',null,auth)).code,401)
  const html=await api('/')
  assert.equal(html.code,200)
  assert.equal(html.headers['cache-control'],'no-store')
  assert.match(html.headers['content-security-policy'], /frame-ancestors 'none'/)
})

test('SSE /api/events enforces auth, pushes updates immediately, revokes live streams, and caps connections', async t => {
  const {threads,state}=fixture(t)
  const config={ name:'demo',host:'mac.demo.ts.net:7449', login:'user@test',
    devices:[{id:'phone',ips:['100.76.0.1']},{id:'mac',ips:['100.76.0.2']}] }
  const server=webServer(config,state,threads,{sse:{activeIntervalMs:5000,idleIntervalMs:5000,listIntervalMs:5000,heartbeatMs:5000,maxPerDevice:2,maxTotal:3}})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const base='http://127.0.0.1:'+server.address().port
  const baseHeaders={host:config.host,'x-forwarded-proto':'https','x-forwarded-for':'100.76.0.1',
    'tailscale-user-login':config.login,'content-type':'application/json','x-relay':'1',
    origin:'https://'+config.host}
  const openStream=(path,extra={})=>new Promise((resolve,reject)=>{
    const req=request(base+path,{headers:{...baseHeaders,...extra},method:'GET'},res=>{
      const events=[]
      let buf=''
      const waiters=[]
      let ended=false
      const flush=()=>{
        for(let i=waiters.length-1;i>=0;i--){
          const w=waiters[i]
          const found=events.find(w.pred)
          if(found){waiters.splice(i,1);w.resolve(found)}
        }
      }
      res.on('data',chunk=>{
        buf+=chunk.toString('utf8')
        const frames=buf.split(/\r?\n\r?\n/)
        buf=frames.pop()
        for(const frame of frames){
          let name='message'
          const data=[]
          for(const line of frame.split(/\r?\n/)){
            if(line.startsWith('event:'))name=line.slice(6).trim()
            else if(line.startsWith('data:'))data.push(line.slice(5).trimStart())
          }
          if(data.length)events.push({name,data:JSON.parse(data.join('\n'))})
        }
        flush()
      })
      res.on('end',()=>{ended=true})
      const waitFor=(pred,ms=2000)=>new Promise((resv,rej)=>{
        const hit=events.find(pred)
        if(hit)return resv(hit)
        const timer=setTimeout(()=>rej(new Error('Timed out waiting for SSE event')),ms)
        waiters.push({pred,resolve:e=>{clearTimeout(timer);resv(e)}})
      })
      resolve({res,req,events,waitFor,isEnded:()=>ended,close:()=>{req.destroy();res.destroy()}})
    })
    req.on('error',reject)
    req.end()
  })
  const badAuth=await openStream('/api/events')
  assert.equal(badAuth.res.statusCode,401)
  badAuth.close()
  const badOrigin=await openStream('/api/events',{origin:'https://evil.example'})
  assert.equal(badOrigin.res.statusCode,403)
  badOrigin.close()
  const token=state.pair(state.newPin(),'phone')
  const auth={authorization:'Bearer '+token}
  const badThread=await openStream('/api/events?thread=not-a-uuid',auth)
  assert.equal(badThread.res.statusCode,400)
  badThread.close()
  const s1=await openStream('/api/events?thread='+threadId,auth)
  t.after(()=>s1.close())
  assert.equal(s1.res.statusCode,200)
  assert.match(s1.res.headers['content-type'],/text\/event-stream/)
  assert.equal((await s1.waitFor(e=>e.name==='threads')).data.threads.length,1)
  assert.equal((await s1.waitFor(e=>e.name==='thread')).data.thread.id,threadId)
  const s2=await openStream('/api/events',auth)
  t.after(()=>s2.close())
  assert.equal(s2.res.statusCode,200)
  const s3=await openStream('/api/events',auth)
  assert.equal(s3.res.statusCode,429)
  s3.close()
  const sendRes=await new Promise((resolve,reject)=>{
    const req=request(base+'/api/threads/'+threadId+'/send',{method:'POST',headers:{...baseHeaders,...auth}},res=>{
      res.resume()
      res.on('end',()=>resolve(res.statusCode))
    })
    req.on('error',reject)
    req.end(JSON.stringify(params()))
  })
  assert.equal(sendRes,200)
  const updated=await s1.waitFor(e=>e.name==='thread'&&e.data.queued.length===1,1500)
  assert.equal(updated.data.queued.length,1)
  state.revoke()
  await s1.waitFor(e=>e.name==='unauthorized',1500)
  await s2.waitFor(e=>e.name==='unauthorized',1500)
})
