import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ownedRoute } from '../scripts/setup.mjs'
const run=promisify(execFile)
export async function tsJSON(binary,args){
  const {stdout}=await run(binary,args,{windowsHide:true,timeout:5000,maxBuffer:8*1024*1024})
  return JSON.parse(stdout||'{}')
}
export function tailPeer(net,ts) {
  if(!ts || net.BackendState!=='Running')return
  const me=net.Self
  if (!me||me.ID!==ts.selfID||me.DNSName?.replace(/\.$/,'')+':7449'!==ts.host ||
      !net.CertDomains?.includes(me.DNSName.replace(/\.$/,''))) return
  const peer=Object.values(net.Peer||{}).find(p=>p.ID===ts.deviceID)
  if (!peer || peer.OS!=='iOS'||peer.Tags?.length||!peer.TailscaleIPs?.length ||
      !ts.login || ts.login!==net.User?.[peer.UserID]?.LoginName || peer.UserID!==ts.userID) return
  if (ts.tagged) {
    if(!me.Tags?.length||JSON.stringify([...me.Tags].sort())!==JSON.stringify(ts.tags))return
  } else if (me.Tags?.length||peer.UserID!==me.UserID) return
  return peer
}
export async function tailInfo(config) {
  const ts=config.ts
  if(!ts)return {online:false,peers:[],note:'请在运行目录执行 node tailscale-setup.mjs，登记你的 iPhone。'}
  try {
    const [net,routes]=await Promise.all([['status','--json'],['serve','status','--json']].map(a=>tsJSON(config.tailscale,a)))
    const device=tailPeer(net,ts)
    if(!device)return {online:false,peers:[],note:'请检查 Tailscale 连接和已登记的 iPhone。'}
    const ok=ownedRoute(routes,ts.host,7449,'http://127.0.0.1:'+config.port)
    return {online:ok,peers:[device],note:ok?(device.Online?'已登记的 iPhone 在线。':'已登记的 iPhone 暂时离线。'):'Tailscale 专用转发未就绪。'}
  } catch { return {online:false,peers:[],note:'无法检查 Tailscale 服务。'} }
}
