import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { request } from 'node:https'
import { checkServerIdentity } from 'node:tls'
import { State } from '../lib/state.mjs'
import { createCertificate } from '../scripts/certificate.mjs'
import { fromSubnet, lanPeer, tailPeer } from '../lib/network.mjs'
import { webServer } from '../lib/http.mjs'
test('LAN accepts only the pinned interface and subnet, not Tailscale, routed or virtual ranges',()=>{
  const lan={ip:'192.168.42.10',prefix:23}
  assert.ok(fromSubnet('192.168.43.22',lan))
  for(const ip of ['192.168.44.2','100.76.1.3','127.0.0.1','::1','192.168.43.255','192.168.42.0'])
    assert.equal(fromSubnet(ip,lan),false)
  assert.equal(lanPeer({localAddress:'10.0.0.3',remoteAddress:'192.168.42.11'},lan),null)
  assert.equal(lanPeer({localAddress:lan.ip,remoteAddress:'192.168.42.11'},lan),'lan:192.168.42.11')
})
test('opt-in 192.168 clients across Wi-Fi subnets, still pinned to the original adapter',()=>{
  const lan={ip:'192.168.42.10',prefix:23,clientCIDR:'192.168.0.0/16'}
  const check=(remoteAddress,localAddress=lan.ip)=>lanPeer({remoteAddress,localAddress},lan)
  for(const address of ['192.168.0.1','192.168.42.123','192.168.101.77','192.168.255.254'])
    assert.equal(check(address),'lan:'+address)
  assert.equal(fromSubnet('192.168.101.77',lan),false)
  assert.equal(check('192.168.101.77','127.0.0.1'),null)
  for(const address of ['192.167.101.77','192.169.101.77','192.168.0.0','192.168.255.255','172.16.10.3','10.0.0.1','100.64.2.3','127.0.0.1','0.0.0.0','192.168.101.0/24','::1'])
    assert.equal(check(address),null)
  delete lan.clientCIDR
  assert.equal(check('192.168.101.77'),null)
})
test('Tailscale validates the opted-in device and account even on tagged Windows hosts',()=>{
  const ts={deviceID:'ios1',userID:5,selfID:'pc',host:'test.ts.net:7449',login:'example',tagged:true,tags:['tag:test']}
  const net={BackendState:'Running',Self:{ID:'pc',DNSName:'test.ts.net.',Tags:['tag:test'],UserID:15},CertDomains:['test.ts.net'],
    User:{5:{LoginName:'example'}},Peer:{p:{ID:'ios1',UserID:5,TailscaleIPs:['100.90.1.2'],OS:'iOS'}}}
  assert.ok(tailPeer(net,ts))
  for(const change of [{userID:1},{selfID:'other'},{login:'different'},{deviceID:'other'},{tagged:false},{tags:['tag:other']}])
    assert.equal(tailPeer(net,{...ts,...change}),undefined)
  assert.equal(tailPeer(net,undefined),undefined)
})
test('isolated TLS with mock conversation data requires approval, rejects proxy headers and supports revocation',async t=>{
  const lan={ip:'192.168.42.10',port:7450}
  const dir=mkdtempSync(join(tmpdir(),'relay-https-fixture-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  createCertificate(dir,lan.ip)
  const cert=readFileSync(join(dir,'lan.crt')),key=readFileSync(join(dir,'lan.key'))
  const state=new State(dir)
  const host=lan.ip+':'+lan.port, origin='https://'+host
  let peer='lan:192.168.42.11'
  const server=webServer({name:'test',host},state,{list:async()=>({threads:[]})},
    {tls:{cert,key,minVersion:'TLSv1.2'},lanDevice:()=>peer})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const api=(path,body,extra={})=>new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',method:body?'POST':'GET',ca:cert,port:server.address().port,path,
      checkServerIdentity:(_,certificate)=>checkServerIdentity(lan.ip,certificate),
      headers:{host,origin,'Content-Type':'application/json','X-Relay':'1',...extra}},res=>{
      let data=''
      res.setEncoding('utf8')
      res.on('data',chunk=>data+=chunk)
      res.on('end',()=>resolve({code:res.statusCode,result:JSON.parse(data)}))
    })
    req.on('error',reject)
    req.end(body?JSON.stringify(body):undefined)
  })
  assert.equal((await api('/api/threads')).code,401)
  assert.equal((await api('/api/pair/request',{}, {'X-Forwarded-For':'192.168.42.10'})).code,403)
  assert.equal((await api('/api/pair/request',{}, {Origin:'https://invalid.test'})).code,403)
  assert.notEqual((await api('/api/pair',{code:'00000000'})).code,200)
  const ticket=(await api('/api/pair/request',{})).result
  const auth={Authorization:'Bearer '+ticket.key}
  assert.equal((await api('/api/threads',null,auth)).code,401)
  state.decide([...state.requests.keys()][0],true)
  assert.equal((await api('/api/threads',null,auth)).code,200)
  peer='lan:192.168.42.12'
  assert.equal((await api('/api/threads',null,auth)).code,401)
  peer='lan:192.168.42.11'
  state.revoke()
  assert.equal((await api('/api/threads',null,auth)).code,401)
})
