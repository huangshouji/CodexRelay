import { readFileSync,existsSync,appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostname } from 'node:os'
import { X509Certificate } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { State,jsonRead,configPath,home } from './lib/state.mjs'
import { Threads } from './lib/threads.mjs'
import { Codex } from './lib/rpc.mjs'
import { managerServer } from './lib/manager.mjs'
import { webServer } from './lib/http.mjs'
import { onInstalledNetwork,lanPeer,tailInfo } from './lib/network.mjs'
function log(event,err) {
  appendFileSync(join(home,'events.log'),[new Date().toISOString(),event,err?.code||'error'].join(' ')+'\n')
}
const config=jsonRead(configPath),lan=config.lan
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
const client=new Codex(getCodex())
const threads=new Threads(client,state)
const name=hostname()
const tsConfig={name,host:config.ts?.host,login:config.ts?.login,devices:[]}
const lanConfig={name,host:lan.ip+':'+lan.port}
const tls={key:readFileSync(join(home,'lan.key')),cert:readFileSync(join(home,'lan.crt')),minVersion:'TLSv1.2',handshakeTimeout:7000}
const cert=new X509Certificate(tls.cert)
if(!cert.checkIP(lan.ip))throw new Error('Wrong certificate')
const localAddress='https://'+lanConfig.host+'/'
let lanServer,tailServer,lanUntil=0,tailUntil=0,checking=false,stopping=false
let tail={online:false,peers:[],note:'正在检查私网…'}
const lanActive=()=>Date.now()<lanUntil&&Date.now()<Date.parse(cert.validTo)
const tailActive=()=>Date.now()<tailUntil
// Rolling in-memory diagnostics for the local operator. No addresses, headers, tickets or bodies.
const attempts=[]
const privateEvents=[]
function record(stage,code) {
  attempts.push({at:Date.now(),stage,code})
  if(attempts.length>32)attempts.shift()
}
function observe(server){
  const remote=s=>s?.remoteAddress&&s.remoteAddress!==lan.ip
  server.on('connection',s=>{
    const accepted=lanPeer(s,lan)&&lanActive()
    if(remote(s))record(accepted?'tcp':'outside')
    if(!accepted)s.destroy()
  })
  server.on('tlsClientError',(e,s)=>{
    if(s?.remoteAddress===lan.ip)return
    record('tlsError',/^[A-Z0-9_]{1,90}$/.test(e.code||'')?e.code:'TLS')
  })
  server.on('secureConnection',s=>{if(remote(s))record('tls')})
  server.prependListener('request',(req,res)=>{
    if(!remote(req.socket))return
    const stage=req.url==='/'?'page':req.url==='/api/session'?'session':req.url==='/api/pair/request'?'pair':'http'
    res.once('finish',()=>record(stage,res.statusCode))
  })
}
function close(server){
  if (server){server.close();server.closeAllConnections()}
}
function status(){
  const online=tailActive()&&!!tailServer?.listening
  return {online,peers:tail.peers,note:tail.note,mode:config.ts?'tail':'lan',
    lan:lanActive()&&lanServer?.listening?{url:localAddress, fingerprint:cert.fingerprint256, expires:cert.validTo,
      routed:lan.clientCIDR==='192.168.0.0/16',attempts}:null,
    tail:online?{url:'https://'+tsConfig.host+'/',events:privateEvents}:null}
}
const manager=managerServer(tsConfig,state,{network:status,stop})
manager.keepAliveTimeout=60000
manager.listen(config.managerPort,'127.0.0.1')
await once(manager,'listening')
async function refreshLAN(){
  if(config.ts)return
  if (!await onInstalledNetwork(lan)||Date.now()>=Date.parse(cert.validTo)||stopping){
    lanUntil=0
    close(lanServer);lanServer=null
    return
  }
  lanUntil=Date.now()+24500
  if(lanServer?.listening)return
  const server=webServer(lanConfig,state,threads,{tls,lanDevice:s=>lanPeer(s,lan),ready:lanActive})
  observe(server)
  server.on('error',e=>log('lan',e))
  lanServer=server
  server.listen(lan.port,lan.ip)
}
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
  server.prependListener('request',(req,res)=>{
    if(req.socket.remoteAddress!=='127.0.0.1')return
    const headers=req.headers
    const forwarded=headers['x-forwarded-for']?.split(',').at(-1)?.trim()
    const event={at:Date.now(),host:headers.host===tsConfig.host,
      https:headers['x-forwarded-proto']==='https',login:headers['tailscale-user-login']===tsConfig.login,
      device:tsConfig.devices.some(d=>d.ips.includes(forwarded))}
    res.once('finish',()=>{
      privateEvents.push({...event,status:res.statusCode})
      if(privateEvents.length>10)privateEvents.shift()
    })
  })
  server.on('error',e=>log('tailscale',e))
  tailServer=server
  server.listen(config.port,'127.0.0.1')
}
async function refresh(){
  if(checking||stopping)return
  checking=true
  try {await Promise.all([refreshLAN(),refreshTS()])}
  catch(e){log('network',e)}finally{checking=false}
}
const timer=setInterval(refresh,10000)
refresh()
function stop(){
  stopping=true
  clearInterval(timer)
  close(lanServer);close(tailServer);close(manager)
  client.close()
  setTimeout(()=>process.exit(),1500).unref()
}
process.once('SIGINT',stop)
process.once('SIGTERM',stop)
