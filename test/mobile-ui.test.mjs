import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
const script = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')

function createStubDom() {
  const elements = new Map()
  function makeNode(tag, isSvg = false) {
    const children = []
    const attrs = new Map()
    const classes = new Set()
    const node = {
      tag: tag.toLowerCase(),
      isSvg,
      children,
      attrs,
      className: '',
      hidden: false,
      disabled: false,
      isConnected: true,
      value: '',
      textContent: '',
      title: '',
      open: false,
      style: {},
      selectedOptions: [{ text: '全部项目' }],
      parentElement: { classList: { toggle() {}, add() {}, remove() {} } },
      classList: {
        add: (...c) => c.forEach(x => classes.add(x)),
        remove: (...c) => c.forEach(x => classes.delete(x)),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : !!force
          if (on) classes.add(c); else classes.delete(c)
          return on
        },
        contains: c => classes.has(c)
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: k => attrs.delete(k),
      getAttribute: k => attrs.get(k) ?? null,
      addEventListener() {},
      removeEventListener() {},
      insertBefore(item, before) {
        if (!before) children.push(item)
        else children.splice(children.indexOf(before), 0, item)
      },
      querySelector: () => null,
      querySelectorAll: name => findAll(node, item => item.tag === name),
      setSelectionRange(a, b) { node.selectionStart = a; node.selectionEnd = b },
      append: (...items) => {
        for (const item of items) {
          children.push(typeof item === 'string' ? { tag: '#text', textContent: item } : item)
        }
      },
      replaceChildren: (...items) => {
        children.length = 0
        node.append(...items)
      },
      close() { node.open = false },
      showModal() { node.open = true },
      focus() {},
      blur() {}
    }
    Object.defineProperty(node, 'innerHTML', {
      set() { throw new Error('innerHTML is forbidden') },
      get() { return '' }
    })
    return node
  }
  const get = id => {
    if (!elements.has(id)) elements.set(id, makeNode('div'))
    return elements.get(id)
  }
  const doc = {
    hidden: false,
    title: '',
    documentElement: makeNode('html'),
    body: makeNode('body'),
    getElementById: get,
    createElement: tag => makeNode(tag, false),
    createElementNS: (_, tag) => makeNode(tag, true),
    addEventListener() {},
    removeEventListener() {}
  }
  return { doc, get }
}

function loadApp(setup) {
  const { doc, get } = createStubDom()
  const context = {
    document: doc,
    window: { addEventListener() {}, visualViewport: null, innerHeight: 844 },
    location: { hash: '', reload() {} },
    history: { replaceState() {}, pushState() {}, back() {}, state: null },
    navigator: { onLine: true, standalone: false, clipboard: { writeText: async () => {} } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    matchMedia: () => ({ matches: true }),
    Option: function(text, value) { return { text, value } },
    URL,
    AbortController,
    ReadableStream: undefined,
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: fn => fn(),
    addEventListener() {},
    confirm: () => true
  }
  setup?.(context)
  const source = setup ? script.replace(/\nboot\(\)\s*$/,'\ncurrent = { id:"demo", ready:true, directReady:true, draftKey:"draft", path:"threads/demo" }') : script
  runInNewContext(source + `
    globalThis.__test = { boot, message, richText, safeHref, showFilter, projectKey, buildGroups, formatTime,
      isPinned, questionCard, answerReceipt, cancelVoice, chat:text=>submitMessage(current,"send",{text,requestId:"one"}),
      scheduleRead, applyThread, applyList, showView(view,threads) {
        current = view
        session = {threads,collapsed:new Set(),expandedProjects:new Set(),rows:new Map(),sections:new Map(),
          pending:new Set(),outbox:new Map(threads.map(t=>[t.id,[]]))}
        renderList()
        return session
      }
    }`, context)
  return { ...context.__test, get }
}

function findAll(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (pred(node)) out.push(node)
  for (const child of node.children || []) findAll(child, pred, out)
  return out
}

function textOf(node) {
  if (!node) return ''
  if (node.tag === '#text') return node.textContent
  if (node.children?.length) return node.children.map(textOf).join('')
  return node.textContent || ''
}

test('public/index.html complies with strict CSP and provides every DOM ID referenced by app.js', () => {
  const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  assert.equal(scriptTags.length, 1)
  assert.match(scriptTags[0][1], /src="\/app\.js"/)
  assert.equal(scriptTags[0][2].trim(), '')
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i)
  assert.doesNotMatch(script, /\.innerHTML\b|outerHTML\b|document\.write\b/)

  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]))
  const referencedIds = [...new Set([...script.matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]))]
  const missing = referencedIds.filter(id => !htmlIds.has(id))
  assert.deepEqual(missing, [], 'Missing IDs in index.html: ' + missing.join(', '))
})

test('pinned and ordinary rows show the latest text under the title and still match the opening prompt', () => {
  const {get,showView} = loadApp(() => {})
  const threads = [
    {id:'a',title:'发布',preview:'发布完成 <b>OK</b>',opening:'核查版本',pinned:true,unread:true},
    {id:'b',title:'检查',preview:'检查'},
    {id:'c',title:'新会话',preview:'',opening:'旧内容'}
  ]
  showView(null,threads)
  const rows = findAll(get('threads'),node=>node.className === 'row')
  assert.deepEqual(rows.map(row=>row.children[0].children.find(n=>n.className === 'truncate').textContent),
    ['发布','检查','新会话'])
  assert.deepEqual(findAll(get('threads'),node=>node.className === 'preview truncate').map(textOf),
    ['发布完成 <b>OK</b>','检查'])
  assert.doesNotMatch(textOf(get('threads')),/核查版本|旧内容/)
  get('unread-filter').onclick()
  for (const [query,count] of [['核查版本',1],['完成',1],['检查',0]]) {
    get('query').value = query
    get('query').oninput()
    assert.equal(get('count').textContent,count)
  }
})

test('live detail updates the preview without a timestamp change and older or empty pages cannot erase it', () => {
  const {get,showView,applyThread,applyList} = loadApp(() => {})
  const row = {id:'a',title:'任务',preview:'开始',opening:'最初请求',updatedAt:2,status:'active'}
  const view = {id:row.id,rows:new Map(),accepted:[],cancelling:new Set()}
  const s = showView(view,[row])
  const preview = () => findAll(s.rows.get('a').row,n=>n.className === 'preview truncate').map(textOf)
  const detail = (thread, older = false) => applyThread(view,{
    thread,queued:[],messages:[{id:older?'old':'last',role:'assistant',text:thread.preview}]
  },older)
  get('query').value = '已完成'
  get('query').oninput()
  assert.equal(get('count').textContent,0)
  detail({...row,preview:'已完成'})
  assert.equal(get('count').textContent,1)
  assert.deepEqual(preview(),['已完成'])
  get('query').value = ''
  get('query').oninput()
  detail({...row,preview:row.opening},true)
  detail({...row,preview:'过期回复',updatedAt:1})
  detail({...row,preview:'',status:'idle'})
  assert.equal(s.threads[0].status,'idle')
  assert.deepEqual(preview(),['已完成'])
  applyList(s,{threads:[{...row,preview:''}]})
  assert.deepEqual(preview(),[])
})

test('a live revision change protects the latest row from in-flight individual and bulk receipts',async () => {
  let tick
  const calls = []
  const {get,showView,applyThread} = loadApp(ctx => {
    ctx.setTimeout = (fn,ms) => { if (ms===500) tick = fn }
    ctx.fetch = async (url,req) => {
      if (url === '/api/threads') return {ok:true,status:200,json:async()=>({threads:rows})}
      calls.push(JSON.parse(req.body))
      return {ok:true,status:200,json:async()=>({unread:false,read:['demo'],skipped:0,failed:0})}
    }
  })
  Object.assign(get('log'),{scrollHeight:500,clientHeight:500,scrollTop:0})
  const row = {id:'demo',title:'任务',preview:'已完成',updatedAt:2,unread:true,readRevision:'r1'}
  const rows = [row]
  const view = {id:row.id,path:'threads/demo',rows:new Map(),accepted:[],cancelling:new Set()}
  showView(view,rows)
  const detail = revision => applyThread(view,{
    thread:{...row,readRevision:revision},queued:[],messages:[{id:revision,role:'assistant',text:row.preview}]
  })
  detail('r1')
  const individual = tick()
  const bulk = get('read-all').onclick()
  detail('r2')
  await Promise.all([individual,bulk])
  assert.deepEqual(calls,[{revision:'r1'},{threads:[{id:'demo',revision:'r1'}]}])
  assert.equal(rows[0].readRevision,'r2')
  assert.equal(rows[0].unread,true)
  assert.equal(view.thread.unread,true)
  await tick()
  assert.equal(rows[0].unread,false)
  assert.equal(rows[0].preview,'已完成')
})

test('unread filter and acknowledgement follow visible latest messages, excluding passive views and stale revisions',async () => {
  let doc, tick
  const requests = []
  const {get,showView,scheduleRead} = loadApp(ctx => {
    doc = ctx.document
    ctx.setTimeout = (fn,ms) => { if (ms===500) tick = fn }
    ctx.fetch = async (url,req) => {
      requests.push([url,JSON.parse(req.body)])
      return {ok:true,status:200,json:async()=>({unread:false})}
    }
  })
  const row = {id:'demo',title:'First',unread:true,readRevision:'r2',cwd:'/test',updatedAt:1}
  const view = {id:row.id,path:'threads/demo',thread:{...row,readRevision:'r1'},ready:true,rows:new Map([['1',{}]])}
  showView(view,[row,{...row,id:'second',title:'Second',unread:false}])
  const filter = get('unread-filter')
  assert.equal(filter.textContent,'未读 1')
  assert.equal(get('count').textContent,2)
  filter.onclick()
  assert.equal(get('count').textContent,1)
  assert.equal(filter.getAttribute('aria-pressed'),'true')
  Object.assign(get('log'),{scrollHeight:1000,clientHeight:500,scrollTop:0})
  scheduleRead(view)
  get('log').scrollTop = 500
  view.passive = true
  scheduleRead(view)
  view.passive = false
  doc.querySelector = () => ({open:true})
  scheduleRead(view)
  assert.equal(tick,undefined)
  doc.querySelector = () => null
  scheduleRead(view)
  doc.hidden = true
  await tick()
  doc.hidden = false
  scheduleRead(view)
  view.thread.readRevision = 'r2'
  await tick()
  assert.equal(requests.length,0)
  scheduleRead(view)
  await tick()
  assert.deepEqual(requests,[['/api/threads/demo/read',{revision:'r2'}]])
  assert.equal(row.unread,false)
  assert.equal(get('count').textContent,0)
  filter.onclick()
  assert.equal(filter.hidden,true)
  assert.equal(get('count').textContent,2)
})

test('one tap marks all projects in batches, including collapsed groups, without overwriting a newer revision',async () => {
  const rows = Array.from({length:52}, (_,i) => ({
    id:'id'+i, title:'Thread '+i, cwd:'/project'+(i%2), updatedAt:1, unread:true, readRevision:'r'+i
  }))
  const batches = []
  const {get,showView} = loadApp(ctx => {
    ctx.fetch = async (url,req) => {
      if (url === '/api/threads') return {ok:true,status:200,json:async()=>({threads:rows})}
      const {threads} = JSON.parse(req.body)
      batches.push({url,threads})
      if (batches.length === 1) {
        rows[0].readRevision = 'arrived-during-request'
        rows[51].readRevision = 'before-next-batch'
      }
      const read = threads.map(t=>t.id).filter(id=>id!=='id51')
      return {ok:true,status:200,json:async()=>({read,skipped:threads.length-read.length,failed:0})}
    }
  })
  showView(null,rows)
  const action = get('read-all')
  assert.equal(action.hidden,false)
  const first = action.onclick()
  assert.equal(action.disabled,true)
  await action.onclick()
  await first
  assert.equal(action.disabled,false)
  assert.deepEqual(batches.map(b=>[b.url,b.threads.length]),[['/api/threads/read-all',50],['/api/threads/read-all',2]])
  assert.deepEqual(batches[1].threads[1],{id:'id51',revision:'r51'})
  assert.deepEqual(rows.filter(t=>t.unread).map(t=>t.id),['id0','id51'])
  assert.equal(get('unread-filter').textContent,'未读 2')
  assert.match(get('toast').textContent,/跳过/)
})

test('read-all explains its global scope during search and clears the unread filter after success',async () => {
  const rows = ['alpha','beta'].map(id=>({id,title:id,cwd:'/demo',unread:true,readRevision:id+'-1',updatedAt:1}))
  const calls = []
  const {get,showView} = loadApp(ctx => {
    ctx.fetch = async (url,req) => {
      if (url === '/api/threads') return {ok:true,status:200,json:async()=>({threads:rows})}
      calls.push(JSON.parse(req.body))
      return {ok:true,status:200,json:async()=>({read:['alpha','beta'],skipped:0,failed:0})}
    }
  })
  showView(null,rows)
  get('query').value='alpha'
  get('unread-filter').onclick()
  const action = get('read-all')
  const cancelled = action.onclick()
  assert.match(get('confirm-message').textContent,/筛选范围外/)
  get('confirm-cancel').onclick()
  await cancelled
  assert.equal(calls.length,0)
  const confirmed = action.onclick()
  get('confirm-ok').onclick()
  await confirmed
  assert.equal(calls[0].threads.length,2)
  assert.equal(action.hidden,true)
  assert.equal(get('unread-tools').hidden,true)
  assert.equal(get('unread-filter').getAttribute('aria-pressed'),'false')
  assert.equal(get('query').value,'alpha')
  assert.match(get('toast').textContent,/2 个会话/)
})

test('interrupted read-all never clears local unread flags or retries the write automatically',async () => {
  let writes = 0
  const {get,showView} = loadApp(ctx => {
    ctx.fetch = async url => { if(url.endsWith('/read-all')) writes++; throw Error('offline') }
  })
  const row = {id:'a',title:'A',cwd:'/demo',unread:true,readRevision:'rev',updatedAt:1}
  showView(null,[row])
  await get('read-all').onclick()
  assert.equal(writes,1)
  assert.equal(get('read-all').disabled,false)
  assert.equal(row.unread,true)
  assert.match(get('toast').textContent,/刷新后重试/)
})

async function homeBoot({standalone, saved, claim, pending, linked = false, blocked = false}) {
  const requests=[]
  const storage=new Map(saved ? [['relay.token',JSON.stringify(saved)]] : [])
  const {boot,get}=loadApp(ctx=>{
    ctx.navigator.userAgent='iPhone'
    ctx.navigator.standalone=standalone
    ctx.matchMedia=q=>({matches:q.includes('max-width')})
    ctx.localStorage={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}
    if(blocked) ctx.localStorage.setItem=()=>{throw new Error('Storage denied')}
    if(pending) ctx.sessionStorage.getItem=()=>JSON.stringify({key:'pending',number:'123456',expires:Date.now()+20000})
    ctx.fetch=async(url,request)=>{
      requests.push({url,...request})
      const data={
        '/api/session':{authenticated:saved==='valid',host:'demo',homeLinked:linked},
        '/api/home/prepare':{ready:true},
        '/api/home/claim':{token:claim},
        '/api/threads':{threads:[]},
        '/api/pair/check':{status:'pending',expires:Date.now()+20000}
      }[url]
      return {ok:true,status:200,json:async()=>data}
    }
  })
  await boot()
  await new Promise(resolve=>setImmediate(resolve))
  return {requests,storage,get}
}

test('Safari prepares a Home Screen cookie and only a fresh icon claims it',async()=>{
  const safari=await homeBoot({standalone:false,saved:'valid'})
  const preparation=safari.requests.find(r=>r.url==='/api/home/prepare')
  assert.equal(preparation.credentials,'same-origin')
  assert.equal(preparation.headers.Authorization,'Bearer valid')
  assert.match(safari.get('home-help').textContent,/10 分钟/)
  const icon=await homeBoot({standalone:true,claim:'linked'})
  const claim=icon.requests.find(r=>r.url==='/api/home/claim')
  assert.equal(claim.credentials,'same-origin')
  assert.equal(claim.headers.Authorization,undefined)
  assert.equal(claim.headers['X-Relay'],'1')
  assert.equal(claim.method,'POST')
  assert.equal(icon.storage.get('relay.token'),'"linked"')
  assert.equal(icon.get('app').hidden,false)
  const threads=icon.requests.find(r=>r.url==='/api/threads')
  assert.equal(threads.credentials,'omit')
  assert.equal(threads.headers.Authorization,'Bearer linked')
  for(const input of [{standalone:false},{standalone:true,saved:'valid'},{standalone:true,saved:'expired'},
    {standalone:true,pending:true},{standalone:true,blocked:true},{standalone:false,saved:'valid',linked:true}]){
    const app=await homeBoot(input)
    assert.ok(!app.requests.some(r=>r.url.startsWith('/api/home/')))
  }
  const oldIcon=await homeBoot({standalone:true})
  assert.equal(oldIcon.get('pair').hidden,false)
  assert.equal(oldIcon.storage.has('relay.token'),false)
})

test('home page refresh checks the page once, leaves list sync separate and recovers offline',async () => {
  let reloads=0, finish
  const calls=[]
  const {get}=loadApp(ctx=>{
    ctx.location.reload=()=>{reloads++}
    ctx.fetch=(url,opts)=>{
      calls.push([url,opts.method,opts.cache])
      return new Promise(resolve=>{finish=resolve})
    }
  })
  assert.match(html,/<aside id="library">[\s\S]*?id="refresh-page"[\s\S]*?>刷新页面<\/span>[\s\S]*?<\/aside>/)
  const refresh=get('refresh-page')
  const pending=refresh.onclick()
  assert.ok(refresh.disabled && refresh.classList.contains('busy'))
  assert.equal(get('refresh-page-label').textContent,'刷新中…')
  await refresh.onclick()
  assert.deepEqual(calls,[['/','HEAD','no-store']])
  finish({ok:false})
  await pending
  assert.equal(reloads,0)
  assert.equal(refresh.disabled,false)
  assert.match(get('toast').textContent,/重试/)
  assert.equal(get('refresh-page-label').textContent,'刷新页面')
  const retry=refresh.onclick()
  finish({ok:true})
  await retry
  assert.equal(reloads,1)
  assert.notEqual(get('reload').onclick,refresh.onclick)
})

test('home page refresh protects unsent question answers on a split screen',async () => {
  let reloads=0
  const {get}=loadApp(ctx=>{
    ctx.location.reload=()=>{reloads++}
    ctx.fetch=async()=>({ok:true})
  })
  get('messages').querySelectorAll=()=>[{value:'还没写完'}]
  const first=get('refresh-page').onclick()
  await new Promise(resolve=>setImmediate(resolve))
  get('confirm-cancel').onclick()
  await first
  assert.equal(reloads,0)
  const second=get('refresh-page').onclick()
  await new Promise(resolve=>setImmediate(resolve))
  get('confirm-ok').onclick()
  await second
  assert.equal(reloads,1)
})

test('iPhone speech preview replaces the selected range, waits for final results and never sends',async () => {
  let engine, stored, calls=0
  const {get}=loadApp(ctx=>{
    ctx.window.isSecureContext=true
    ctx.window.webkitSpeechRecognition=class {
      constructor(){engine=this}
      start(){this.onstart()}
      stop(){this.stopped=true}
      abort(){}
    }
    ctx.localStorage.setItem=(_,text)=>{stored=JSON.parse(text)}
    ctx.fetch=()=>{calls++}
  })
  const draft=get('draft')
  draft.value='请修改这里。'
  draft.setSelectionRange(3,5)
  const starting=get('voice').onclick()
  assert.equal(engine,undefined)
  get('confirm-ok').onclick()
  await starting
  assert.equal(engine.lang,'zh-CN')
  engine.onresult({results:[[{transcript:'按钮'}]]})
  assert.equal(draft.value,'请修改按钮。')
  assert.equal(stored,undefined)
  assert.equal(get('send').disabled,true)
  await get('voice').onclick()
  assert.ok(engine.stopped)
  engine.onresult({results:[[{transcript:'按钮'}],[{transcript:'颜色'}]]})
  engine.onend()
  assert.equal(draft.value,'请修改按钮颜色。')
  assert.equal(stored,draft.value)
  assert.equal(draft.readOnly,false)
  assert.equal(get('send').disabled,false)
  assert.equal(calls,0)
})

test('unsupported speech, cancellation, permission errors and late results preserve the draft', async () => {
  let ctx,engine
  const {get,cancelVoice}=loadApp(c=>{ctx=c})
  const draft=get('draft')
  draft.value='原始草稿'
  await get('voice').onclick()
  assert.match(get('toast').textContent,/键盘/)
  ctx.window.isSecureContext=true
  ctx.window.SpeechRecognition=class {
    constructor(){engine=this}
    start(){this.onstart()}
    abort(){this.aborted=true}
  }
  const starting=get('voice').onclick()
  get('confirm-ok').onclick()
  await starting
  engine.onresult({results:[[{transcript:'临时'}]]})
  cancelVoice()
  assert.ok(engine.aborted)
  engine.onresult({results:[[{transcript:'迟到'}]]})
  engine.onend()
  assert.equal(draft.value,'原始草稿')
  await get('voice').onclick()
  engine.onerror({error:'not-allowed'})
  assert.match(get('toast').textContent,/允许麦克风/)
  assert.equal(draft.value,'原始草稿')
  assert.equal(get('voice-bar').hidden,true)
})

test('dictation into a question enables submit and restores the separate message draft',async () => {
  let engine
  const {get,questionCard}=loadApp(ctx=>{
    ctx.window.isSecureContext=true
    ctx.window.SpeechRecognition=class {
      constructor(){engine=this}
      start(){this.onstart()}
      stop(){this.onend()}
      abort(){}
    }
  })
  get('draft').value='保留的草稿'
  const card=questionCard({id:'item',questions:[{title:'说明',state:'pending',options:[]}]})
  const [mic]=findAll(card,n=>n.className==='tool mic')
  const [submit]=findAll(card,n=>n.type==='submit')
  const started=mic.onclick()
  get('confirm-ok').onclick()
  await started
  engine.onresult({results:[[{transcript:'题卡回答'}]]})
  assert.equal(submit.disabled,true)
  get('voice-done').onclick()
  assert.equal(findAll(card,n=>n.tag==='textarea')[0].value,'题卡回答')
  assert.equal(submit.disabled,false)
  assert.equal(get('draft').value,'保留的草稿')
  assert.equal(get('send').disabled,false)
})

test('a submitted phone answer is read-only and distinguishes delivery from answering',()=>{
  const {questionCard,answerReceipt}=loadApp(()=>{})
  const card=questionCard({id:'item',questions:[{title:'发布吗？',state:'answered',delivery:'waiting',answer:'发布'}]})
  assert.match(textOf(card),/已回答发布吗？发布/)
  assert.equal(findAll(card,n=>n.tag==='textarea'||n.tag==='button').length,0)
  const view={thread:{status:'active'},cancelling:new Set()}
  const item={id:'a',text:'发布',canCancel:true}
  const receipt=answerReceipt(view,item,true)
  assert.match(textOf(receipt),/撤回回答/)
  assert.match(textOf(receipt),/等待本轮结束/)
  assert.doesNotMatch(textOf(receipt),/已排队|已接收/)
  assert.match(textOf(answerReceipt(view,{...item,alsoAnswered:true},false)),/已有回答/)
})

test('question cards require explicit selection or text for each question and submit only once',async () => {
  const calls=[]
  const {questionCard}=loadApp(ctx=>{
    ctx.crypto={randomUUID:()=> 'request'}
    ctx.fetch=async (url,{body})=>{
      if (body) calls.push([url,JSON.parse(body)])
      return {status:200,ok:true,json:async()=>({queued:true})}
    }
  })
  const questions=[{title:'选一个',state:'pending',options:['甲','乙']},{title:'建议',state:'pending',options:[]}]
  const card=questionCard({id:'item',questions})
  const [choice]=findAll(card,n=>n.className==='answer-option')
  const [submit]=findAll(card,n=>n.type==='submit')
  const fields=findAll(card,n=>n.tag==='textarea')
  assert.ok(submit.disabled)
  choice.onclick()
  assert.ok(submit.disabled)
  assert.equal(choice.getAttribute('aria-pressed'),'true')
  fields[0].value='备注'
  fields[1].value='补充'
  fields[1].oninput()
  assert.equal(submit.disabled,false)
  assert.equal(calls.length,0)
  await Promise.all([1,2].map(()=>card.onsubmit({preventDefault(){}})))
  assert.deepEqual(calls,[['/api/threads/demo/answer',{messageId:'item',answers:['甲\n备注','补充'],requestId:'request',mode:'auto'}]])
  const answered=questionCard({id:'item',questions:[{title:'建议',state:'answered'}]})
  assert.equal(findAll(answered,n=>n.tag==='button').length,0)
  assert.match(textOf(answered),/已回答/)
})

test('richText renders headings, lists, blockquotes, tables, rules, code blocks, and safe links', () => {
  const { richText } = loadApp()
  const md = [
    '# Title **Bold**',
    '',
    'Paragraph with `code`, *em*, ~~old~~, and [docs](https://example.com/a?b=1).',
    '',
    '> Quote line 1',
    '> Quote line 2',
    '',
    '- Item A',
    '- Item B',
    '',
    '1. First',
    '2. Second',
    '',
    '---',
    '',
    '| Col 1 | Col 2 |',
    '| --- | ---: |',
    '| `a` | **b** |',
    '',
    '````js',
    '```inner```',
    'const x = 1',
    '````',
    '',
    '```py',
    'print(1)'
  ].join('\n')
  const tree = richText(md)

  assert.equal(findAll(tree, n => n.className === 'md-h1').length, 1)
  assert.equal(textOf(findAll(tree, n => n.className === 'md-h1')[0]), 'Title Bold')
  assert.equal(findAll(tree, n => n.tag === 'blockquote' && n.className === 'md-quote').length, 1)
  assert.equal(findAll(tree, n => n.tag === 'ul').length, 1)
  assert.equal(findAll(tree, n => n.tag === 'ol').length, 1)
  assert.equal(findAll(tree, n => n.tag === 'hr').length, 1)
  assert.equal(findAll(tree, n => n.className === 'table-wrap').length, 1)
  assert.equal(findAll(tree, n => n.tag === 'th').length, 2)
  assert.equal(findAll(tree, n => n.tag === 'td').length, 2)
  assert.equal(findAll(tree, n => n.tag === 'strong').length, 2)
  assert.equal(findAll(tree, n => n.tag === 'em').length, 1)
  assert.equal(findAll(tree, n => n.tag === 'del').length, 1)

  const links = findAll(tree, n => n.tag === 'a')
  assert.equal(links.length, 1)
  assert.equal(links[0].getAttribute('href'), 'https://example.com/a?b=1')
  assert.equal(links[0].getAttribute('target'), '_blank')
  assert.equal(links[0].getAttribute('rel'), 'noopener noreferrer')

  const pres = findAll(tree, n => n.tag === 'pre')
  assert.equal(pres.length, 2)
  assert.equal(pres[0].textContent, '```inner```\nconst x = 1')
  assert.equal(pres[1].textContent, 'print(1)')
})

test('richText neutralizes HTML and unsafe URL schemes', () => {
  const { richText, safeHref } = loadApp()
  for (const bad of ['javascript:alert(1)', 'data:text/html,<script>', 'file:///etc/passwd', 'vbscript:msg']) {
    assert.equal(safeHref(bad), null)
  }
  assert.equal(safeHref('https://github.com/huangshouji/CodexRelay'), 'https://github.com/huangshouji/CodexRelay')
  assert.equal(safeHref('http://127.0.0.1:17592/'), 'http://127.0.0.1:17592/')

  const malicious = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[x](javascript:alert(1))',
    '[y](data:text/html,hi)',
    '[z](file:///etc/passwd)',
    '`[notlink](https://example.com)`'
  ].join('\n\n')
  const tree = richText(malicious)
  assert.equal(findAll(tree, n => n.tag === 'script' || n.tag === 'img' || n.tag === 'a').length, 0)
  const fullText = textOf(tree)
  assert.ok(fullText.includes('<script>alert(1)</script>'))
  assert.ok(fullText.includes('[x](javascript:alert(1))'))
})

test('showFilter handles both POSIX and Windows project paths', () => {
  const { showFilter, get } = loadApp()
  const select = get('projects')
  const label = get('filter-name')

  select.value = '/Users/dev/CodexRelay/'
  showFilter()
  assert.equal(label.textContent, 'CodexRelay')

  select.value = 'C:\\Users\\hsj\\Documents\\CodexRelay\\'
  showFilter()
  assert.equal(label.textContent, 'CodexRelay')

  select.value = ''
  select.selectedOptions = [{ text: '全部项目' }]
  showFilter()
  assert.equal(label.textContent, '全部项目')
})

test('buildGroups separates pinned threads and groups the rest by normalized project path', () => {
  const { projectKey, buildGroups } = loadApp()
  assert.equal(projectKey('C:\\Users\\a\\App\\'), 'c:/users/a/app')
  assert.equal(projectKey('c:/Users/a/App'), 'c:/users/a/app')
  assert.equal(projectKey('/Users/a/App/'), '/Users/a/App')
  assert.equal(projectKey(''), '')

  const threads = [
    { id: '1', title: 'Old pinned', project: 'Alpha', cwd: 'C:\\Work\\Alpha', updatedAt: 100, status: 'idle' },
    { id: '2', title: 'New pinned', project: 'Beta', cwd: 'D:\\Other\\Beta', updatedAt: 500, status: 'active' },
    { id: '3', title: 'Alpha A', project: 'Alpha', cwd: 'C:\\Work\\Alpha\\', updatedAt: 200, status: 'idle' },
    { id: '4', title: 'Alpha B', project: 'Alpha', cwd: 'c:/Work/Alpha', updatedAt: 300, status: 'active' },
    { id: '5', title: 'Dup 1', project: 'web', cwd: '/repo1/web', updatedAt: 400, status: 'idle' },
    { id: '6', title: 'Dup 2', project: 'web', cwd: '/repo2/web', updatedAt: 250, status: 'idle' }
  ]
  const res = buildGroups(threads, { pins: new Set(['1', '2']) })
  assert.equal(res.total, 6)
  assert.deepEqual([...res.pinned.map(t => t.id)], ['2', '1'])
  assert.deepEqual([...res.projects.map(g => g.name)], ['repo1/web', 'Alpha', 'repo2/web'])
  assert.deepEqual([...res.projects[1].threads.map(t => t.id)], ['4', '3'])
  assert.equal(res.projects[1].hasActive, true)
  assert.equal(res.projects[0].hasActive, false)

  const filtered = buildGroups(threads, { pins: new Set(['1', '2']), query: 'alpha' })
  assert.equal(filtered.total, 3)
  assert.deepEqual([...filtered.pinned.map(t => t.id)], ['1'])
  assert.deepEqual([...filtered.projects.map(g => g.name)], ['Alpha'])

  const byProject = buildGroups(threads, { pins: new Set(['1', '2']), filter: 'c:/work/alpha/' })
  assert.equal(byProject.total, 3)
  assert.deepEqual([...byProject.pinned.map(t => t.id)], ['1'])
  assert.equal(byProject.projects.length, 1)
  assert.deepEqual([...byProject.projects[0].threads.map(t => t.id)], ['4', '3'])
})

test('buildGroups canonical mode keeps Desktop project order, collects unassigned threads, and merges native pins', () => {
  const { buildGroups, isPinned } = loadApp()
  const projectsMeta = [
    { id: 'p1', name: 'knightscleint' },
    { id: 'p2', name: 'ServerFakeIP' },
    { id: 'p3', name: 'milestone' }
  ]
  const threads = [
    { id: 'a', title: 'Pinned on Desktop', projectId: 'p3', project: 'milestone', pinned: true, cwd: 'E:\\m', updatedAt: 10, status: 'idle' },
    { id: 'b', title: 'Unpinned locally', projectId: 'p2', project: 'ServerFakeIP', pinned: true, cwd: 'E:\\s', updatedAt: 50, status: 'idle' },
    { id: 'c', title: 'Chat 1', projectId: null, project: '', pinned: false, cwd: 'C:\\Users\\hsj', updatedAt: 90, status: 'active' },
    { id: 'd', title: 'Chat 2', projectId: null, project: '', pinned: false, cwd: 'C:\\Docs\\2026-12-31', updatedAt: 80, status: 'idle' },
    { id: 'e', title: 'Milestone task', projectId: 'p3', project: 'milestone', pinned: false, cwd: 'E:\\m', updatedAt: 20, status: 'idle' },
    { id: 'f', title: 'Knight task', projectId: 'p1', project: 'knightscleint', pinned: false, cwd: 'E:\\k', updatedAt: 5, status: 'idle' }
  ]
  const pins = new Set(['d'])
  const unpinned = new Set(['b'])
  assert.equal(isPinned(threads[0], pins, unpinned), true)
  assert.equal(isPinned(threads[1], pins, unpinned), false)
  assert.equal(isPinned(threads[3], pins, unpinned), true)

  const res = buildGroups(threads, { pins, unpinned, projectsMeta })
  assert.equal(res.canonical, true)
  assert.deepEqual([...res.pinned.map(t => t.id)], ['d', 'a'])
  assert.deepEqual([...res.projects.map(g => g.name)], ['knightscleint', 'ServerFakeIP', 'milestone'])
  assert.deepEqual([...res.unassigned.map(t => t.id)], ['c'])

  const onlyUnassigned = buildGroups(threads, { pins, unpinned, projectsMeta, filter: '__unassigned__' })
  assert.equal(onlyUnassigned.total, 2)
  assert.deepEqual([...onlyUnassigned.pinned.map(t => t.id)], ['d'])
  assert.equal(onlyUnassigned.projects.length, 0)
  assert.deepEqual([...onlyUnassigned.unassigned.map(t => t.id)], ['c'])

  const onlyP3 = buildGroups(threads, { pins, unpinned, projectsMeta, filter: 'project:p3' })
  assert.equal(onlyP3.total, 2)
  assert.deepEqual([...onlyP3.pinned.map(t => t.id)], ['a'])
  assert.deepEqual([...onlyP3.projects.map(g => g.name)], ['milestone'])
  assert.equal(onlyP3.unassigned.length, 0)
})

test('richText renders local Markdown images as image buttons and local files as cards or chips', () => {
  const { richText } = loadApp()
  const media = {
    'C:/out/shot.png': { id: 'a'.repeat(24), kind: 'image', name: 'shot.png', mime: 'image/png', size: 2048 },
    'C:/out/app.zip': { id: 'b'.repeat(24), kind: 'file', name: 'app.zip', mime: 'application/octet-stream', size: 4096 },
    'C:/out/gone.png': { missing: true, kind: 'image', name: 'gone.png' }
  }
  const md = [
    '![截图](C:/out/shot.png)',
    '',
    '[下载包](C:/out/app.zip)',
    '',
    '请查看 [说明包](C:/out/app.zip) 或 ![丢失](C:/out/gone.png)。'
  ].join('\n')
  const tree = richText(md, { threadId: 't1', media })
  assert.equal(findAll(tree, n => n.className === 'media-image is-loading').length, 1)
  assert.equal(findAll(tree, n => n.className === 'file-card').length, 1)
  assert.equal(findAll(tree, n => n.className === 'file-chip').length, 1)
  assert.equal(findAll(tree, n => n.className === 'media-missing').length, 1)
  assert.equal(findAll(tree, n => n.tag === 'a').length, 0)
})

test('HTML cards and inline links send source only to the current sandbox and keep it alive in source view', async () => {
  const text = '<style>h1{color:red}</style><h1>报告</h1><script>demo()</script>'
  const media = {'report.HTM': { id:'abc', kind:'file', name:'report.HTM', previewable:true }}
  const requests = [], sent = []
  let listener
  const {richText, get} = loadApp(ctx => {
    ctx.fetch = async url => {
      requests.push(url)
      return {ok:true, blob:async () => new Blob([text])}
    }
    ctx.window.addEventListener = (name, fn) => { if (name === 'message') listener = fn }
    ctx.window.removeEventListener = (name, fn) => { if (name === 'message' && listener === fn) listener = null }
  })
  const tree = richText('[报告](report.HTM)\n\n查看 [报告](report.HTM)。', {threadId:'demo', media})
  const dialog = get('file-viewer'), page = get('viewer-page'), source = get('viewer-content')
  const port = {postMessage: value => sent.push(value), close() {}}
  for (const className of ['file-open', 'file-chip']) {
    findAll(tree, n => n.className === className)[0].onclick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(dialog.open, true)
    const frame = page.children[0]
    assert.equal(frame.tag, 'iframe')
    assert.equal(frame.src, '/html-preview')
    assert.equal(frame.getAttribute('sandbox'), 'allow-scripts')
    frame.contentWindow = {}
    const event = {data:'relay:html-preview', source:frame.contentWindow, origin:'null', ports:[port]}
    listener({...event, source:{}})
    listener({...event, origin:'https://example.com'})
    listener({...event, ports:[]})
    assert.deepEqual(sent, [])
    listener(event)
    assert.equal(listener, null)
    assert.deepEqual(sent.splice(0), [text])
    assert.equal(page.hidden, false)
    assert.equal(source.hidden, true)
    get('viewer-toggle').onclick()
    assert.equal(source.hidden, false)
    assert.equal(source.textContent, text)
    assert.equal(page.hidden, true)
    get('viewer-toggle').onclick()
    assert.equal(page.children[0], frame)
    assert.equal(page.hidden, false)
    dialog.close()
    dialog.onclose()
    assert.equal(page.children.length, 0)
    assert.equal(source.textContent, '')
  }
  assert.deepEqual(requests, Array(2).fill('/api/threads/demo/media/abc?preview=1'))
})

test('closing a pending HTML preview cannot replace a later plain text preview', async () => {
  const media = {
    'a.html': {id:'a', kind:'file', name:'a.html', previewable:true},
    'b.txt': {id:'b', kind:'file', name:'b.txt', previewable:true}
  }
  let finish, signal
  const response = text => ({ok:true, blob:async () => new Blob([text])})
  const {richText, get} = loadApp(ctx => {
    ctx.fetch = (url, opts) => {
      if (url.includes('/media/b?')) return response('<b>原文</b>')
      signal = opts.signal
      return new Promise(resolve => { finish = () => resolve(response('stale')) })
    }
  })
  const tree = richText('[甲](a.html)\n[乙](b.txt)', {threadId:'demo', media})
  const [a, b] = findAll(tree, n => n.className === 'file-open')
  const first = a.onclick()
  get('file-viewer').close()
  get('file-viewer').onclose()
  assert.ok(signal.aborted)
  await b.onclick()
  finish()
  await first
  assert.equal(get('viewer-content').textContent, '<b>原文</b>')
  assert.equal(get('viewer-toggle').hidden, true)
  assert.equal(get('viewer-page').children.length, 0)
})

test('annotation bubbles collapse long selections and copy all quotes, comments and extra text as plain text',async()=>{
  let copied
  const {message}=loadApp(ctx=>{ctx.navigator.clipboard.writeText=async text=>{copied=text}})
  const quote='章节\t内容\n第一章\t简介\n第二章\t详情'
  const note='<img src="x"> [文件](/tmp/example)'
  const annotations=[{quote,note},{quote:'结尾',note:'最后处理'}]
  const tree=message({role:'user',text:'另有补充',annotations})
  assert.equal(findAll(tree,n=>n.className==='annotation').length,2)
  const expanded=findAll(tree,n=>n.tag==='details')
  assert.equal(expanded.length,1)
  assert.equal(expanded[0].open,false)
  assert.equal(textOf(findAll(tree,n=>n.tag==='blockquote')[0]),quote)
  assert.equal(findAll(tree,n=>['img','a'].includes(n.tag)).length,0)
  assert.equal(textOf(findAll(tree,n=>n.className==='annotation-request')[0]),'另有补充')
  await findAll(tree,n=>n.className==='copy')[0].onclick()
  assert.equal(copied,'原文：'+quote+'\n批注：'+note+'\n\n原文：结尾\n批注：最后处理\n\n另有补充')
  const standalone=message({role:'user',text:'',annotations:annotations.slice(1)})
  assert.equal(findAll(standalone,n=>n.tag==='details').length,0)
  await findAll(standalone,n=>n.className==='copy')[0].onclick()
  assert.equal(copied,'原文：结尾\n批注：最后处理')
})

test('answers survive an offline reload and submit once without a queue dialog',async()=>{
  const saved=new Map(), calls=[]
  const setup=ctx=>{
    ctx.crypto={randomUUID:()=>'one'}
    ctx.localStorage={getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)}
    ctx.fetch=async(url,{body})=>{
      const data=JSON.parse(body)
      calls.push(data)
      if(calls.length===1) throw new Error('offline')
      return {status:200,ok:true,json:async()=>({queued:true})}
    }
  }
  const question={id:'one',questions:[{title:'选择',options:['甲','乙'],state:'pending'}]}
  const first=loadApp(setup)
  const card=first.questionCard(question)
  findAll(card,n=>n.className==='answer-option')[1].onclick()
  const [field]=findAll(card,n=>n.tag==='textarea')
  field.value='补充'
  field.oninput()
  await card.onsubmit({preventDefault(){}})
  assert.equal(first.get('confirm-dialog').open,false)
  assert.equal(calls.length,1)
  assert.equal(calls[0].mode,'auto')
  assert.equal(findAll(card,n=>n.tag==='fieldset')[0].disabled,false)
  const second=loadApp(setup)
  const reloaded=second.questionCard(question)
  assert.equal(findAll(reloaded,n=>n.tag==='textarea')[0].value,'补充')
  assert.equal(findAll(reloaded,n=>n.className==='answer-option')[1].getAttribute('aria-pressed'),'true')
  await reloaded.onsubmit({preventDefault(){}})
  assert.equal(second.get('confirm-dialog').open,false)
  assert.equal(calls.length,2)
  assert.deepEqual(calls[1],calls[0])
  assert.equal(saved.size,0)
})

test('chat uses a single automatic request without a queue dialog or client retries',async()=>{
  const calls=[]
  const {chat,get}=loadApp(ctx=>{
    ctx.fetch=async(url,{body})=>{
      const data=JSON.parse(body)
      calls.push(data.mode)
      if(data.text==='断线') throw new Error('offline')
      if(data.text==='占用') return {status:200,ok:true,json:async()=>({queued:true})}
      if(data.text==='可直达') return {status:200,ok:true,json:async()=>({direct:true,queued:false})}
      return {status:409,ok:false,json:async()=>({code:'DIRECT_UNAVAILABLE'})}
    }
  })
  await assert.rejects(chat('断线'),/无法连接/)
  assert.equal(get('confirm-dialog').open,false)
  assert.equal((await chat('可直达')).direct,true)
  assert.equal((await chat('占用')).queued,true)
  await assert.rejects(chat('状态变化'))
  assert.equal(get('confirm-dialog').open,false)
  assert.deepEqual(calls,['auto','auto','auto','auto'])
})

test('rows of local image links become a gallery even across wrapped destinations and missing media',()=>{
  const {richText}=loadApp()
  const dir='/Volumes/Demo/project/previews/'
  const text='[主畫面](\n'+dir+'title.png) · [戰鬥]('+dir+'battle.png) · [商店](<'+dir+'shop 2.png>) · [劇情]('+dir+'story (2).png)'
  const media={
    [dir+'title.png']:{kind:'image',id:'one',name:'title.png'},
    [dir+'battle.png']:{kind:'image',id:'two',name:'battle.png'},
    [dir+'shop 2.png']:{kind:'image',missing:true,name:'shop 2.png'}
  }
  const tree=richText(text,{threadId:'demo',media})
  assert.equal(findAll(tree,n=>n.className==='image-grid').length,1)
  assert.equal(findAll(tree,n=>n.tag==='img').length,2)
  assert.equal(findAll(tree,n=>n.className==='media-missing').length,2)
  assert.match(textOf(tree),/主畫面.*戰鬥.*商店.*劇情/)
  assert.doesNotMatch(textOf(tree),/Volumes|\.png|\]\(/)
  const unavailable=richText(text)
  assert.equal(findAll(unavailable,n=>n.tag==='button'||n.tag==='a'||n.tag==='img').length,0)
  assert.doesNotMatch(textOf(unavailable),/Volumes|\.png/)
})

test('inline local paths never become external links, including bold labels, without affecting code or HTTP links',()=>{
  const {richText}=loadApp()
  const path='C:/folder with spaces/release (2).zip'
  const tree=richText('说明 **[项目]('+path+')** 和 [指南](https://example.com)\n\n[截图](/Volumes/Test/shot.png)')
  assert.doesNotMatch(textOf(tree),/folder|Volumes|\.zip|\]\(/)
  assert.match(textOf(tree),/项目.*指南.*截图/)
  assert.deepEqual(findAll(tree,n=>n.tag==='a').map(n=>n.getAttribute('href')),['https://example.com/'])
  assert.equal(textOf(richText(String.fromCharCode(96)+'[示例]('+path+')'+String.fromCharCode(96))),'[示例]('+path+')')
})
