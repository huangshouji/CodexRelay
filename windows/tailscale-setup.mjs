// Optional interactive setup. It is never invoked by the HTTP or MCP service.
import { createInterface } from 'node:readline/promises'
import { execFileSync,spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { configPath,jsonRead,jsonWrite } from './lib/state.mjs'
import { tsJSON,tailPeer } from './lib/network.mjs'
import { ownedRoute,routeFree } from './scripts/setup.mjs'
const ui=createInterface({input:process.stdin,output:process.stdout})
const cfg=jsonRead(configPath)
const proxy='http://127.0.0.1:'+cfg.port
const routes=()=>tsJSON(cfg.tailscale,['serve','status','--json'])
const apply=args=>execFileSync(cfg.tailscale,['serve',...args],{windowsHide:true,stdio:'pipe',timeout:30000})
const choose=async q=>(await ui.question(q)).trim()
const clean=s=>String(s).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'')
async function restart(){
  jsonWrite(configPath,cfg)
  try {execFileSync(process.execPath,['control.mjs','stop'],{cwd:import.meta.dirname,stdio:'ignore',windowsHide:true,timeout:13000})}
  catch {}
  await delay(900)
  const child=spawn(process.execPath,[join(import.meta.dirname,'server.mjs')],{cwd:import.meta.dirname,windowsHide:true,stdio:'ignore',detached:true})
  child.unref()
  console.log('设置已保存。请在配对管理中查看连接状态。')
}
async function main(){
  if(!process.stdin.isTTY)throw new Error()
  console.log('Codex Relay · Tailscale 私网设置\n局域网可独立使用。此处只管理 Relay 的 7449 端口。')
  if(cfg.ts){
    if(await choose('要停用本插件的 Tailscale 入口吗？输入 OFF 确认，直接回车返回。 ')!=='OFF')return
    const status=await routes()
    if(ownedRoute(status,cfg.ts.host,7449,proxy))apply(['--https=7449','off'])
    else if(!routeFree(status,7449))console.log('转发归属已改变，保留该转发。')
    delete cfg.ts
    return restart()
  }
  const net=await tsJSON(cfg.tailscale,['status','--json'])
  const me=net.Self
  const dns=me?.DNSName?.replace(/\.$/,'')
  if(net.BackendState!=='Running'||!dns||!me.ID||!net.CertDomains?.includes(dns))return console.log('请先连接 Tailscale 并启用私网 HTTPS。')
  const tagged=!!me.Tags?.length
  const ios=Object.values(net.Peer||{}).filter(p=>p.OS==='iOS'&&!p.Tags?.length&&p.ID&&
    (tagged||p.UserID===me.UserID)&&net.User?.[p.UserID]?.LoginName)
  if(!ios.length)return console.log('没有可登记的 iOS 设备。')
  if(!routeFree(await routes(),7449))return console.log('该端口已有其他用途，未更改现有转发。')
  if(tagged)console.log('此电脑使用标签身份，无法自动核对同账号。请只选本人控制的 iPhone。')
  ios.forEach((p,i)=>console.log(i+1,clean(p.HostName),clean(net.User[p.UserID].LoginName)))
  const phone=ios[Number(await choose('输入设备序号，直接回车取消。 '))-1]
  if(!phone)return
  const ts={host:dns+':7449',login:net.User[phone.UserID].LoginName,userID:phone.UserID,
    selfID:me.ID,deviceID:phone.ID,tagged,tags:[...(me.Tags||[])].sort()}
  console.log('仅允许该设备和账号请求配对，仍需电脑端确认。启用私网 HTTPS 时机器域名可能写入公开证书透明度日志。')
  if(await choose('输入 ON 开启 Tailscale Serve 私网入口，直接回车取消。 ')!=='ON')return
  if(!tailPeer(await tsJSON(cfg.tailscale,['status','--json']),ts)||!routeFree(await routes(),7449))return console.log('网络发生变化，未启用。')
  apply(['--bg','--https=7449',proxy])
  if(!ownedRoute(await routes(),ts.host,7449,proxy))return console.log('转发未通过验证。请检查 Tailscale。')
  cfg.ts=ts
  await restart()
}
try{await main()}catch{console.error('未完成设置，请检查本机 Tailscale 和 Serve 的权限。')}
finally{if(process.stdin.isTTY)await choose('按回车关闭。');ui.close()}
