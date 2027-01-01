import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { setImmediate as tick } from 'node:timers/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { releaseInfo, downloadRelease, latestRelease, newer } from '../lib/releases.mjs'
import { createUpdater, currentVersion, report } from '../lib/updates.mjs'
import { activate, serviceChecks, unpack } from '../lib/upgrade-worker.mjs'
import { managerServer } from '../lib/manager.mjs'
import { State } from '../lib/state.mjs'
import { makeHandler } from '../plugins/relay/sidebar.mjs'

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'relay-update-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
const digest=body=>createHash('sha256').update(body).digest('hex')
const zip=Buffer.from('release bytes'), filename='CodexRelay-v1.10.0.zip'
const sums=Buffer.from(digest(zip)+'  '+filename+'\n')
function asset(name,body) {
  return {name,size:body.length,state:'uploaded',digest:'sha256:'+digest(body),
    browser_download_url:'https://github.com/huangshouji/CodexRelay/releases/download/v1.10.0/'+name}
}
const info={body:'## Changes\r\n\r\n- 更新详情',tag_name:'v1.10.0',draft:false,prerelease:false,assets:[asset(filename,zip),asset('SHA256SUMS',sums)]}

test('the public feed accepts only exact stable release assets and numeric upgrades',async ()=>{
  assert.ok(newer('1.10.0','1.9.99'))
  for(const v of ['1.5.0','1.0.0','1.6.0-rc1','2.0.1+dev','01.20.0','../../2.0.0']) assert.ok(!newer(v,'1.5.0'))
  const feed=await latestRelease(async (url,options)=>{
    assert.equal(url,'https://api.github.com/repos/huangshouji/CodexRelay/releases/latest')
    assert.equal(options.redirect,'manual')
    return Response.json(info)
  })
  assert.equal(feed.version,'1.10.0')
  assert.equal(feed.notes,'## Changes\n\n- 更新详情')
  assert.equal(releaseInfo({...info,body:null}).notes,'')
  for (const patch of [{prerelease:true},{draft:true},{tag_name:'1.10.0'},{assets:[]},
    {assets:[...info.assets,info.assets[0]]},{assets:[info.assets[0],{...info.assets[1],digest:null}]},
    {assets:[{...info.assets[0],browser_download_url:'https://other.example/code.zip'},info.assets[1]]}])
    assert.throws(()=>releaseInfo({...info,...patch}))
})

test('download rejects foreign redirects, digest mismatches and inconsistent checksum files',async ()=>{
  const release=releaseInfo(info)
  const fake=async url=>new Response(url.endsWith(filename)?zip:sums)
  assert.deepEqual(await downloadRelease(release,fake),zip)
  await assert.rejects(downloadRelease(release,async ()=>Response.redirect('https://other.example/file')),/地址/)
  await assert.rejects(downloadRelease(release,async url=>url.endsWith(filename)?new Response(Buffer.alloc(zip.length)):fake(url)),/校验/)
  const bad=Buffer.from('0'.repeat(64)+'  '+filename+'\n')
  const changed=releaseInfo({...info,assets:[info.assets[0],asset('SHA256SUMS',bad)]})
  await assert.rejects(downloadRelease(changed,async()=>new Response(bad)),/校验/)
})

test('checks are manual, upgrades require the checked version and survive service restarts',async t=>{
  const file=join(fixture(t),'result.json')
  const calls=[]
  const opts={version:'1.5.0',file,latest:async()=>{calls.push('check');return releaseInfo(info)},
    start:(current,release)=>calls.push(current+'->'+release.version)}
  const u=createUpdater(opts)
  assert.equal(u.status().phase,'idle')
  assert.throws(()=>u.action('install','1.10.0'),{status:409})
  assert.deepEqual(calls,[])
  assert.equal(u.action('check','latest').phase,'checking')
  assert.throws(()=>u.action('check','latest'),{status:409})
  await tick()
  assert.equal(u.status().phase,'available')
  assert.equal(u.status().notes,'## Changes\n\n- 更新详情')
  assert.throws(()=>u.action('install','2.0.0'),{status:409})
  assert.equal(u.action('install','1.10.0').phase,'downloading')
  assert.throws(()=>u.action('install','1.10.0'),{status:409})
  assert.deepEqual(calls,['check','1.5.0->1.10.0'])
  report(file,'1.5.0','1.10.0','restarting')
  const next=createUpdater({...opts,version:'1.10.0'})
  assert.ok(next.status().busy)
  report(file,'1.5.0','1.10.0','succeeded')
  assert.equal(next.status().phase,'succeeded')
  next.action('check','latest')
  await tick()
  assert.equal(next.status().phase,'current')
  assert.equal(next.status().notes,undefined)
  assert.throws(()=>next.action('install','1.10.0'),{status:409})
})

test('the local manager and app bridge enforce update scope and refuse changes during pairing',async t=>{
  const dir=fixture(t), state=new State(dir)
  let launches=0
  const updates=createUpdater({version:'1.5.0',file:join(dir,'result.json'),latest:async()=>releaseInfo(info),start:()=>launches++})
  const threads={tasks:new Map()}
  const server=managerServer({devices:[{id:'mac'}]},state,{network:async()=>({peers:[]}),verify:async()=>true,updates,threads})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const origin='http://127.0.0.1:'+server.address().port
  const api=(path,body,extra={})=>fetch(origin+'/'+path,{method:body?'POST':'GET',body:body&&JSON.stringify(body),
    headers:{'Content-Type':'application/json','X-Relay-Manager':'1',Origin:origin,...extra}})
  assert.equal((await api('update/check',{id:'latest'},{Origin:'https://other.example'})).status,403)
  assert.equal((await api('update/install',{id:'1.10.0'},{'X-Forwarded-For':'127.0.0.1'})).status,403)
  assert.equal((await api('update/install',{id:'1.10.0',url:'custom'})).status,403)
  assert.equal((await api('update/install',{id:'1.10.0'})).status,409)
  const handle=makeHandler(async (path,body)=>{
    const response=await api(path,body)
    if (!response.ok) throw new Error()
    return response.json()
  })
  const call=(name,args)=>handle('tools/call',{name,arguments:args})
  const {confirmation}= (await call('pairing_status',{}))._meta
  const args={action:'update/check',id:'latest',confirmation}
  await assert.rejects(call('relay_update',{...args,confirmation:'bad'}))
  await assert.rejects(call('relay_update',{...args,action:'approve'}))
  await assert.rejects(call('relay_update',{...args,url:'https://example.org'}))
  assert.equal((await call('relay_update',args))._meta.relay.update.phase,'checking')
  const ticket=state.requestPair('phone','Safari')
  assert.equal((await api('update/install',{id:'1.10.0'})).status,409)
  state.pairStatus('phone',ticket.key,true)
  threads.tasks.set('active',{})
  assert.equal((await api('update/install',{id:'1.10.0'})).status,409)
  threads.tasks.clear()
  assert.equal((await call('relay_update',{action:'update/install',id:'1.10.0',confirmation}))._meta.relay.update.phase,'downloading')
  assert.equal(launches,1)
})

test('only app files change and a failed registration or startup restores the old version',async t=>{
  for(const failure of ['none','plugin','restart','disk']) {
    const dir=fixture(t),app=join(dir,'app'),next=join(dir,'next'),previous=join(dir,'previous')
    const state=new State(dir)
    const token=state.pair(state.newPin(),'phone')
    writeFileSync(join(dir,'config.json'),'unchanged')
    for (const [path,version] of [[app,'1.5.0'],[next,'1.10.0']]) {
      mkdirSync(path)
      writeFileSync(join(path,'version'),version)
    }
    const steps=[], reloads=[]
    const change=async ()=>activate({app,next,previous,from:'1.5.0',version:'1.10.0',progress:p=>{
      steps.push(p)
      if (failure==='disk' && p!=='installing') throw Error('ENOSPC')
    },
      check:async()=>true,
      plugin:v=>{if (failure==='plugin' && v==='1.10.0') throw Error()},
      reload:async (v,online)=>{reloads.push([v,online]);if (failure==='restart' && v==='1.10.0') throw Error()}})
    if(failure==='none') await change()
    else await assert.rejects(change(),/已恢复/)
    assert.equal(readFileSync(join(app,'version'),'utf8'),failure==='none'?'1.10.0':'1.5.0')
    assert.equal(steps.includes('rollback'),failure!=='none')
    assert.deepEqual(reloads.at(-1),[failure==='none'?'1.10.0':'1.5.0',true])
    assert.equal(readFileSync(join(dir,'config.json'),'utf8'),'unchanged')
    assert.ok(new State(dir).authenticate('Bearer '+token,'phone'))
  }
})

test('Mac rechecks the live process, pairing requests and phone tasks before touching the app',async t=>{
  const dir=fixture(t), app=join(dir,'app'), next=join(dir,'next'), previous=join(dir,'previous')
  mkdirSync(app)
  mkdirSync(next)
  const host='test.example.ts.net:7449', url='https://'+host+'/'
  const from='1.12.0', pid=123
  const original={pid,version:from,url,requests:0,tasks:0}
  for (const patch of [{pid:124},{version:'1.11.0'},{requests:1},{tasks:1},{tasks:undefined},{url:'https://other/'}]) {
    const calls=[]
    const checks=serviceChecks({host},{
      request:async()=>{
        calls.push('manager')
        return Response.json({pid,address:url,update:{current:from},online:true,requests:[],sessions:[]})
      },
      read:async()=>{calls.push('admin');return {...original,...patch}}
    })
    await assert.rejects(activate({app,next,previous,version:'1.13.0',from,
      progress:step=>calls.push(step),check:()=>checks.beforeSwitch(pid,from),
      plugin:assert.fail,reload:assert.fail}),/变化|配对请求|任务/)
    assert.deepEqual(calls,['installing','manager','admin'])
    assert.ok(existsSync(app) && existsSync(next) && !existsSync(previous))
  }
})

test('Mac restart checks the manager and requires the previous Tailscale route to recover',async t=>{
  const dir=fixture(t), config={host:'test.example.ts.net:7449',devices:[{id:'mac'}]}
  let online=true, broken=''
  const server=managerServer(config,new State(dir),{
    network:async()=>({online,peers:[]}), verify:async()=>true,
    updates:createUpdater({file:join(dir,'result.json')})
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const status={pid:process.pid,url:'https://'+config.host+'/',version:currentVersion,requests:0,tasks:0}
  const checks=serviceChecks(config,{
    read:async()=>status,
    request:async(url,options)=>{
      assert.equal(new URL(url).origin,'http://127.0.0.1:17592')
      assert.equal(options.redirect,'error')
      const path=new URL(url).pathname
      if (broken==='legacy' && path==='/status') return Response.json({
        address:status.url,update:{current:currentVersion},online,requests:[],sessions:[]
      })
      if (broken===path) {
        if (path==='/status') return new Response(null,{status:503})
        return new Response('stale',{headers:{'Content-Type':path==='/'?'text/html':'text/javascript'}})
      }
      const origin='http://127.0.0.1:'+server.address().port
      return fetch(origin+path,{...options,headers:{...options.headers,Origin:origin}})
    }
  })
  const before=()=>checks.beforeSwitch(status.pid,currentVersion)
  const ready=wasOnline=>checks.ready(status.pid+1,currentVersion,wasOnline)
  assert.equal(await before(),true)
  assert.equal(await checks.ready(status.pid,currentVersion,true),false)
  assert.equal(await checks.ready(status.pid+1,'1.0.0',true),false)
  online=false
  assert.equal(await ready(true),false)
  assert.equal(await before(),false)
  assert.equal(await ready(false),true)
  online=true
  assert.equal(await ready(true),true)
  for (broken of ['/','/manage.js']) assert.equal(await ready(true),false)
  broken='/status'
  await assert.rejects(before(),/变化/)
  await assert.rejects(ready(true),/管理页/)
  broken='legacy'
  await assert.rejects(ready(true),/管理端口/)
  delete status.requests
  delete status.tasks
  assert.equal(await ready(true),true)
  await assert.rejects(before(),/变化/)
})

function macArchive(t) {
  const dir=fixture(t), name='CodexRelay-v'+currentVersion, root=join(dir,name)
  mkdirSync(root)
  for (const file of ['package.json','server.mjs','control.mjs','Pair.swift','plugins','.agents',
    'lib','manager','public','scripts/setup.mjs'])
    cpSync(join(import.meta.dirname,'..',file),join(root,file),{recursive:true})
  const zip=join(dir,'test.zip')
  const stage=(exclude='')=>{
    const omit=exclude?['--exclude',name+'/'+exclude]:[]
    execFileSync('/usr/bin/tar',['--format','zip','-cf',zip,...omit,name],{cwd:dir,env:{...process.env,COPYFILE_DISABLE:'1'}})
    const next=mkdtempSync(join(dir,'next-'))
    unpack(zip,currentVersion,next)
    return next
  }
  return {root,stage}
}

test('Mac archive requires the phone, manager and updater entry points and allows new modules',
  {skip:process.platform!=='darwin'},t=>{
  const {root,stage}=macArchive(t)
  writeFileSync(join(root,'lib/future.mjs'),'export const future=true')
  assert.ok(existsSync(join(stage(),'lib/future.mjs')))
  for (const file of ['manager/manage.js','public/app.js','lib/upgrade-worker.mjs'])
    assert.throws(()=>stage(file),/内容异常/)
})

test('Mac archive requires the preview shell only when referenced',{skip:process.platform!=='darwin'},t=>{
  const {root,stage}=macArchive(t)
  const http=join(root,'lib/http-core.mjs')
  writeFileSync(http,"const shell='../public/html-preview.html'")
  assert.throws(()=>stage('public/html-preview.html'),/内容异常/)
  writeFileSync(http,'// future release without the preview route')
  assert.doesNotThrow(()=>stage('public/html-preview.html'))
})

test('archive staging rejects symlinks',{skip:process.platform!=='darwin'},t=>{
  const {root,stage}=macArchive(t)
  symlinkSync('/tmp',join(root,'public/link'))
  assert.throws(()=>stage(),/内容异常/)
})
