// Run outside the app directory. Never change the user's Serve routes or pairing data.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync, renameSync, rmSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { configPath, home, jsonRead, jsonWrite } from './state.mjs'
import { latestRelease, downloadRelease, requireUpdate, UpdateError, newer } from './releases.mjs'
import { progressFile, report } from './updates.mjs'
import { inspectAutostart, enableAutostart } from './autostart.mjs'
import { verifyCLI } from '../scripts/setup.mjs'

const run=(file,args,options={})=>execFileSync(file,args,{
  encoding:'utf8',stdio:'pipe',timeout:30000,windowsHide:true,...options})
const malformed='发行包内容异常，已停止升级。'
const runtime=/^(?:(?:lib|public|manager|plugins\/relay|\.agents\/plugins|scripts)\/|(?:package\.json|server\.mjs|start\.ps1|tailscale-setup\.mjs|control\.mjs|LICENSE)$)/
const shared=new Set([
  'lib/releases.mjs','lib/update-core.mjs','lib/setup-core.mjs','lib/rpc.mjs',
  'lib/state.mjs','lib/threads.mjs','lib/http-core.mjs','lib/manager-core.mjs',
  'lib/sidebar-core.mjs','manager/manage.js','plugins/relay/bridge.js'
])
const isShared=rel=>shared.has(rel)||rel.startsWith('public/')

// Read named regular files into buffers. tar never chooses a destination on disk.
export function unpack(zip,version,next,node) {
  const prefix='CodexRelay-v'+version+'/'
  const tar=(args,options)=>run(join(process.env.SystemRoot,'System32','tar.exe'),args,options)
  const list=flag=>tar([flag,zip]).trimEnd().split(/\r?\n/)
  const names=list('-tf'), details=list('-tvf')
  requireUpdate(names.length===details.length && names.length<512,malformed)
  const seen=new Set()
  let total=0
  for(const [i,name] of names.entries()) {
    requireUpdate(name.startsWith(prefix) && !name.includes('\\') && !name.includes('//') &&
      !name.split('/').some(x=>x==='.'||x==='..'),malformed)
    if(name.endsWith('/'))continue
    const entry=name.slice(prefix.length)
    const rel=entry.startsWith('windows/') ? entry.slice(8) : entry
    if(entry===rel ? !isShared(rel) : isShared(rel)||!runtime.test(rel))continue
    requireUpdate(details[i].startsWith('-') && /^[a-zA-Z0-9._/-]+$/.test(rel) &&
      !rel.split('/').some(x=>x.endsWith('.') || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(x)) &&
      !seen.has(rel.toLowerCase()),malformed)
    seen.add(rel.toLowerCase())
    const data=tar(['-xOf',zip,name],{encoding:'buffer',maxBuffer:4*1024*1024})
    total+=data.length
    requireUpdate(total<=32*1024*1024,malformed)
    const dest=join(next,rel)
    mkdirSync(dirname(dest),{recursive:true})
    writeFileSync(dest,data,{flag:'wx'})
  }
  const pkg=jsonRead(join(next,'package.json'))
  const manifest=jsonRead(join(next,'plugins/relay/.codex-plugin/plugin.json'))
  const market=jsonRead(join(next,'.agents/plugins/marketplace.json'))
  requireUpdate(pkg.name==='codex-relay' && pkg.version===version && manifest.name==='relay' &&
    manifest.version===version && market.name==='relay-local' && market.plugins?.length===1 &&
    market.plugins[0].source?.path==='./plugins/relay' &&
    [...shared,'public/index.html','public/app.js'].every(f=>seen.has(f)),malformed)
  const mcpFile=join(next,'plugins/relay/.mcp.json')
  const mcp=jsonRead(mcpFile)
  mcp.mcpServers.relay_pairing.command=node
  jsonWrite(mcpFile,mcp)
  writeFileSync(join(next,'node.txt'),node,{flag:'wx'})
  for (const file of ['server.mjs','plugins/relay/sidebar.mjs','lib/upgrade-worker.mjs','manager/manage.js'])
    run(node,['--check',join(next,file)])
}

function register(codex,version) {
  run(codex,['plugin','add','relay@relay-local'])
  const list=JSON.parse(run(codex,['plugin','list','--marketplace','relay-local','--json']))
  requireUpdate(list.installed?.some(p=>p.pluginId==='relay@relay-local' && p.enabled && p.version===version),
    '插件注册失败。')
}

async function manager(port,stop=false) {
  const origin='http://127.0.0.1:'+port
  const response=await fetch(origin+(stop?'/shutdown':'/status'),{
    redirect:'error',signal:AbortSignal.timeout(10000),method:stop?'POST':'GET',
    headers:{Origin:origin,'X-Relay-Manager':'1','X-Relay-CLI':'1','Content-Type':'application/json'},
    body:stop?JSON.stringify({id:'shutdown'}):undefined
  })
  if(!response.ok)throw new UpdateError('无法访问本机管理服务。')
  return response.json()
}

function alive(pid) {
  try { process.kill(pid,0);return true } catch { return false }
}
async function waitForExit(pid) {
  for(let n=0;n<100 && alive(pid);n++)await delay(150)
  requireUpdate(!alive(pid),'原服务仍在运行，已停止升级。')
}

async function restart(app,config,version,online) {
  const child=spawn(process.execPath,[join(app,'server.mjs')],{
    cwd:home,windowsHide:true,detached:true,stdio:'ignore'})
  let failed=false
  child.once('error',()=>{failed=true})
  child.unref()
  const deadline=Date.now()+30000
  while(!failed && child.pid && child.exitCode===null && Date.now()<deadline) {
    await delay(400)
    const status=await manager(config.managerPort).catch(()=>null)
    if(status?.pid===child.pid && status.update?.current===version && (!online||status.online))return
  }
  if(child.pid && child.exitCode===null && !failed) {
    child.kill()
    await waitForExit(child.pid)
  }
  throw new UpdateError('无法启动 Relay。')
}

export async function activate({app,next,previous,from,version,stop,plugin,reload,progress}) {
  progress('installing')
  await stop()
  try {
    renameSync(app,previous)
    renameSync(next,app)
    plugin(version)
    progress('restarting')
    await reload(version)
  } catch {
    try {
      progress('rollback')
      let pluginFailed=false
      if(existsSync(previous)){
        if(existsSync(app))renameSync(app,next)
        renameSync(previous,app)
        try {plugin(from)} catch {pluginFailed=true}
      }
      await reload(from)
      if(pluginFailed)throw new Error()
    } catch { throw new UpdateError('自动恢复未完成，请保留更新目录并手动重装原版本。') }
    throw new UpdateError('升级未完成，已恢复 v'+from+'。')
  }
}

export async function perform(dir,{latest=latestRelease,download=downloadRelease}={}) {
  const {from,release,pid,codex}=jsonRead(join(dir,'plan.json'))
  const version=release.version
  const app=join(home,'app'),previous=join(dir,'previous'),next=join(dir,'next')
  const progress=(phase,message)=>report(progressFile,from,version,phase,message)
  try {
    const config=jsonRead(configPath)
    const installed=()=>jsonRead(join(app,'package.json')).version
    requireUpdate(installed()===from && newer(version,from),'当前版本已变化，请重新检查。')
    const verified=await latest()
    requireUpdate(isDeepStrictEqual(verified,release),'GitHub 发布信息已变化，请重新检查。')
    const archive=await download(verified)
    progress('verifying')
    const zip=join(dir,'release.zip')
    writeFileSync(zip,archive,{flag:'wx'})
    unpack(zip,version,next,process.execPath)
    progress('building')
    verifyCLI(codex)
    const market=JSON.parse(run(codex,['plugin','marketplace','list','--json']))
    requireUpdate(market.marketplaces.some(m=>m.name==='relay-local' &&
      resolve(m.root).toLowerCase()===resolve(app).toLowerCase()) &&
      installed()===from && isDeepStrictEqual(config,jsonRead(configPath)),'安装位置或配置已变化。')
    const current=await manager(config.managerPort)
    requireUpdate(current.pid===pid && current.update?.current===from && !current.requests.length,
      '服务或配对状态发生变化，请重新检查。')
    await activate({app,next,previous,from,version,progress,
      stop:async()=>{
        await manager(config.managerPort,true).catch(()=>null)
        await waitForExit(pid)
      },
      plugin:v=>register(codex,v),reload:v=>restart(app,config,v,current.online)})
    try {
      const auto=inspectAutostart({appDir:app,homeDir:home})
      if(auto.enabled && !auto.matches)enableAutostart({appDir:app,homeDir:home})
    } catch { /* Never fail an otherwise successful upgrade on shortcut refresh. */ }
    progress('succeeded')
  } catch(e) {
    progress('failed',e instanceof UpdateError?e.message:'升级未完成，请检查网络、磁盘空间和 Codex 版本。')
  } finally {
    if(!existsSync(previous)||jsonRead(progressFile).phase==='succeeded')
      rmSync(dir,{recursive:true,force:true,maxRetries:3})
  }
}

if(process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url) {
  const dir=process.argv[2]
  requireUpdate(dirname(dir)===home && /^\.upgrade-[a-zA-Z0-9]{6}$/.test(basename(dir)),malformed)
  await perform(dir)
}
