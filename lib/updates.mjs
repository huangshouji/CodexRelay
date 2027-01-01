import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { home, jsonRead, jsonWrite, RelayError } from './state.mjs'
import { createUpdaterCore } from './update-core.mjs'

export const currentVersion=jsonRead(new URL('../package.json',import.meta.url)).version
export const progressFile=join(home,'update-result.json')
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
    jsonWrite(join(dir,'plan.json'),{from,release,label,pid:process.pid})
    const file=join(dir,'job.plist')
    const xml=execFileSync('/usr/bin/plutil',['-convert','xml1','-o','-','-'],{input:JSON.stringify(spec)})
    writeFileSync(file,xml,{mode:0o600})
    execFileSync('/bin/launchctl',['bootstrap','gui/'+process.getuid(),file],{stdio:'pipe',timeout:10000})
  } catch (e) {
    rmSync(dir,{recursive:true,force:true})
    throw e
  }
}

export function createUpdater({version=currentVersion, file=progressFile, latest, start=schedule}={}) {
  return createUpdaterCore({version,file,latest,start,jsonRead,report,RelayError})
}
