// Runs once, outside the Relay launch agent. No Tailscale or authorization writes.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, renameSync, rmSync, readlinkSync, realpathSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { admin, checkSocketPath } from './admin.mjs'
import { label as serviceLabel, macService, managerOrigin, managerStatus } from './mac-service.mjs'
import { home, configPath, jsonRead } from './state.mjs'
import { latestRelease, downloadRelease, requireUpdate, UpdateError, newer } from './releases.mjs'
import { progressFile, report } from './updates.mjs'
import { copyRuntime, verifyCLI } from '../scripts/setup.mjs'

const run=(file,args,options={})=>execFileSync(file,args,{encoding:'utf8',stdio:'pipe',timeout:30000,...options})
const malformed='发行包内容异常，已停止升级。'
const runtimeFiles=/^(?:(?:lib|public|manager|plugins\/relay|\.agents\/plugins)\/|(?:Pair\.swift|package\.json|server\.mjs|control\.mjs|scripts\/setup\.mjs)$)/
// Keep the public entry points, including the next upgrade, usable after a switch.
// Additional runtime modules and assets may be introduced by future releases.
const scripts=[
  'server.mjs','control.mjs','scripts/setup.mjs','lib/updates.mjs','lib/upgrade-worker.mjs',
  'lib/update-core.mjs','lib/releases.mjs','lib/setup-core.mjs','lib/sidebar-core.mjs',
  'plugins/relay/sidebar.mjs','plugins/relay/bridge.js','manager/manage.js','public/app.js'
]
const required=[
  ...scripts,'Pair.swift','package.json','.agents/plugins/marketplace.json',
  'plugins/relay/.codex-plugin/plugin.json','plugins/relay/.mcp.json','plugins/relay/assets/relay.png',
  'manager/index.html','manager/manage.css','public/index.html','public/style.css'
]

// Extract only named regular files to buffers. The archive never chooses a filesystem destination.
export function unpack(zip,version,root) {
  const prefix='CodexRelay-v'+version+'/'
  const tar=args=>run('/usr/bin/tar',args,{maxBuffer:512*1024})
  const names=tar(['-tf',zip]).trimEnd().split('\n')
  const listing=tar(['-tvf',zip]).trimEnd().split('\n')
  requireUpdate(names.length===listing.length && names.length<512,malformed)
  const seen=new Set(), files=new Set()
  let total=0
  for (const [i,name] of names.entries()) {
    const parts=name.split('/')
    requireUpdate(name.startsWith(prefix) && !parts.includes('..') && !parts.includes('.') &&
      !name.includes('\\') && !name.includes('//') && !seen.has(name.toLowerCase()),malformed)
    seen.add(name.toLowerCase())
    if (name.endsWith('/')) {
      requireUpdate(listing[i].startsWith('d'),malformed)
      continue
    }
    requireUpdate(listing[i].startsWith('-'),malformed)
    const rel=name.slice(prefix.length)
    if (!runtimeFiles.test(rel)) continue
    requireUpdate(/^[a-zA-Z0-9._/-]+$/.test(rel) && !rel.startsWith('/'),malformed)
    const content=run('/usr/bin/tar',['-xOf',zip,name],{encoding:'buffer',maxBuffer:4*1024*1024})
    total+=content.length
    requireUpdate(total<=32*1024*1024,malformed)
    const dest=join(root,rel)
    mkdirSync(dirname(dest),{recursive:true,mode:0o700})
    writeFileSync(dest,content,{mode:0o600,flag:'wx'})
    if (content.length) files.add(rel)
  }
  requireUpdate(required.every(file=>files.has(file)),malformed)
  if (!files.has('public/html-preview.html') && files.has('lib/http-core.mjs'))
    requireUpdate(!readFileSync(join(root,'lib/http-core.mjs'),'utf8').includes('../public/html-preview.html'),malformed)
  const pkg=jsonRead(join(root,'package.json'))
  const manifest=jsonRead(join(root,'plugins/relay/.codex-plugin/plugin.json'))
  const market=jsonRead(join(root,'.agents/plugins/marketplace.json'))
  requireUpdate(pkg.name==='codex-relay' && manifest.name==='relay' && pkg.version===version &&
    manifest.version===version && market.name==='relay-local' &&
    market.plugins?.length===1 && market.plugins[0].source?.path==='./plugins/relay',malformed)
}

function register(codex,version) {
  run(codex,['plugin','add','relay@relay-local'])
  const plugins=JSON.parse(run(codex,['plugin','list','--marketplace','relay-local','--json']))
  requireUpdate(plugins.installed.some(p=>p.pluginId==='relay@relay-local' && p.enabled && p.version===version),
    '插件注册失败。')
}

export function serviceChecks(config,{read=admin,request=fetch}={}) {
  const address='https://'+config.host+'/'
  const changed='原服务或配对状态已变化，请重新检查。'
  async function asset(path,type) {
    const response=await request(managerOrigin+path,{redirect:'error',signal:AbortSignal.timeout(3000)})
    requireUpdate(response.ok && response.headers.get('content-type')?.split(';')[0]===type,
      '无法访问本机管理服务。')
    return response.text()
  }
  async function manager(status,version) {
    const info=await managerStatus(status,request)
    requireUpdate(info.update?.current===version && info.address===address &&
      (typeof info.online==='boolean' || (info.pid===undefined && info.online===null)) &&
      (!config.paused || !info.online),changed)
    return info
  }
  async function beforeSwitch(pid,version) {
    requireUpdate(Number.isSafeInteger(pid) && pid>0,changed)
    const info=await manager({pid},version).catch(()=>null)
    // Read the socket last, after the manager's potentially slower network probe.
    const status=await read('/status').catch(()=>null)
    requireUpdate(info?.pid===pid && status?.pid===pid && status.version===version && status.url===address,changed)
    requireUpdate(status.requests===0,'请先处理待确认的配对请求。')
    requireUpdate(status.tasks===0,'手机启动的任务仍在运行，请等任务完成后再升级。')
    return info.online===true
  }
  async function ready(oldPid,version,online) {
    const status=await read('/status')
    if (!Number.isSafeInteger(status.pid) || status.pid<=0 || status.pid===oldPid ||
        status.version!==version || status.url!==address) return false
    // Older releases had a socket PID but no manager PID or request counter.
    const info=await manager(status,version)
    if (online && info.online!==true) return false
    const page=await asset('/','text/html')
    if (!page.includes('<meta name="relay-version" content="'+version+'">') ||
        !page.includes('src="/manage.js"')) return false
    const script=await asset('/manage.js','text/javascript')
    return script.trim().length>0 && script===readFileSync(new URL('../manager/manage.js',import.meta.url),'utf8')
  }
  return {beforeSwitch,ready}
}

async function restart(version,online,ready) {
  const old=await admin('/status').catch(()=>null)
  const label='gui/'+process.getuid()+'/'+serviceLabel
  // KeepAlive restarts the loaded job regardless of its login preference.
  try { run('/bin/launchctl',['kill','SIGTERM',label]) }
  catch { run('/bin/launchctl',['kickstart',label]) }
  const deadline=Date.now()+30000
  while (Date.now()<deadline) {
    await delay(300)
    if (await ready(old?.pid,version,online).catch(()=>false)) return
  }
  throw new UpdateError('服务未能正常重启。')
}

export async function activate({app,next,previous,version,from,check,plugin,reload,progress}) {
  progress('installing')
  const online=await check()
  renameSync(app,previous)
  try {
    renameSync(next,app)
    plugin(version)
    progress('restarting')
    await reload(version,online)
  } catch (e) {
    try {
      // A full disk can break progress writes. Still restore the original app.
      try { progress('rollback') } catch {}
      if (existsSync(app)) renameSync(app,next)
      renameSync(previous,app)
      let pluginFailed=false
      try { plugin(from) } catch { pluginFailed=true }
      await reload(from,online)
      if (pluginFailed) throw new Error()
    } catch { throw new UpdateError('自动恢复未完成，请用原版本安装包重新安装。') }
    throw new UpdateError('新版未能正常启动，已恢复 v'+from+'。')
  }
}

export async function prepare({dir,app,version,archive,node,codex,progress}) {
  const zip=join(dir,'release.zip'), source=join(dir,'source'), next=join(dir,'next')
  writeFileSync(zip,archive,{mode:0o600,flag:'wx'})
  unpack(zip,version,source)
  progress('building')
  try { verifyCLI(codex) } catch { throw new UpdateError('当前 Codex 接口不兼容，请先更新 Codex。') }
  copyRuntime(source,next,node)
  for(const file of scripts) run(node,['--check',join(next,file)])
  run('/usr/bin/swiftc',[join(source,'Pair.swift'),'-o',join(next,'Pair')],{timeout:120000})
  copyFileSync(join(app,'manager/address.png'),join(next,'manager/address.png'))
  return next
}

async function perform(dir) {
  process.umask(0o077)
  const {from,release,label,pid}=jsonRead(join(dir,'plan.json'))
  const version=release.version
  const app=join(home,'app'), previous=join(dir,'previous')
  const progress=(phase,message)=>report(progressFile,from,version,phase,message)
  try {
    checkSocketPath()
    const config=jsonRead(configPath)
    const node=readlinkSync(join(app,'node'))
    const installed=()=>jsonRead(join(app,'package.json')).version
    requireUpdate(installed()===from && newer(version,from),'当前版本已变化，请重新检查。')
    const latest=await latestRelease()
    requireUpdate(isDeepStrictEqual(latest,release),'GitHub 发布信息已变化，请重新检查。')
    const archive=await downloadRelease(latest)
    progress('verifying')
    const next=await prepare({dir,app,version,archive,node,codex:config.codex,progress})
    const market=JSON.parse(run(config.codex,['plugin','marketplace','list','--json']))
    requireUpdate(market.marketplaces.some(m=>m.name==='relay-local' && m.root===app),'安装位置已变化，请重新检查。')
    const {beforeSwitch,ready}=serviceChecks(config)
    const service=macService()
    await activate({app,next,previous,version,from,progress,
      check:async()=>{
        requireUpdate(service.job()?.pid===pid,'原服务已变化，请重新检查。')
        const online=await beforeSwitch(pid,from)
        requireUpdate(installed()===from && isDeepStrictEqual(jsonRead(configPath),config),
          '当前版本或配置已变化，请重新检查。')
        return online
      },
      plugin:v=>register(config.codex,v),reload:(v,online)=>restart(v,online,ready)})
    progress('succeeded')
  } catch(e) {
    progress('failed',e instanceof UpdateError?e.message:'升级未完成，请检查网络、磁盘空间和 Swift 环境。')
  } finally {
    if (!existsSync(previous) || jsonRead(progressFile).phase==='succeeded')
      rmSync(dir,{recursive:true,force:true})
    if (/^local\.codex\.relay\.upgrade\.[a-zA-Z0-9]{6}$/.test(label)) {
      try { run('/bin/launchctl',['bootout','gui/'+process.getuid()+'/'+label]) } catch {}
    }
  }
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url) {
  const dir=process.argv[2]
  requireUpdate(dirname(dir)===home && /^\.upgrade-[a-zA-Z0-9]{6}$/.test(basename(dir)),malformed)
  await perform(dir)
}
