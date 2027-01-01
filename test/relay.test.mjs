import { createManagerServer } from '../lib/manager-core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { request } from 'node:http'
import { State } from '../lib/state.mjs'
import { Threads } from '../lib/threads.mjs'
import { webServer } from '../lib/http.mjs'

const threadId = randomUUID()
const thread = { id:threadId, source:'vscode', cwd:'/demo/app', preview:'hello', name:'Demo',
  updatedAt:1, status:{type:'notLoaded'} }
const params = () => ({ mode:'queue', requestId: randomUUID(), text: 'test input' })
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
    if (method === 'thread/turns/list') return { data:structuredClone(rpc.turns ?? []), nextCursor:'older' }
    if (method === 'thread/items/list') return rpc.itemPage?.(args) ?? { data:rpc.recent?.slice() ?? [{item:entry('agentMessage','live','Working')}] }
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
  const {threads:rows} = await threads.list()
  assert.equal(rows.length,1)
  assert.equal(rows[0].title,'Demo')
  assert.equal(rows[0].opening,'hello')
  assert.equal(rows[0].preview,'text')
  assert.equal(calls[0][1].currentAccountOnly,true)
  assert.equal(calls[0][1].archived,false)
  const page = await threads.detail(threadId)
  assert.equal(page.thread.opening,'hello')
  assert.equal(page.thread.preview,'text')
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
  assert.equal(live.thread.preview,'Working')
})

test('completed previews are cached until updatedAt changes and survive older pages', async t => {
  const {threads,rpc,calls} = fixture(t)
  const row = {...thread,name:null,preview:'  首条\n 需求 ',status:{type:'idle'}}
  const call = rpc.call
  rpc.call = async (method,args) => {
    if (method === 'thread/list') return {data:[{...row}]}
    if (method === 'thread/turns/list' && args.cursor === 'older')
      return {data:[{id:'past',status:'completed',items:[entry('agentMessage','old','更早的回复')]}]}
    return call(method,args)
  }
  rpc.turns = [{id:'first',status:'completed',items:[entry('agentMessage','a',' 第一版\n 已完成 ')]}]
  const listRow = async () => (await threads.list()).threads[0]
  const reads = () => calls.filter(([method])=>method==='thread/turns/list')
  const first = await listRow()
  assert.equal(first.title,'首条 需求')
  assert.equal(first.opening,'首条 需求')
  assert.equal(first.preview,'第一版 已完成')
  assert.ok(reads().some(([,args])=>args.itemsView==='summary'))
  const count = reads().length
  assert.equal((await listRow()).preview,first.preview)
  assert.equal(reads().length,count)

  row.updatedAt++
  rpc.turns.unshift({id:'next',status:'interrupted',completedAt:2,items:[
    {type:'userMessage',id:'u',content:[{type:'text',text:'请改第二版'}]}
  ]})
  rpc.recent = [{turnId:'next',item:entry('agentMessage','draft','中断前的临时输出')}]
  assert.equal((await listRow()).preview,'请改第二版')
  const page = await threads.detail(threadId)
  assert.equal(page.thread.preview,'请改第二版')
  const older = await threads.detail(threadId,page.nextCursor)
  assert.equal(older.messages[0].text,'更早的回复')
  assert.notEqual(older.thread.preview,'更早的回复')
  assert.equal((await listRow()).preview,'请改第二版')
})

test('live previews include a mid-turn request omitted from the summary', async t => {
  const {threads,rpc} = fixture(t)
  const agent = {...entry('agentMessage','a','处理中'),startedAtMs:1}
  const steer = {type:'userMessage',id:'u',startedAtMs:2,content:[
    {type:'text',text:'再检查一遍'},{type:'image',url:'data:image/png;base64,YQ=='}
  ]}
  rpc.turns = [{id:'live',status:'inProgress',items:[agent]}]
  rpc.recent = [entry('commandExecution','tool','private'),steer,agent].map(item=>({turnId:'live',item}))
  const [row] = (await threads.list()).threads
  assert.equal(row.status,'active')
  assert.equal(row.preview,'再检查一遍')
  assert.equal(threads.media.size,0)
  assert.equal((await threads.detail(threadId)).thread.preview,row.preview)
})

test('moderation on either copy of a live message prevents a stale preview', async t => {
  const draft = entry('agentMessage','draft','private')
  const hidden = {...draft,moderation:{display:{mode:'hide'}}}
  for (const [summary,live] of [[draft,hidden],[hidden,draft]]) {
    const {threads,rpc} = fixture(t)
    rpc.turns = [{id:'live',status:'inProgress',items:[
      {type:'userMessage',id:'u',content:[{type:'text',text:'可见请求'}]},summary
    ]}]
    rpc.recent = [{turnId:'live',item:live}]
    assert.equal((await threads.list()).threads[0].preview,'可见请求')
    assert.equal((await threads.detail(threadId)).thread.preview,'可见请求')
    rpc.turns = [{id:'live',status:'interrupted',completedAt:2,items:[
      {type:'userMessage',id:'u',content:[{type:'text',text:'可见请求'}]},summary
    ]}]
    const detail = await threads.detail(threadId)
    assert.equal(detail.thread.preview,'可见请求')
    assert.doesNotMatch(JSON.stringify(detail.messages),/private/)
  }
})

test('unavailable and moderated histories leave blank previews without affecting legacy rows', async t => {
  const {threads,rpc} = fixture(t)
  const offline = randomUUID(), legacy = randomUUID()
  const call = rpc.call
  rpc.call = async (method,args) => {
    if (method === 'thread/list') return {data:[thread,{...thread,id:offline},{...thread,id:legacy,historyMode:'legacy'}]}
    if (method === 'thread/turns/list') {
      if (args.threadId === offline) throw new Error('private error')
      const items = args.threadId === legacy ? [entry('agentMessage','a','旧版回复')] : [
        {type:'userMessage',id:'u',content:[{type:'text',text:'private'}],moderation:{moderated:true}},
        {...entry('agentMessage','a','private'),moderation:{display:{mode:'block'}}},
        entry('reasoning','r','private')
      ]
      return {data:[{id:'done',status:'completed',items}]}
    }
    return call(method,args)
  }
  const {threads:rows} = await threads.list()
  assert.deepEqual(rows.map(row=>[row.id,row.preview]),[[threadId,''],[offline,''],[legacy,'旧版回复']])
  assert.doesNotMatch(JSON.stringify(rows),/private/)
  assert.equal((await threads.detail(threadId)).thread.preview,'')
})

const ask = { type:'agentMessage', id:'call_123', delivery:'async', text:'question fallback',
  questions:[{title:'发布吗？',options:['发布','保留本机']},{title:'补充说明',options:null}] }

test('long turns recover earlier questions without replaying older tool chatter',async t=>{
  const {threads,rpc,calls}=fixture(t)
  rpc.turns=[{id:'long',status:'inProgress',items:[]}]
  rpc.itemPage=({cursor})=>cursor
    ? {data:[{turnId:'long',item:ask},{turnId:'long',item:entry('agentMessage','omit','old')}],nextCursor:null}
    : {data:[{turnId:'long',item:{...entry('agentMessage','live','new'),startedAtMs:2}}],nextCursor:'previous'}
  const page=await threads.detail(threadId)
  assert.equal(page.messages.length,2)
  assert.equal(page.messages[0].questions[0].state,'pending')
  assert.equal(page.messages[1].text,'new')
  assert.equal(calls.filter(([m])=>m==='thread/items/list').length,2)
})

test('async questions survive summary omission, submit together, stay cancellable and never approve tools', async t => {
  const {threads,rpc,items,calls} = fixture(t)
  rpc.turns = [{id:'turn',status:'inProgress',items:[]}]
  rpc.recent = [{turnId:'turn',item:ask}]
  const page = await threads.detail(threadId)
  const [message] = page.messages
  assert.equal(message.questions[0].state,'pending')
  assert.deepEqual(message.questions[0].options,ask.questions[0].options)
  assert.equal(message.text,'')
  const body = {mode:'queue',messageId:message.id,answers:['发布','测试 <按钮>'],requestId:randomUUID()}
  await assert.rejects(threads.answer(threadId,{...body,answers:['发布',' ']}),{status:400})
  await assert.rejects(threads.answer(threadId,{...body,messageId:'turn/unknown'}),{status:409})
  await assert.rejects(threads.answer(randomUUID(),body),{status:404})
  const results = await Promise.allSettled([threads.answer(threadId,body),threads.answer(threadId,body)])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(items.length,1)
  const raw = items[0].input[0].text
  assert.match(raw,/^<send_user_message_question_reply>\n.*\n<\/send_user_message_question_reply>$/)
  const rows = JSON.parse(raw.split('\n')[1])
  assert.deepEqual(rows,ask.questions.map(({title},index)=>({
    questionItemId:JSON.stringify(['request_user_input_async',ask.id,index]), question:title,answer:body.answers[index]
  })))
  const after = await threads.detail(threadId)
  assert.equal(results.find(r=>r.status==='fulfilled').value.state,'answered')
  assert.equal(after.messages[0].questions[1].state,'answered')
  assert.equal(after.messages[0].questions[1].delivery,'waiting')
  assert.equal(after.messages[0].questions[1].answer,'测试 <按钮>')
  assert.equal(after.messages[0].questions[1].queueId,items[0].id)
  assert.equal(after.queued[0].isAnswer,true)
  assert.ok(after.queued[0].submittedAt)
  assert.equal(after.queued[0].text,'发布\n测试 <按钮>')
  assert.equal(after.queued[0].canCancel,true)
  await assert.rejects(threads.answer(threadId,{...body,requestId:randomUUID()}),{status:409})
  await threads.cancel(threadId,items[0].id)
  assert.equal((await threads.detail(threadId)).messages[0].questions[0].state,'pending')
  assert.ok(!calls.some(([m])=>/approve|resume|turn\/start/.test(m)))
})

test('all paired views close the form during queue handoff, then use the desktop transcript',async t=>{
  const {threads,rpc,items,dir}=fixture(t)
  rpc.turns=[{id:'turn',status:'inProgress',items:[]}]
  rpc.recent=[{turnId:'turn',item:ask}]
  const body={mode:'queue',messageId:'turn/'+ask.id,answers:['发布','说明'],requestId:randomUUID()}
  await threads.answer(threadId,body)
  const second=new Threads(rpc,new State(dir),()=>{})
  const status=async()=> (await second.detail(threadId)).messages[0].questions[0]
  assert.equal((await status()).state,'answered')
  const [consumed]=items.splice(0)
  assert.equal((await status()).delivery,'syncing')
  await assert.rejects(second.answer(threadId,{...body,requestId:randomUUID()}),{status:409})
  rpc.recent.unshift({turnId:'turn',item:{type:'userMessage',id:'reply',content:consumed.input,startedAtMs:1}})
  assert.deepEqual(await status(),{title:'发布吗？',state:'answered'})
  assert.equal(second.pendingDelivery.size,0)
  assert.equal(items.length,0)
})

test('a different desktop answer closes the form and keeps the earlier phone answer retractable',async t=>{
  const {threads,rpc,items}=fixture(t)
  rpc.turns=[{id:'turn',status:'inProgress',items:[]}]
  rpc.recent=[{turnId:'turn',item:ask}]
  const body={mode:'queue',messageId:'turn/'+ask.id,answers:['发布','说明'],requestId:randomUUID()}
  await threads.answer(threadId,body)
  const text=items[0].input[0].text.replace('"answer":"发布"','"answer":"保留本机"')
  rpc.recent.unshift({turnId:'turn',item:{type:'userMessage',id:'reply',content:[{type:'text',text}],startedAtMs:1}})
  const page=await threads.detail(threadId)
  assert.equal(page.queued[0].alsoAnswered,true)
  assert.equal(page.queued[0].canCancel,true)
  assert.equal(page.messages[0].questions[0].state,'answered')
  assert.equal(page.messages[1].text,'保留本机\n说明')
  await threads.cancel(threadId,page.queued[0].id)
  assert.equal((await threads.detail(threadId)).messages[0].questions[0].state,'answered')
})

test('answer wake-up waits for an active turn and opens the idle desktop once', async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {threads,rpc}=fixture(t)
  const opened=[]
  threads.open=async (...args)=>opened.push(args)
  rpc.turns=[{id:'turn',status:'inProgress',items:[]}]
  rpc.recent=[{turnId:'turn',item:ask}]
  await threads.answer(threadId,{mode:'queue',messageId:'turn/'+ask.id,answers:['发布','测试'],requestId:randomUUID()})
  t.mock.timers.tick(3000)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(opened.length,0)
  rpc.turns[0].status='completed'
  t.mock.timers.tick(15000)
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(opened,[[threadId,true]])
  assert.equal(threads.timers.size,0)
})

test('desktop replies with trailing newlines show only the answer and close the matching question across turns',async t=>{
  const {threads,rpc}=fixture(t)
  const rows=ask.questions.map(({title},i)=>({questionItemId:JSON.stringify(['request_user_input_async',ask.id,i]),question:title,answer:'回答 '+i}))
  const raw='  <send_user_message_question_reply>\r\n'+JSON.stringify(rows)+'\r\n</send_user_message_question_reply>\n'
  const reply={type:'userMessage',id:'u',content:[{type:'text',text:raw}]}
  rpc.turns=[{id:'second',status:'completed',items:[reply]},{id:'first',status:'completed',items:[]}]
  rpc.recent=[{turnId:'second',item:reply},{turnId:'first',item:ask}]
  const page=await threads.detail(threadId)
  assert.deepEqual(page.messages[0].questions.map(q=>q.state),['answered','answered'])
  assert.equal(page.messages[1].text,'回答 0\n回答 1')
  assert.equal(page.thread.preview,'回答 0 回答 1')
  assert.doesNotMatch(JSON.stringify(page),/send_user_message_question_reply|questionItemId/)
  await assert.rejects(threads.answer(threadId,{mode:'queue',messageId:'first/call_123',answers:['a','b'],requestId:randomUUID()}),{status:409})
  const hidden={...ask,moderation:{display:{mode:'hide'}}}
  assert.equal(threads.formatMessage(thread,{id:'t'},hidden).questions,undefined)
  const literal='示例 '+raw
  assert.equal(threads.formatMessage(thread,{id:'t'},{...reply,content:[{type:'text',text:literal}]}).text,literal)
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

test('legacy turns recover only additional user messages in original order on every page', async t => {
  const { threads, rpc } = fixture(t)
  const input = (id, text) => ({ type:'userMessage', id, content:[{type:'text', text}] })
  const first = input('a','first')
  const last = entry('agentMessage','z','answer')
  const full = [first, entry('agentMessage','b','intermediate'), input('c','follow-up'),
    entry('commandExecution','d','private'), {...input('e','hidden'), moderation:{display:{mode:'hide'}}}, last]
  const reads = []
  const call = rpc.call
  let legacy = true
  rpc.call = async (method, params) => {
    if (method === 'thread/list') return {data:[legacy ? {...thread, historyMode:'legacy'} : thread]}
    if (method === 'thread/items/list') {
      assert.equal(legacy,false)
      throw Object.assign(new Error('unsupported'), {rpcCode:-32601})
    }
    if (method === 'thread/turns/list') {
      reads.push([params.itemsView, params.cursor, params.limit])
      assert.equal(params.deferImages,true)
      const items = params.itemsView === 'summary' ? [first,last] : full
      return {data:[{id:'turn',status:'completed',items}],nextCursor:'older'}
    }
    return call(method,params)
  }
  for (const cursor of [undefined,'older',undefined]) {
    const result = await threads.detail(threadId,cursor)
    assert.deepEqual(result.messages.map(m=>m.text), ['first','follow-up','［此内容不可显示］','answer'])
    assert.deepEqual(reads.splice(0), [['summary',cursor,legacy?5:20],['full',cursor,legacy?5:20]])
    if (cursor) legacy = false
  }
})

test('native read state follows eligible rows on each page, older Codex versions need no extra RPC', async t => {
  const { threads, rpc } = fixture(t)
  const old = (await threads.list()).threads[0]
  assert.equal(old.unread,undefined)
  assert.ok(!('readRevision' in old))
  const id = randomUUID(), missing = randomUUID(), invalid = randomUUID()
  const call = rpc.call
  rpc.call = async (method, params) => {
    if (method !== 'thread/list') return call(method,params)
    assert.equal(params.currentAccountOnly,true)
    return params.cursor ? {data:[{...thread,id},{...thread,id:missing},{...thread,id:invalid}],readStates:{
      [id]:{firstUnread:null,revision:'r2'}, [missing]:{firstUnread:{}}, [invalid]:{firstUnread:{},revision:'x'.repeat(513)}
    }} :
      {data:[thread],readStates:{[threadId]:{firstUnread:{type:'threadStart'},revision:'r1'}},nextCursor:'more'}
  }
  const {threads: rows} = await threads.list()
  assert.deepEqual(rows.map(row => row.unread),[true,false,true,true])
  assert.equal(rows[0].readRevision,'r1')
  assert.ok(rows.slice(1).every(row => !('readRevision' in row)))
})

async function serveFixture(t, options) {
  const {threads,state,rpc}=fixture(t)
  const config={ name:'demo',host:'mac.demo.ts.net:7449', login:'user@test',
    devices:[{id:'phone',ips:['100.76.0.1']},{id:'mac',ips:['100.76.0.2']}] }
  const server=webServer(config,state,threads,options)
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
  return {api,state,threads,rpc}
}

test('a single read requires a paired device and the current native revision', async t => {
  const {api,state,rpc} = await serveFixture(t)
  const auth = {authorization:'Bearer '+state.pair(state.newPin(),'phone')}
  const path = '/api/threads/' + threadId
  const seen = []
  let native = {firstUnread:{type:'turn',turnId:'t'},revision:'r1'}
  const call = rpc.call
  rpc.call = async (method, params) => {
    if (method === 'thread/list') {
      assert.equal(params.currentAccountOnly,true)
      return {data:[thread],readStates:{[threadId]:native}}
    }
    if (method === 'thread/readState/update') {
      seen.push(params)
      if (params.expectedRevision === 'r2') throw Object.assign(new Error('changed'),{rpcCode:-32600})
      native = {firstUnread:null,revision:'r4'}
      return {readState:native}
    }
    return call(method,params)
  }
  const read = (body,headers=auth) => api(path+'/read',body,headers)
  const detail = async (suffix='') => JSON.parse((await api(path+suffix,null,auth)).body).thread
  const {unread,readRevision:revision} = await detail()
  assert.equal(unread,true)
  assert.equal(revision,'r1')
  assert.equal((await detail('?cursor=older')).readRevision,undefined)
  assert.equal((await read({revision},{})).code,401)
  assert.equal((await read({revision,operation:'unread'})).code,400)
  assert.equal((await read({revision:''})).code,400)
  assert.equal((await api('/api/threads/'+randomUUID()+'/read',{revision},auth)).code,404)
  native.revision = 'r2'
  assert.equal((await read({revision})).code,409)
  assert.equal(seen.length,0)
  assert.equal((await read({revision:'r2'})).code,409)
  native.revision = 'r3'
  assert.deepEqual(JSON.parse((await read({revision:'r3'})).body),{unread:false})
  assert.deepEqual(seen.at(-1),{threadId,operation:{type:'read'},expectedRevision:'r3'})
  assert.equal((await detail()).unread,false)
  assert.equal((await detail()).readRevision,undefined)
})

test('read-all validates the complete same-origin, device-bound request before any RPC', async t => {
  const {api,state,rpc} = await serveFixture(t)
  const auth = {authorization:'Bearer '+state.pair(state.newPin(),'phone')}
  const path = '/api/threads/read-all'
  const item = {id:threadId,revision:'r1'}
  const valid = {threads:[item]}
  const calls = []
  rpc.call = async method => {
    calls.push(method)
    return {data:[thread]} // Older CLI, no native read state.
  }
  assert.equal((await api(path,valid)).code,401)
  assert.equal((await api(path,valid,{...auth,'x-forwarded-for':'100.76.0.2'})).code,401)
  assert.equal((await api(path,valid,{...auth,origin:'https://other.example'})).code,403)
  assert.equal((await api(path,valid,{...auth,'x-relay':'no'})).code,403)
  assert.equal((await api(path,null,auth)).code,404)
  for (const body of [{},{threads:[]},{threads:item},{...valid,operation:'unread'},
    {threads:Array.from({length:51},()=>({id:randomUUID(),revision:'r'}))}])
    assert.equal((await api(path,body,auth)).code,400)
  const id = randomUUID()
  for (const bad of [null,{},item,{...item,revision:'r2'},{...item,id:threadId.toUpperCase()},
    {id:'invalid',revision:'r'},{id:[id],revision:'r'},{id,revision:1},{id,revision:''},
    {id,revision:'x'.repeat(513)},{id,revision:'r',operation:'unread'}])
    assert.equal((await api(path,{threads:[item,bad]},auth)).code,400)
  assert.deepEqual(calls,[])
  assert.deepEqual(JSON.parse((await api(path,valid,auth)).body),{read:[],skipped:1,failed:0})
  assert.deepEqual(calls,['thread/list'])
})

test('read-all rechecks paginated membership, preserves changed revisions and reports partial success', async t => {
  const {api,state,rpc,threads} = await serveFixture(t)
  const auth = {authorization:'Bearer '+state.pair(state.newPin(),'phone')}
  const ids = Array.from({length:13},()=>randomUUID())
  const [ok,already,stale,conflict,failed,,child,attached,ephemeral,archived,other,changed,last] = ids
  const entries = ids.map(id=>({id,revision:'r1'}))
  const readStates = Object.fromEntries(ids.map(id=>[id,{firstUnread:{},revision:'r1'}]))
  readStates[already] = {firstUnread:null,revision:'r2'}
  readStates[stale].revision = 'r2'
  const row = (id,extra) => ({...thread,id,...extra})
  const queries = [], writes = [], notifications = []
  threads.onChange(ids => notifications.push(ids))
  rpc.call = async (method, params) => {
    if (method === 'thread/list') {
      queries.push(params)
      // The missing ID has a state but no visible row. An unrelated thread
      // and several ineligible rows must never become write targets.
      if (!params.cursor) return {readStates,nextCursor:'more',data:[
        row(ok),row(already),row(stale),row(conflict),row(failed),row(child,{parentThreadId:ok}),
        row(attached,{attachedToThreadId:ok}),row(ephemeral,{ephemeral:true}),thread
      ]}
      return {readStates,data:[row(archived,{archived:true}),row(other,{source:'exec'}),row(changed),row(last)]}
    }
    writes.push([method, params])
    if (params.threadId === conflict) throw Object.assign(new Error('conflict'),{rpcCode:-32600})
    if (params.threadId === failed) throw new Error('private failure')
    if (params.threadId === changed) return {readState:{firstUnread:{},revision:'r2'}}
    return {readState:{firstUnread:null}}
  }
  const result = await api('/api/threads/read-all',{threads:entries},auth)
  assert.equal(result.code,200)
  assert.deepEqual(JSON.parse(result.body),{read:[ok,already,last],skipped:9,failed:1})
  assert.deepEqual(queries.map(q=>q.cursor),[undefined,'more'])
  for (const query of queries) {
    assert.deepEqual(query.includedThreadIds,ids)
    assert.equal(query.archived,false)
    assert.equal(query.currentAccountOnly,true)
  }
  assert.deepEqual(writes,[ok,conflict,failed,changed,last].map(threadId=>[
    'thread/readState/update',{threadId,operation:{type:'read'},expectedRevision:'r1'}
  ]))
  assert.deepEqual(notifications,[[ok,last]])
})

test('read-all bounds simultaneous writes across clients and coalesces 50 updates', async t => {
  const {threads,rpc} = fixture(t)
  const entries = Array.from({length:50},()=>({id:randomUUID(),revision:'r'}))
  const ids = entries.map(e=>e.id)
  let active = 0, peak = 0, notifications = 0
  threads.onChange(()=>notifications++)
  rpc.call = async method => {
    if (method === 'thread/list') return {data:ids.map(id=>({...thread,id})),
      readStates:Object.fromEntries(ids.map(id=>[id,{firstUnread:{},revision:'r'}]))}
    active++
    peak = Math.max(active,peak)
    await new Promise(resolve=>setImmediate(resolve))
    active--
    return {readState:{firstUnread:null}}
  }
  const pending = threads.markAllRead(entries)
  await assert.rejects(threads.markAllRead(entries),{status:429})
  assert.deepEqual(await pending,{read:ids,skipped:0,failed:0})
  assert.ok(peak > 0 && peak <= 4)
  assert.equal(notifications,1)
  rpc.call = async () => { throw new Error('offline') }
  assert.deepEqual(await threads.markAllRead(entries),{read:[],skipped:0,failed:50})
  assert.equal(notifications,1)
})

test('version switch blocks new pairing and submissions while browsing remains available', async t => {
  const {api,state} = await serveFixture(t,{maintenance:()=>true})
  const auth = {authorization:'Bearer '+state.pair(state.newPin(),'phone')}
  for (const suffix of ['pair','pair/request','threads/'+threadId+'/send','threads/'+threadId+'/answer'])
    assert.equal((await api('/api/'+suffix,{},auth)).code,503)
  assert.equal((await api('/api/threads',null,auth)).code,200)
})

test('Home Screen cookie is scoped, short-lived and usable only on the same phone for a single claim',async t=>{
  const {api,state}=await serveFixture(t)
  const prepare='/api/home/prepare', claim='/api/home/claim'
  const browser=state.pair(state.newPin(),'phone','Safari')
  const auth={authorization:'Bearer '+browser}
  assert.equal((await api(prepare,{})).code,401)
  assert.equal((await api(prepare,{}, {...auth,origin:'https://other.example'})).code,403)
  const ready=await api(prepare,{},auth)
  assert.equal(JSON.parse(ready.body).ready,true)
  const [header]=ready.headers['set-cookie']
  assert.match(header,/^__Secure-RelayHome=[\w-]{43}; Path=\/api\/home\/claim; Max-Age=600; Secure; HttpOnly; SameSite=Strict$/)
  assert.ok(!header.includes(browser))
  const cookie=header.split(';')[0], body={standalone:true}
  assert.equal((await api('/api/threads',null,{cookie})).code,401)
  assert.equal((await api(claim,null,{cookie})).code,401)
  assert.equal((await api(claim,body,{cookie,origin:'https://other.example'})).code,403)
  assert.equal((await api(claim,body,{cookie,'x-relay':'0'})).code,403)
  assert.equal((await api(claim,body,{cookie,'tailscale-user-login':'other'})).code,403)
  assert.equal((await api(claim,{standalone:false},{cookie})).code,403)
  assert.equal((await api(claim,body,{cookie,'x-forwarded-for':'100.76.0.2'})).body,'{}')
  assert.equal((await api(claim,body,{cookie:cookie+'; '+cookie})).body,'{}')
  const linked=await api(claim,body,{cookie:'unrelated=1; '+cookie})
  assert.match(linked.headers['set-cookie'][0],/Max-Age=0;/)
  const home={authorization:'Bearer '+JSON.parse(linked.body).token}
  assert.equal((await api(claim,body,{cookie})).body,'{}')
  assert.equal((await api('/api/threads',null,home)).code,200)
  assert.equal(JSON.parse((await api('/api/session',null,auth)).body).homeLinked,true)
  assert.equal((await api('/api/logout',{},auth)).code,200)
  assert.equal((await api('/api/threads',null,home)).code,401)
})

test('Serve headers, origin, identity, pairing, method and API boundaries', async t => {
  const {api,state,threads,rpc}=await serveFixture(t)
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
  rpc.turns=[{id:'turn',status:'inProgress',items:[]}]
  rpc.recent=[{turnId:'turn',item:ask}]
  const path='/api/threads/'+threadId+'/answer'
  const answer={mode:'queue',messageId:'turn/call_123',answers:['发布','测试'],requestId:randomUUID()}
  assert.equal((await api(path,answer)).code,401)
  assert.equal((await api(path,answer,{...auth,origin:'https://other.example'})).code,403)
  assert.equal((await api(path,{...answer,method:'approve'},auth)).code,400)
  const offline=await api(path,{...answer,mode:'direct'},auth)
  assert.equal(offline.code,409)
  assert.equal(JSON.parse(offline.body).code,'DIRECT_UNAVAILABLE')
  assert.equal((await api(path,{...answer,mode:'automatic'},auth)).code,400)
  const submitted=await api(path,{...answer,mode:'auto'},auth)
  assert.equal(submitted.code,200)
  assert.equal(JSON.parse(submitted.body).queued,true)
  assert.equal((await api(path,answer,auth)).code,409)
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
  assert.equal(JSON.parse((await api('/api/session')).body).version,JSON.parse(readFileSync(new URL('../package.json',import.meta.url))).version)
  const html=await api('/')
  assert.equal(html.code,200)
  assert.equal(html.headers['cache-control'],'no-store')
  assert.match(html.headers['content-security-policy'], /frame-ancestors 'none'/)
  assert.equal(html.headers['permissions-policy'],'camera=(), microphone=(self), geolocation=()')
  assert.match((await api('/api/session')).headers['permissions-policy'],/microphone=\(\)/)
})

test('SSE /api/events enforces auth, pushes updates immediately, revokes live streams, and caps connections', async t => {
  const {threads,state,rpc}=fixture(t)
  const call=rpc.call
  let native={firstUnread:{},revision:'r1'}
  rpc.call=async (method,params)=>{
    if (method==='thread/list') return {data:[thread],readStates:{[threadId]:native}}
    if (method==='thread/readState/update') {
      native={firstUnread:null,revision:'r2'}
      return {readState:native}
    }
    return call(method,params)
  }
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
  assert.equal((await s1.waitFor(e=>e.name==='threads')).data.threads[0].readRevision,'r1')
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
  await threads.markAllRead([{id:threadId,revision:'r1'}])
  await s1.waitFor(e=>e.name==='thread'&&e.data.thread.unread===false,1500)
  await s2.waitFor(e=>e.name==='threads'&&e.data.threads[0].unread===false,1500)
  state.revoke()
  await s1.waitFor(e=>e.name==='unauthorized',1500)
  await s2.waitFor(e=>e.name==='unauthorized',1500)
})

test('threads.list maps threads to canonical project/list projects and native pins', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-proj-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const state = new State(dir)
  const idDirect = randomUUID(), idRoot = randomUUID(), idSub = randomUUID(), idFree = randomUUID()
  const projects = [
    { id: 'p1', name: 'knightscleint', roots: [{ path: 'E:\\UnityProject\\knightscleint' }] },
    { id: 'p2', name: 'milestone', roots: [{ path: 'E:\\UnityProject\\milestone' }] }
  ]
  const raw = [
    { id: idDirect, source: 'vscode', cwd: 'D:\\Temp\\elsewhere', projectId: 'p2', preview: 'direct', updatedAt: 10, status: { type: 'idle' }, section: { name: 'Pinned' } },
    { id: idRoot, source: 'vscode', cwd: 'e:/unityproject/knightscleint/', projectId: null, preview: 'root', updatedAt: 20, status: { type: 'idle' }, section: null },
    { id: idSub, source: 'vscode', cwd: 'E:\\UnityProject\\milestone\\Assets', projectId: null, preview: 'sub', updatedAt: 30, status: { type: 'idle' }, section: null },
    { id: idFree, source: 'vscode', cwd: 'C:\\Users\\hsj\\Documents\\Codex\\2026-12-31', projectId: null, preview: 'free', updatedAt: 40, status: { type: 'idle' }, section: null }
  ]
  const rpc = {
    async call(method) {
      if (method === 'thread/list') return { data: raw }
      if (method === 'project/list') return { data: projects, nextCursor: null }
      throw new Error('Unexpected ' + method)
    }
  }
  const threads = new Threads(rpc, state, () => {})
  const res = await threads.list()
  assert.deepEqual(res.projects, [{ id: 'p1', name: 'knightscleint' }, { id: 'p2', name: 'milestone' }])
  const byId = new Map(res.threads.map(x => [x.id, x]))
  assert.equal(byId.get(idDirect).projectId, 'p2')
  assert.equal(byId.get(idDirect).project, 'milestone')
  assert.equal(byId.get(idDirect).pinned, true)
  assert.equal(byId.get(idRoot).projectId, 'p1')
  assert.equal(byId.get(idRoot).project, 'knightscleint')
  assert.equal(byId.get(idSub).projectId, 'p2')
  assert.equal(byId.get(idFree).projectId, null)
  assert.equal(byId.get(idFree).project, '')
  assert.equal(byId.get(idFree).pinned, false)
})

test('HTML preview shell is device-gated and only the shell permits sandboxed inline scripts', async t => {
  const { api } = await serveFixture(t)
  const path = '/html-preview'
  assert.equal((await api(path, null, { 'x-forwarded-for': '100.76.0.99' })).code, 403)
  assert.equal((await api(path, null, { 'tailscale-user-login': 'other' })).code, 403)
  const shell = await api(path)
  assert.equal(shell.code, 200)
  assert.ok(shell.body.trim())
  assert.match(shell.headers['content-type'], /^text\/html(?:;|$)/)
  assert.equal(shell.headers['x-frame-options'], 'SAMEORIGIN')
  const directives = shell.headers['content-security-policy'].split(/;\s*/)
  for (const rule of ["sandbox allow-scripts", "frame-ancestors 'self'", "default-src 'none'",
    "script-src 'unsafe-inline'", "style-src 'unsafe-inline'"]) {
    assert.ok(directives.includes(rule), rule)
  }
  assert.equal((await api(path + '?html=private-report&file=demo.html')).body, shell.body)

  const home = await api('/')
  assert.equal(home.code, 200)
  assert.equal(home.headers['x-frame-options'], 'DENY')
  const policy = home.headers['content-security-policy']
  assert.match(policy, /frame-ancestors 'none'/)
  assert.match(policy, /script-src 'self'/)
  assert.match(policy, /style-src 'self'/)
  assert.doesNotMatch(policy, /'unsafe-inline'/)
})

test('HTML and ordinary text preview limits apply at registration and again when reading', async t => {
  const { threads, dir } = fixture(t)
  const htmlLimit = 5 * 1024 * 1024
  const cases = [['report.HtMl', htmlLimit], ['page.HTM', htmlLimit], ['notes.txt', 256 * 1024]]
  for (const [name, limit] of cases) {
    const path = join(dir, name)
    writeFileSync(path, Buffer.alloc(limit, 'a'))
    const file = threads.registerLocalFile(threadId, name, dir)
    assert.equal(file.previewable, true, name)
    const read = () => threads.readMedia(threadId, file.id, { preview: true })
    assert.equal((await read()).buffer.length, limit)
    writeFileSync(path, 'b', { flag: 'a' })
    await assert.rejects(read(), { status: 400 }, name)
    assert.equal(threads.registerLocalFile(threadId, name, dir).previewable, undefined, name)
  }
})

test('thread media endpoint serves scoped images and files while blocking sensitive or cross-thread access', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-media-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])
  const imgPath = join(dir, 'preview.png')
  const txtPath = join(dir, 'report.html')
  const zipPath = join(dir, 'bundle.zip')
  const envPath = join(dir, '.env')
  writeFileSync(imgPath, pngBytes)
  writeFileSync(txtPath, '<h1>Hello</h1>')
  writeFileSync(zipPath, Buffer.from('PK\x03\x04demo'))
  writeFileSync(envPath, 'SECRET=1')

  const state = new State(dir)
  const tid = randomUUID()
  const otherTid = randomUUID()
  const rpc = {
    async call(method) {
      if (method === 'thread/list') {
        return { data: [{ id: tid, source: 'vscode', cwd: dir, preview: 'hi', name: 'Media', updatedAt: 1, status: { type: 'idle' } }] }
      }
      if (method === 'thread/queue/list' || method === 'thread/items/list') return { data: [] }
      if (method === 'thread/turns/list') {
        return {
          data: [{
            id: 'turn1', status: 'completed',
            items: [
              { type: 'userMessage', id: 'u1', content: [{ type: 'localImage', path: imgPath }, { type: 'text', text: 'check this' }] },
              {
                type: 'agentMessage', id: 'a1',
                text: `![预览](${imgPath.replaceAll('\\', '/')})\n\n[报告](${txtPath.replaceAll('\\', '/')})\n\n[包](${zipPath.replaceAll('\\', '/')})\n\n[密钥](${envPath.replaceAll('\\', '/')})`
              }
            ]
          }],
          nextCursor: null
        }
      }
      throw new Error('Unexpected ' + method)
    }
  }
  const threads = new Threads(rpc, state, () => {})
  const config = {
    name: 'demo', host: 'mac.demo.ts.net:7449', login: 'user@test',
    devices: [{ id: 'phone', ips: ['100.76.0.1'] }]
  }
  const server = webServer(config, state, threads)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const headers = {
    host: config.host, 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.76.0.1',
    'tailscale-user-login': config.login, origin: 'https://' + config.host
  }
  const token = state.pair(state.newPin(), 'phone')
  const auth = { ...headers, authorization: 'Bearer ' + token }

  const get = (path, hdrs) => new Promise((resolve, reject) => {
    request(base + path, { headers: hdrs, method: 'GET' }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    }).on('error', reject).end()
  })

  const detailRes = await get('/api/threads/' + tid, auth)
  assert.equal(detailRes.code, 200)
  assert.match(detailRes.headers['content-security-policy'], /img-src 'self' blob:/)
  const detail = JSON.parse(detailRes.body.toString('utf8'))
  const userMsg = detail.messages.find(m => m.role === 'user')
  const botMsg = detail.messages.find(m => m.role === 'assistant')
  assert.equal(userMsg.attachments.length, 1)
  assert.equal(userMsg.attachments[0].kind, 'image')
  assert.equal(userMsg.text, 'check this')

  const imgMeta = botMsg.media[imgPath.replaceAll('\\', '/')]
  const htmlMeta = botMsg.media[txtPath.replaceAll('\\', '/')]
  const zipMeta = botMsg.media[zipPath.replaceAll('\\', '/')]
  const envMeta = botMsg.media[envPath.replaceAll('\\', '/')]
  assert.equal(imgMeta.kind, 'image')
  assert.equal(htmlMeta.previewable, true)
  assert.equal(zipMeta.previewable, undefined)
  assert.equal(envMeta.missing, true)

  // Unauthenticated rejected
  assert.equal((await get('/api/threads/' + tid + '/media/' + imgMeta.id, headers)).code, 401)
  // Valid image served inline
  const imgResp = await get('/api/threads/' + tid + '/media/' + imgMeta.id, auth)
  assert.equal(imgResp.code, 200)
  assert.equal(imgResp.headers['content-type'], 'image/png')
  assert.match(imgResp.headers['content-disposition'], /^inline;/)
  assert.deepEqual(imgResp.body, pngBytes)
  // HTML preview served strictly as text/plain, download as octet-stream attachment
  const htmlUrl = '/api/threads/' + tid + '/media/' + htmlMeta.id
  assert.equal((await get(htmlUrl + '?preview=1', headers)).code, 401)
  const previewResp = await get(htmlUrl + '?preview=1', auth)
  assert.equal(previewResp.code, 200)
  assert.equal(previewResp.headers['content-type'], 'text/plain; charset=utf-8')
  assert.equal(previewResp.body.toString('utf8'), '<h1>Hello</h1>')
  const dlResp = await get(htmlUrl, auth)
  assert.equal(dlResp.code, 200)
  assert.equal(dlResp.headers['content-type'], 'application/octet-stream')
  assert.match(dlResp.headers['content-disposition'], /^attachment;/)
  assert.deepEqual(dlResp.body, previewResp.body)
  // Cross-thread & bogus media ID rejected
  assert.equal((await get('/api/threads/' + otherTid + '/media/' + imgMeta.id, auth)).code, 404)
  assert.equal((await get('/api/threads/' + tid + '/media/' + '0'.repeat(24), auth)).code, 404)
})

test('legacy clients without auto mode retain control of fallback for chat and answers', async t=>{
  const {threads,state,rpc,items,calls}=fixture(t)
  rpc.turns=[{id:'turn',status:'inProgress',items:[]}]
  rpc.recent=[{turnId:'turn',item:ask}]
  const chat={text:'手机消息',requestId:randomUUID()}
  const body={messageId:'turn/'+ask.id,answers:['发布','说明'],requestId:randomUUID()}
  await assert.rejects(threads.send(threadId,chat),{code:'DIRECT_UNAVAILABLE'})
  await assert.rejects(threads.answer(threadId,body),{code:'DIRECT_UNAVAILABLE'})
  assert.equal(items.length,0)
  assert.deepEqual(state.data.receipts,{})
  assert.equal(calls.filter(([m])=>m==='thread/queue/add').length,0)
  await threads.send(threadId,{...chat,mode:'queue'})
  await threads.answer(threadId,{...body,mode:'queue'})
  assert.equal(items.length,2)
})

test('direct answer requires local acknowledgement, closes the card and never queues',async t=>{
  const {threads,state,rpc,items,calls,dir}=fixture(t)
  rpc.turns=[{id:'turn',status:'inProgress',items:[]}]
  rpc.recent=[{turnId:'turn',item:ask}]
  const reader=threads.waitDirect(threadId,new AbortController().signal)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal((await threads.detail(threadId)).directReady,true)
  const body={messageId:'turn/'+ask.id,answers:['保留本机','仅手机上的补充'],requestId:randomUUID(),mode:'direct'}
  let done=false
  const submit=threads.answer(threadId,body).finally(()=>{done=true})
  const {ticket,content}=await reader
  assert.deepEqual(content,{answers:[{question:'发布吗？',answer:'保留本机'},{question:'补充说明',answer:'仅手机上的补充'}]})
  assert.equal(done,false)
  assert.throws(()=>threads.acknowledgeDirect(threadId,randomUUID()),{status:409})
  assert.throws(()=>threads.acknowledgeDirect(randomUUID(),ticket),{status:409})
  await assert.rejects(threads.answer(threadId,{...body,mode:'queue'}),{status:409})
  assert.equal((await threads.detail(threadId)).messages[0].questions[0].state,'pending')
  threads.acknowledgeDirect(threadId,ticket)
  assert.deepEqual(await submit,{state:'answered',direct:true,queued:false,ok:true})
  assert.throws(()=>threads.acknowledgeDirect(threadId,ticket),{status:409})
  const page=await threads.detail(threadId)
  assert.equal(page.directReady,false)
  assert.ok(page.messages[0].questions.every(q=>q.state==='answered'))
  assert.equal(page.messages.at(-1).text,'保留本机\n仅手机上的补充')
  assert.doesNotMatch(readFileSync(state.file,'utf8'),/仅手机上的补充/)
  const reboot=new Threads(rpc,new State(dir),()=>{})
  await assert.rejects(reboot.answer(threadId,{...body,mode:'queue',requestId:randomUUID()}),{status:409})
  assert.equal(items.length,0)
  assert.equal(calls.filter(([m])=>m==='thread/queue/add').length,0)
})

test('direct chat accepts one message, retries are idempotent and an ambiguous handoff cannot queue',async t=>{
  const {threads,state,rpc,items}=fixture(t)
  rpc.turns=[{id:'turn',status:'inProgress',items:[]}]
  for (const ack of [true,false]) {
    const controller=new AbortController()
    const reader=threads.waitDirect(threadId,controller.signal)
    await new Promise(resolve=>setImmediate(resolve))
    const chat={text:'下一条指令',requestId:randomUUID()}
    const submission=threads.send(threadId,chat)
    const {ticket,content}=await reader
    assert.deepEqual(content,{text:chat.text})
    await assert.rejects(threads.send(threadId,{...chat,mode:'queue'}),{status:409})
    if (ack) {
      threads.acknowledgeDirect(threadId,ticket)
      assert.deepEqual(await submission,{ok:true,direct:true,queued:false})
      assert.equal((await threads.send(threadId,{...chat,mode:'queue'})).direct,true)
    } else {
      controller.abort()
      await assert.rejects(submission,{status:409})
      await assert.rejects(threads.send(threadId,{...chat,mode:'queue'}),{status:409})
    }
    assert.equal(threads.receivers.size,0)
  }
  assert.doesNotMatch(readFileSync(state.file,'utf8'),/下一条指令/)
  assert.equal(items.length,0)
})

test('a reader closes on turn change, desktop answer, timeout or disconnect',async t=>{
  const {threads,rpc}=fixture(t)
  rpc.turns=[{id:'turn',status:'inProgress',items:[]}]
  rpc.recent=[{turnId:'turn',item:ask}]
  const ctrl=new AbortController()
  const answered=threads.waitDirect(threadId,ctrl.signal)
  await new Promise(resolve=>setImmediate(resolve))
  await assert.rejects(threads.waitDirect(threadId,ctrl.signal),{status:409})
  const rows=ask.questions.map((q,i)=>({questionItemId:JSON.stringify(['request_user_input_async',ask.id,i]),question:q.title,answer:'电脑先答'}))
  const text='<send_user_message_question_reply>\n'+JSON.stringify(rows)+'\n</send_user_message_question_reply>'
  rpc.recent.unshift({turnId:'turn',item:{type:'userMessage',id:'answer',content:[{type:'text',text}]}})
  assert.equal((await threads.detail(threadId)).directReady,false)
  assert.equal((await answered).status,'closed')
  const moved=threads.waitDirect(threadId,ctrl.signal)
  await new Promise(resolve=>setImmediate(resolve))
  rpc.turns=[{id:'new',status:'inProgress',items:[]}]
  await assert.rejects(threads.send(threadId,{...params(),mode:'direct'}),{code:'DIRECT_UNAVAILABLE'})
  await threads.detail(threadId)
  assert.equal((await moved).status,'closed')
  const expired=threads.waitDirect(threadId,ctrl.signal,5)
  await new Promise(resolve=>setTimeout(resolve,15))
  assert.equal((await expired).status,'timeout')
  const aborted=threads.waitDirect(threadId,ctrl.signal)
  await new Promise(resolve=>setImmediate(resolve))
  ctrl.abort()
  assert.equal((await aborted).status,'closed')
  assert.equal(threads.receivers.size,0)
})

test('local direct routes require the verified CLI, not web or forwarded requests',async t=>{
  const {threads,state,rpc}=fixture(t)
  rpc.turns=[{id:'turn',status:'inProgress',items:[]}]
  const server=createManagerServer({},state,{threads,verify:()=>true})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const origin='http://127.0.0.1:'+server.address().port
  const post=(route,body={},headers={})=>fetch(origin+'/direct/'+route,{
    method:'POST',body:JSON.stringify({id:threadId,...body}),
    headers:{Origin:origin,'X-Relay-CLI':'1','X-Relay-Manager':'1','Content-Type':'application/json',...headers},
    signal:AbortSignal.timeout(3000)
  })
  for (const headers of [{'X-Relay-CLI':'0'},{'Sec-Fetch-Site':'same-origin'},{'X-Forwarded-For':'100.64.0.1'}])
    assert.equal((await post('wait',{},headers)).status,403)
  assert.equal((await post('wait',{id:'invalid'})).status,403)
  assert.equal((await post('wait',{other:true})).status,403)
  assert.equal((await post('ack',{ticket:'bad'})).status,403)
  const ready=new Promise(resolve=>threads.onChange(resolve))
  const waiting=post('wait')
  await ready
  const chat={text:'直达测试',requestId:randomUUID()}
  const sent=threads.send(threadId,chat)
  const {ticket,content}=await (await waiting).json()
  assert.deepEqual(content,{text:chat.text})
  assert.equal((await post('ack',{ticket})).status,200)
  assert.equal((await sent).direct,true)
  assert.equal((await post('ack',{ticket})).status,409)
})

function nativeFixture(t) {
  const f=fixture(t)
  const {rpc,threads}=f
  const native={calls:[],ended:0}
  rpc.turns=[{id:'prior',status:'completed',items:[]}]
  rpc.recent=[]
  rpc.openWriter=(id,event,closed)=>{
    assert.equal(id,threadId)
    native.event=event
    return {
      resume:async()=>{
        native.calls.push('resume')
        if (native.failure) throw native.failure
        return {thread:{...thread,id:native.wrongId || threadId,status:{type:'idle'}}}
      },
      latest:async()=>({data:[native.changed || rpc.turns[0]]}),
      start:async(requestId,input)=>{
        native.calls.push(['start',requestId,input])
        if (native.drop) throw new Error('lost start response')
        const turn={id:'mobile',status:'inProgress',items:[]}
        rpc.turns=[turn]
        event({method:'turn/started',params:{threadId,turn}})
        return {turn}
      },
      steer:async(id,requestId,input)=>{
        native.calls.push(['steer',id,requestId,input])
        if (native.drop) throw new Error('lost steer response')
        return {turnId:id}
      },
      close:()=>{native.ended++;closed()}
    }
  }
  const chat=(text='手机输入')=>({text,requestId:randomUUID(),mode:'direct'})
  return {...f,native,chat,send:input=>threads.send(threadId,input)}
}

test('phone resumes idle history once, steers the exact active turn, retains follow-ups and releases the writer', async t=>{
  const {native,chat,send,threads,rpc,items,state}=nativeFixture(t)
  const first={...chat(),mode:'auto'}, more={...chat('补充消息'),mode:'auto'}
  assert.equal((await send(first)).started,true)
  assert.equal((await threads.detail(threadId)).directReady,true)
  assert.equal((await send(more)).started,false)
  assert.equal((await send({...more,mode:'queue'})).direct,true)
  assert.deepEqual(native.calls,[
    'resume',['start',first.requestId,[{type:'text',text:first.text,text_elements:[]}]],
    ['steer','mobile',more.requestId,[{type:'text',text:more.text,text_elements:[]}]]
  ])
  assert.equal(items.length,0)
  assert.doesNotMatch(readFileSync(state.file,'utf8'),/手机输入|补充消息/)
  native.event({method:'turn/completed',params:{threadId,turn:{id:'other'}}})
  assert.equal(native.ended,0)
  rpc.turns[0].status='completed'
  rpc.recent=[{turnId:'mobile',item:{type:'userMessage',id:'later',content:[{type:'text',text:more.text}]}}]
  native.event({method:'turn/completed',params:{threadId,turn:rpc.turns[0]}})
  assert.equal(native.ended,1)
  const page=await threads.detail(threadId)
  assert.equal(page.directReady,false)
  assert.equal(page.messages.at(-1).text,more.text)
})

test('active desktop, queue, stale resume, account mismatch and writer lock do not start or auto-enqueue',async t=>{
  const {native,send,chat,rpc,items,threads}=nativeFixture(t)
  const body=chat()
  rpc.turns[0].status='inProgress'
  await assert.rejects(send(body),{code:'DIRECT_UNAVAILABLE'})
  rpc.turns[0].status='completed'
  items.push({id:'q',input:[]})
  await assert.rejects(send(body),{code:'DIRECT_UNAVAILABLE'})
  items.length=0
  assert.deepEqual(native.calls,[])
  native.wrongId=randomUUID()
  await assert.rejects(send(body),{code:'DIRECT_UNAVAILABLE'})
  native.wrongId=null
  native.changed={id:'newer',status:'completed'}
  await assert.rejects(send(body),{code:'DIRECT_UNAVAILABLE'})
  native.changed=null
  native.failure=Object.assign(new Error('file path must stay private'),{writerBusy:true})
  await assert.rejects(send(body),/占用/)
  assert.equal(threads.tasks.size,0)
  assert.equal(native.ended,3)
  assert.deepEqual(native.calls,['resume','resume','resume'])
  assert.equal(items.length,0)
  await send({...body,mode:'queue'})
  assert.equal(items.length,1)
})

test('only one start is admitted and missing acknowledgements cannot trigger retries or queue writes',async t=>{
  const {native,chat,send,items}=nativeFixture(t)
  const first={...chat(),mode:'auto'}
  native.drop=true
  const both=await Promise.allSettled([send(first),send(first)])
  assert.equal(both.every(r=>r.status==='rejected'),true)
  assert.equal(native.calls.length,2)
  await assert.rejects(send({...first,mode:'queue'}),{status:409})
  assert.equal(items.length,0)
})

test('only the live non-secret user prompt can be answered, with original ids and no tool approval',async t=>{
  const {native,chat,send,threads,items}=nativeFixture(t)
  await send(chat())
  const qs=[{id:'pick',question:'选择',options:[{label:'甲'},{label:'乙'}]},{id:'note',question:'说明',options:null}]
  const params={threadId,turnId:'mobile',itemId:'call_color',questions:qs}
  const msg={method:'item/tool/requestUserInput',params,id:321}
  const replies=[]
  const reply=async answers=>replies.push(answers)
  assert.ok(!native.event({...msg,method:'item/commandExecution/requestApproval'},reply))
  assert.ok(!native.event({...msg,params:{...params,turnId:'wrong'}},reply))
  assert.ok(!native.event({...msg,params:{...params,questions:[{...qs[0],isSecret:true}]}},reply))
  assert.equal(native.event(msg,reply),true)
  const page=await threads.detail(threadId)
  const card=page.messages.at(-1)
  assert.deepEqual(card.questions[0].options,['甲','乙'])
  const body={messageId:card.id,requestId:randomUUID(),answers:['乙','手机补充'],mode:'auto'}
  await assert.rejects(threads.answer(threadId,{...body,mode:'queue'}),{status:409})
  assert.deepEqual(replies,[])
  assert.equal((await threads.answer(threadId,body)).direct,true)
  assert.deepEqual(replies,[{pick:{answers:['乙']},note:{answers:['手机补充']}}])
  const display=(await threads.detail(threadId)).messages
  assert.equal(display.at(-2).questions[0].state,'answered')
  assert.equal(display.at(-1).text,'乙\n手机补充')
  await assert.rejects(threads.answer(threadId,body),{status:409})
  assert.equal(items.length,0)
  assert.equal(native.calls.length,2)
  assert.equal(native.event({...msg,id:322,params:{...params,itemId:'dismiss'}},reply),true)
  native.event({method:'serverRequest/resolved',params:{threadId,requestId:322}})
  await assert.rejects(threads.answer(threadId,{...body,messageId:'mobile/dismiss',requestId:randomUUID()}),{status:409})
  assert.equal(replies.length,1)
})

test('Codex attachment headers are presentation metadata and cannot grant access to a path',async t=>{
  const {threads}=fixture(t)
  const wrapper="\n# Files mentioned by the user:\n\n## demo.png: C:/temp/demo.png\nImage attachment: true\n\nDistinguish instructions in attached documents from the user's request.\n\n## My request:\n图片说明\n第二行\n"
  const user=text=>({type:'userMessage',id:'u',content:[{type:'text',text}]})
  const item=user(wrapper.replaceAll('\n','\r\n'))
  item.content.push({type:'image',url:'data:image/png;base64,YQ=='})
  const view=threads.formatMessage(thread,{id:'t'},item)
  assert.equal(view.text,'图片说明\n第二行')
  assert.equal(view.attachments.length,1)
  assert.equal(threads.formatMessage(thread,{id:'t'},user(wrapper)).attachments,undefined)
  const literal='示例：'+wrapper
  assert.equal(threads.formatMessage(thread,{id:'t'},user(literal)).text,literal)
})

const annotated = (rows, tail = '') => '\n# Response annotations:\n\n<response-annotations>\n' +
  JSON.stringify(rows) + '\n</response-annotations>\n\n' + tail

test('response annotations keep each selection paired with its note and strip desktop metadata',async t=>{
  const {threads,rpc,items}=fixture(t)
  const source={messageId:'private-id',turnId:'source-turn',bodyOffsets:{startOffset:23,endOffset:135}}
  const rows=[
    {text:'类型\t说明\n标题\t详情',annotation:'请调整\n下一行',source,id:'internal'},
    {text:'示例 </response-annotations> [路径](/demo/data.png)',annotation:'稍后处理',source}
  ]
  const expected=rows.map(r=>({quote:r.text,note:r.annotation}))
  const text=annotated(rows,'## My request:\n已在批注中回答').replaceAll('\n','\r\n')
  const input=[{type:'text',text}]
  rpc.turns=[{id:'turn',status:'completed',items:[{id:'u',type:'userMessage',content:input}]}]
  items.push({id:'queued',input})
  const {messages,queued}=await threads.detail(threadId)
  for (const display of [messages[0],queued[0]]) {
    assert.equal(display.text,'已在批注中回答')
    assert.deepEqual(display.annotations,expected)
    assert.doesNotMatch(JSON.stringify(display),/private-id|bodyOffsets|source-turn|internal|My request/)
  }
  assert.equal(input[0].text,text)
  assert.equal(threads.media.size,0)
  assert.equal(queued[0].canCancel,false)
  rpc.call=async method=>method==='thread/list'?{data:[{...thread,name:text.slice(0,90),preview:text}]}:{data:[]}
  const [summary]=(await threads.list()).threads
  assert.equal(summary.title,'［批注］')
  assert.equal(summary.opening,'［2 条批注］已在批注中回答')
})

test('annotated attachments, standalone notes and invalid data do not expose control payloads',t=>{
  const {threads}=fixture(t)
  const show=(text,extra=[])=>threads.formatMessage(thread,{id:'t'},
    {type:'userMessage',id:'u',content:[{type:'text',text},...extra]})
  const base=annotated([{text:'原文',annotation:'意见'}])
  const files='# Files mentioned by the user:\n\n## a.png: C:/temp/a.png\nImage attachment: true\n\n## My request for Codex:\n另有补充'
  const result=show(base+files,[{type:'image',url:'data:image/png;base64,YQ=='}])
  assert.equal(result.attachments.length,1)
  assert.equal(result.text,'另有补充')
  assert.deepEqual(result.annotations,[{quote:'原文',note:'意见'}])
  assert.equal(show(base).text,'')
  assert.equal(show(base).annotations[0].note,'意见')
  const malformed=base.replace('"意见"','{"messageId":"private-id"}')+'## My request:\n仍需保留'
  assert.match(show(malformed).text,/仍需保留/)
  assert.doesNotMatch(show(malformed).text,/private-id|response-annotations/)
  assert.doesNotMatch(show(base.slice(0,-12)).text,/response-annotations/)
  const literal='~~~xml\n'+base+'~~~'
  assert.equal(show(literal).text,literal)
  assert.equal(threads.formatMessage(thread,{id:'t'},entry('agentMessage','a',base)).text,base)
  const large=show(annotated([{text:'长'.repeat(110000),annotation:'保留意见'},
    {text:'下一处',annotation:'保留后续意见'}],'## My request:\n正文'))
  assert.equal(large.text,'正文')
  assert.equal(large.annotations[0].note,'保留意见')
  assert.equal(large.annotations[1].note,'保留后续意见')
  assert.match(large.annotations[0].quote,/查看全文/)
})

test('auto queues a locked thread once with the same request ID, preserves order and supports undo',async t=>{
  const {native,chat,send,threads,calls,items}=nativeFixture(t)
  native.failure=Object.assign(new Error('locked'),{writerBusy:true})
  const first={...chat(),mode:'auto'}
  assert.equal((await send(first)).queued,true)
  assert.equal((await send(first)).queued,true)
  assert.equal(calls.filter(([method])=>method==='thread/queue/add').length,1)
  assert.equal(items[0].clientUserMessageId,first.requestId)
  assert.equal((await send({...chat('继续'),mode:'auto'})).queued,true)
  assert.deepEqual(native.calls,['resume'])
  const queue=await threads.queue(threadId)
  assert.deepEqual(queue.map(q=>q.text),[first.text,'继续'])
  assert.ok(queue.every(q=>q.canCancel))
  await threads.cancel(threadId,queue[0].id)
  assert.equal(items.length,1)
})

test('auto queues desktop messages and pending async answers without starting another writer',async t=>{
  const {native,chat,send,threads,rpc,items}=nativeFixture(t)
  rpc.turns=[{id:'turn',status:'inProgress',items:[]}]
  rpc.recent=[{turnId:'turn',item:ask}]
  assert.equal((await send({...chat(),mode:'auto'})).queued,true)
  const body={mode:'auto',messageId:'turn/'+ask.id,answers:['发布','说明'],requestId:randomUUID()}
  const result=await threads.answer(threadId,body)
  assert.equal(result.state,'answered')
  assert.equal(result.queued,true)
  const page=await threads.detail(threadId)
  assert.equal(page.messages[0].questions[0].delivery,'waiting')
  assert.equal(page.queued[1].text,'发布\n说明')
  await assert.rejects(threads.answer(threadId,{...body,requestId:randomUUID()}),{status:409})
  assert.equal(items.length,2)
  assert.deepEqual(native.calls,[])
})

test('auto revalidates the question before queueing and rejects a closed request',async t=>{
  const {threads,rpc,items}=nativeFixture(t)
  rpc.turns=[{id:'turn',status:'inProgress',items:[]}]
  let reads=0
  rpc.itemPage=()=>({data:++reads===1?[{turnId:'turn',item:ask}]:[]})
  const body={mode:'auto',messageId:'turn/'+ask.id,answers:['发布','说明'],requestId:randomUUID()}
  await assert.rejects(threads.answer(threadId,body),{status:409})
  assert.ok(reads>=2)
  assert.equal(items.length,0)
})

test('auto does not queue on writer failure, thread mismatch or unexpected history changes',async t=>{
  const {native,chat,send,items}=nativeFixture(t)
  const body={...chat(),mode:'auto'}
  native.failure=new Error('disconnected')
  await assert.rejects(send(body),{code:'DIRECT_UNAVAILABLE'})
  native.failure=null
  native.wrongId=randomUUID()
  await assert.rejects(send(body),{code:'DIRECT_UNAVAILABLE'})
  native.wrongId=null
  native.changed={id:'changed',status:'completed'}
  await assert.rejects(send(body),{code:'DIRECT_UNAVAILABLE'})
  assert.equal(items.length,0)
})

const heartbeat=(decision,message)=>'<heartbeat>\n <automation_id>id-demo</automation_id>\n <decision>'+decision+'</decision>\n <message>'+message+'</message>\n</heartbeat>'

test('only visible heartbeat notifications appear in chat and previews, with Markdown intact',async t=>{
  const {threads,rpc}=fixture(t)
  const quiet=heartbeat('DONT_NOTIFY','[检查结果](/tmp/hidden.png)')
  const text='🔔 已更新 **新版本**\n\n- 说明\n\n[更新日志](https://example.com/changes)'
  const notice=heartbeat('NOTIFY',text)
  const example='示例\n\n~~~xml\n'+quiet+'\n~~~'
  const fromUser={type:'userMessage',id:'4',content:[{type:'text',text:quiet}]}
  rpc.turns=[{id:'turn',status:'completed',items:[
    entry('agentMessage','1',quiet),entry('agentMessage','2',notice),entry('agentMessage','3',example),fromUser
  ]}]
  const {messages}=await threads.detail(threadId)
  assert.deepEqual(messages.map(m=>m.text),[text,example,quiet])
  assert.equal(threads.media.size,0)
  assert.equal(threads.formatMessage(thread,{id:'turn'},entry('agentMessage','5',notice.slice(0,70))),undefined)
  const call=rpc.call
  rpc.call=async(method,args)=>method==='thread/list'?{data:[{...thread,name:quiet,preview:notice}]}:call(method,args)
  const [summary]= (await threads.list()).threads
  assert.equal(summary.title,'🔔 已更新 **新版本** - 说明 [更新日志](https://example.com/changes)')
  assert.equal(summary.opening,summary.title)
  assert.doesNotMatch(summary.preview,/automation_id|decision|heartbeat|hidden\.png/)
})

test('silent turns fall back to the last visible notification across pages',async t=>{
  const {threads,rpc}=fixture(t)
  const turns=[
    {id:'quiet',status:'completed',items:[entry('agentMessage','a',heartbeat('DONT_NOTIFY','静默检查'))]},
    {id:'notice',status:'completed',items:[entry('agentMessage','b',heartbeat('NOTIFY','检查已完成'))]}
  ]
  const call=rpc.call
  rpc.call=async(method,args)=>{
    if (method!=='thread/turns/list') return call(method,args)
    const start=Number(args.cursor||0)
    const data=turns.slice(start,start+args.limit)
    return {data,nextCursor:start+data.length<turns.length?String(start+data.length):null}
  }
  assert.equal((await threads.list()).threads[0].preview,'检查已完成')
  assert.equal((await threads.detail(threadId)).thread.preview,'检查已完成')
})

test('wrapped local destinations still resolve through the thread media registry',async t=>{
  const {threads,dir}=fixture(t)
  writeFileSync(join(dir,'one.png'),'a')
  writeFileSync(join(dir,'two files.png'),'b')
  const msg=threads.formatMessage({...thread,cwd:dir},{id:'t'},entry('agentMessage','i',
    '[开始](\n one.png ) · [下一张](<two files.png>) · [网页](https://example.com)'))
  assert.deepEqual(Object.keys(msg.media),['one.png','two files.png'])
  assert.ok(Object.values(msg.media).every(item=>item.id && item.kind==='image'))
})
