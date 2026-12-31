import { latestRelease, newer, releaseStatus, UpdateError } from './releases.mjs'

const active = new Set(['downloading','verifying','building','installing','restarting','rollback'])

// The two platforms provide their own persistence and restart mechanisms.
export function createUpdaterCore({version,file,latest=latestRelease,start,jsonRead,report,RelayError}) {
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
        check=releaseStatus(release,version)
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
      catch { report(file,version,id,'failed','无法启动更新程序，请检查本机权限。') }
    } else throw new RelayError(400,'更新操作无效。')
    return status()
  }
  return {status,action}
}
