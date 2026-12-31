import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { home, jsonRead, jsonWrite, RelayError } from './state.mjs'
import { latestRelease, newer, UpdateError } from './releases.mjs'

export const currentVersion=jsonRead(new URL('../package.json',import.meta.url)).version
export const progressFile=join(home,'update-result.json')
const active = new Set(['downloading','verifying','building','installing','restarting','rollback'])
export const report=(file,from,target,phase,message='')=>
  jsonWrite(file,{from,target,phase,message,time:Date.now()})

// A transient launchd job survives the Relay restart. It has no login item.
function schedule(from, release) {
  const dir=mkdtempSync(join(home,'.upgrade-'))
  try {
    const label='local.codex.relay.upgrade.'+dir.slice(-6)
    const spec={
      Label:label, RunAtLoad:true, LaunchOnlyOnce:true, WorkingDirectory:home,
      ProgramArguments:[join(home,'app/node'),join(import.meta.dirname,'upgrade-worker.mjs'),dir],
      EnvironmentVariables:{HOME:homedir(),PATH:process.env.PATH,LANG:'en_US.UTF-8'}
    }
    jsonWrite(join(dir,'plan.json'),{from,release,label})
    const file=join(dir,'job.plist')
    const xml=execFileSync('/usr/bin/plutil',['-convert','xml1','-o','-','-'],{input:JSON.stringify(spec)})
    writeFileSync(file,xml,{mode:0o600})
    execFileSync('/bin/launchctl',['bootstrap','gui/'+process.getuid(),file],{stdio:'pipe',timeout:10000})
  } catch (e) {
    rmSync(dir,{recursive:true,force:true})
    throw e
  }
}

export function createUpdater({version=currentVersion, file=progressFile, latest=latestRelease, start=schedule}={}) {
  let check=null, candidate=null, checking=false
  function status() {
    const progress=jsonRead(file,null)
    const current={current:version}
    if (progress && (progress.from===version||progress.target===version) && !check) {
      if (active.has(progress.phase)) {
        if (Date.now()-progress.time<10*60_000) return {...current,...progress,busy:true}
        return {...current,phase:'failed',message:'升级超时，请检查当前版本后重试。'}
      }
      if (Date.now()-progress.time<24*3600_000 &&
          (progress.phase!=='succeeded'||progress.target===version)) return {...current,...progress}
    }
    if (check?.phase==='available' && Date.now()-check.checkedAt>15*60_000)
      return {...current,phase:'idle',message:'版本信息已过期，请重新检查。'}
    return {...current,...(check || {phase:'idle'}),busy:checking}
  }
  function action(name, id) {
    if (status().busy) throw new RelayError(409,'已有更新操作正在进行。')
    if (name==='check' && id==='latest') {
      checking=true
      candidate=null
      check={phase:'checking',checkedAt:Date.now()}
      // Polling /status never triggers a GitHub request.
      Promise.resolve().then(latest).then(release=>{
        candidate=release
        check={phase:newer(release.version,version)?'available':'current',latest:release.version,checkedAt:Date.now()}
      }).catch(e=>{
        check={phase:'failed',checkedAt:Date.now(),message:e instanceof UpdateError?e.message:'无法连接 GitHub，请检查网络后重试。'}
      }).finally(()=>{checking=false})
    } else if (name==='install') {
      if (status().phase!=='available' || !candidate || id!==candidate.version || !newer(id,version))
        throw new RelayError(409,'版本信息已变化，请重新检查。')
      const release=candidate
      check=candidate=null
      report(file,version,id,'downloading')
      try { start(version,release) }
      catch { report(file,version,id,'failed','无法启动更新程序，请检查 macOS 登录项。') }
    } else throw new RelayError(400,'更新操作无效。')
    return status()
  }
  return {status,action}
}
