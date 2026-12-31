import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { home, jsonRead, jsonWrite, RelayError } from './state.mjs'
import { createUpdaterCore } from './update-core.mjs'

export const currentVersion=jsonRead(new URL('../package.json',import.meta.url)).version
export const progressFile=join(home,'update-result.json')
export const report=(file,from,target,phase,message='')=>
  jsonWrite(file,{from,target,phase,message,time:Date.now()})

function schedule(from,release,codex) {
  const dir=mkdtempSync(join(home,'.upgrade-'))
  try {
    jsonWrite(join(dir,'plan.json'),{from,release,pid:process.pid,codex})
    // Use a working directory outside app so Windows can replace the running build.
    const child=spawn(process.execPath,[join(import.meta.dirname,'upgrade-worker.mjs'),dir],
      {cwd:home,windowsHide:true,stdio:'ignore',detached:true})
    child.once('error',()=>report(progressFile,from,release.version,'failed','无法启动更新程序。'))
    child.unref()
  } catch(e) {
    rmSync(dir,{recursive:true,force:true})
    throw e
  }
}

export function createUpdater({version=currentVersion,file=progressFile,latest,codex,
    start=(from,release)=>schedule(from,release,codex)}={}) {
  return createUpdaterCore({version,file,latest,start,jsonRead,report,RelayError})
}
