import { readFileSync,existsSync,appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostname } from 'node:os'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { State,jsonRead,configPath,home } from './lib/state.mjs'
import { Threads } from './lib/threads.mjs'
import { Codex } from './lib/rpc.mjs'
import { managerServer } from './lib/manager.mjs'
import { createUpdater } from './lib/updates.mjs'
import { webServer } from './lib/http.mjs'
import { tailInfo } from './lib/network.mjs'
function log(event,err) {
  appendFileSync(join(home,'events.log'),[new Date().toISOString(),event,err?.code||'error'].join(' ')+'\n')
}
const config=jsonRead(configPath)
const state=new State()
const ps=join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
function getCodex(){
  if(existsSync(config.codex))return config.codex
  const path=execFileSync(ps,['-NoProfile','-NonInteractive','-Command','(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation'],
    {encoding:'utf8',timeout:8000,windowsHide:true}).trim()
  const exe=join(path,'app/resources/codex.exe')
  if(!path||!existsSync(exe))throw new Error('Codex unavailable')
  return exe
}
const codex=getCodex()
const client=new Codex(codex)
const threads=new Threads(client,state)
const name=hostname()
const tsConfig={name,host:config.ts?.host,login:config.ts?.login,devices:[]}
let tailServer,tailUntil=0,checking=false,stopping=false
let tail={online:false,peers:[],note:'正在检查私网…'}
const tailActive=()=>Date.now()<tailUntil
function close(server){
  if (server){server.close();server.closeAllConnections()}
}
function status(){
  const online=tailActive()&&!!tailServer?.listening
  return {online,peers:tail.peers,note:tail.note,
    tail:online?{url:'https://'+tsConfig.host+'/'}:null}
}
const manager=managerServer(tsConfig,state,{threads,network:status,stop,updates:createUpdater({codex})})
manager.keepAliveTimeout=60000
manager.listen(config.managerPort,'127.0.0.1')
await once(manager,'listening')
async function refreshTS(){
  tail=await tailInfo(config)
  if(!config.ts||stopping)return
  if(!tail.online){
    tailUntil=0;tsConfig.devices=[]
    close(tailServer);tailServer=null
    return
  }
  const peer=tail.peers[0]
  tsConfig.devices=[{id:peer.ID,name:peer.HostName,ips:peer.TailscaleIPs}]
  tailUntil=Date.now()+24500
  if(tailServer?.listening)return
  const server=webServer(tsConfig,state,threads,{ready:tailActive})
  server.on('error',e=>log('tailscale',e))
  tailServer=server
  server.listen(config.port,'127.0.0.1')
}
async function refresh(){
  if(checking||stopping)return
  checking=true
  try {await refreshTS()}
  catch(e){log('network',e)}finally{checking=false}
}
const timer=setInterval(refresh,10000)
refresh()
function stop(){
  stopping=true
  clearInterval(timer)
  close(tailServer);close(manager)
  client.close()
  setTimeout(()=>process.exit(),1500).unref()
}
process.once('SIGINT',stop)
process.once('SIGTERM',stop)
