// Runs once, outside the Relay launch agent. No Tailscale or authorization writes.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync, copyFileSync, renameSync, rmSync, readlinkSync, realpathSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { admin, checkSocketPath } from './admin.mjs'
import { home, configPath, jsonRead } from './state.mjs'
import { latestRelease, downloadRelease, requireUpdate, UpdateError, newer } from './releases.mjs'
import { progressFile, report } from './updates.mjs'
import { copyRuntime, verifyCLI } from '../scripts/setup.mjs'

const run=(file,args,options={})=>execFileSync(file,args,{encoding:'utf8',stdio:'pipe',timeout:30000,...options})
const malformed='发行包内容异常，已停止升级。'
const runtimeFiles=/^(?:(?:lib|public|manager|plugins\/relay|\.agents\/plugins)\/|(?:Pair\.swift|package\.json|server\.mjs|control\.mjs|scripts\/setup\.mjs)$)/

// Extract only named regular files to buffers. The archive never chooses a filesystem destination.
export function unpack(zip,version,root) {
  const prefix='CodexRelay-v'+version+'/'
  const tar=args=>run('/usr/bin/tar',args,{maxBuffer:512*1024})
  const names=tar(['-tf',zip]).trimEnd().split('\n')
  const listing=tar(['-tvf',zip]).trimEnd().split('\n')
  requireUpdate(names.length===listing.length && names.length<512,malformed)
  const seen=new Set()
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
  }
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

async function restart(version) {
  const old=await admin('/status').catch(()=>null)
  const label='gui/'+process.getuid()+'/local.codex.relay'
  // Keep the existing login agent and plist. KeepAlive brings the service back.
  try { run('/bin/launchctl',['kill','SIGTERM',label]) }
  catch { run('/bin/launchctl',['kickstart',label]) }
  for(let i=0;i<100;i++) {
    await delay(300)
    const status=await admin('/status').catch(()=>null)
    if (!status || status.pid===old?.pid || (status.version || '1.4.0')!==version) continue
    const response=await fetch('http://127.0.0.1:17592/',{redirect:'error',signal:AbortSignal.timeout(3000)}).catch(()=>null)
    if (response?.ok && (await response.text()).includes('配对管理')) return
  }
  throw new UpdateError('服务未能正常重启。')
}

export async function activate({app,next,previous,version,from,plugin,reload,progress}) {
  progress('installing')
  renameSync(app,previous)
  try {
    renameSync(next,app)
    plugin(version)
    progress('restarting')
    await reload(version)
  } catch (e) {
    try {
      progress('rollback')
      if (existsSync(app)) renameSync(app,next)
      renameSync(previous,app)
      let pluginFailed=false
      try { plugin(from) } catch { pluginFailed=true }
      await reload(from)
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
  for(const file of ['server.mjs','plugins/relay/sidebar.mjs','lib/upgrade-worker.mjs','scripts/setup.mjs'])
    run(node,['--check',join(next,file)])
  run('/usr/bin/swiftc',[join(source,'Pair.swift'),'-o',join(next,'Pair')],{timeout:120000})
  copyFileSync(join(app,'manager/address.png'),join(next,'manager/address.png'))
  return next
}

async function perform(dir) {
  process.umask(0o077)
  const {from,release,label}=jsonRead(join(dir,'plan.json'))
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
    requireUpdate(market.marketplaces.some(m=>m.name==='relay-local' && m.root===app) &&
      installed()===from && isDeepStrictEqual(jsonRead(configPath),config),'安装位置或配置已变化，请重新检查。')
    await activate({app,next,previous,version,from,plugin:v=>register(config.codex,v),reload:restart,progress})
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
