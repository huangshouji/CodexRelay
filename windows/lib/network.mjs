import { networkInterfaces } from 'node:os'
import { isIPv4 } from 'node:net'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { ownedRoute } from '../scripts/setup.mjs'
const run=promisify(execFile)
export function fromSubnet(ip,lan) {
  if(!isIPv4(ip)||!isIPv4(lan.ip)||!Number.isInteger(lan.prefix)||lan.prefix<16||lan.prefix>30)return false
  const privateIp=/^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/
  if(!privateIp.test(ip)||!privateIp.test(lan.ip))return false
  const n=x=>x.split('.').reduce((num,octet)=>num*256+Number(octet),0)
  const width=2**(32-lan.prefix)
  return Math.floor(n(ip)/width)===Math.floor(n(lan.ip)/width) && n(ip)%width!==0 && n(ip)%width!==width-1
}
export function lanPeer(socket,lan){
  const ip=socket.remoteAddress
  if(socket.localAddress!==lan.ip || !isIPv4(ip))return null
  // Keep physical LAN detection at the adapter's actual prefix. This optional
  // client rule only affects TCP peer addresses on the pinned 192.168 interface.
  const allowed = lan.clientCIDR==='192.168.0.0/16' && lan.ip.startsWith('192.168.')
    ? {ip:lan.ip,prefix:16} : lan
  if(!fromSubnet(ip,allowed))return null
  return 'lan:'+ip
}
export async function onInstalledNetwork(lan){
  const match=Object.values(networkInterfaces()).flat().some(i=>
    !i.internal && i.mac===lan.mac && i.cidr===lan.ip+'/'+lan.prefix)
  if(!match||!fromSubnet(lan.ip,lan)||!fromSubnet(lan.gateway,lan))return false
  try {
    const {stdout}=await run(join(process.env.SystemRoot,'System32','arp.exe'),['-a','-N',lan.ip],
      {windowsHide:true,timeout:3500})
    return stdout.split(/\r?\n/).some(line=>{
      const [ip,mac]=line.trim().toLowerCase().split(/\s+/)
      return ip===lan.gateway && mac===lan.router
    })
  } catch{return false}
}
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
  if(!ts)return {online:false,peers:[],note:'未启用 Tailscale 入口。'}
  try {
    const [net,routes]=await Promise.all([['status','--json'],['serve','status','--json']].map(a=>tsJSON(config.tailscale,a)))
    const device=tailPeer(net,ts)
    if(!device)return {online:false,peers:[],note:'请检查 Tailscale 连接和已登记的 iPhone。'}
    const ok=ownedRoute(routes,ts.host,7449,'http://127.0.0.1:'+config.port)
    return {online:ok,peers:[device],note:ok?(device.Online?'已登记的 iPhone 在线。':'已登记的 iPhone 暂时离线。'):'Tailscale 专用转发未就绪。'}
  } catch { return {online:false,peers:[],note:'无法检查 Tailscale 服务。'} }
}
