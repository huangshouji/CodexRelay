import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tailPeer, tailInfo } from '../lib/network.mjs'

test('Tailscale validates the opted-in device and account even on tagged Windows hosts',()=>{
  const ts={deviceID:'ios1',userID:5,selfID:'pc',host:'test.ts.net:7449',login:'example',tagged:true,tags:['tag:test']}
  const net={BackendState:'Running',Self:{ID:'pc',DNSName:'test.ts.net.',Tags:['tag:test'],UserID:15},CertDomains:['test.ts.net'],
    User:{5:{LoginName:'example'}},Peer:{p:{ID:'ios1',UserID:5,TailscaleIPs:['100.90.1.2'],OS:'iOS'}}}
  assert.ok(tailPeer(net,ts))
  for(const change of [{userID:1},{selfID:'other'},{login:'different'},{deviceID:'other'},{tagged:false},{tags:['tag:other']}])
    assert.equal(tailPeer(net,{...ts,...change}),undefined)
  assert.equal(tailPeer(net,undefined),undefined)
})

test('untagged Windows hosts require an untagged iPhone under the same account', async ()=>{
  const ts={deviceID:'ios1',userID:5,selfID:'pc',host:'demo.ts.net:7449',login:'example',tagged:false}
  const peer={ID:'ios1',UserID:5,TailscaleIPs:['100.90.1.2'],OS:'iOS'}
  const net={BackendState:'Running',Self:{ID:'pc',DNSName:'demo.ts.net.',UserID:5},CertDomains:['demo.ts.net'],
    User:{5:{LoginName:'example'}},Peer:{p:peer}}
  assert.equal(tailPeer(net,ts),peer)
  for (const patch of [{UserID:6},{OS:'linux'},{Tags:['tag:test']},{TailscaleIPs:[]}])
    assert.equal(tailPeer({...net,Peer:{p:{...peer,...patch}}},ts),undefined)
  assert.equal(tailPeer({...net,Self:{...net.Self,UserID:6}},ts),undefined)
  assert.equal(tailPeer({...net,BackendState:'Stopped'},ts),undefined)
  assert.equal((await tailInfo({})).online,false)
})
