import {verify} from '../lib/verify.mjs'
import {createServer} from 'node:http'
import {once} from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'
test('Windows checks the local TCP owner and fails closed', async t=>{
  const server=createServer(async (req,res)=>res.end(JSON.stringify(await verify(req.socket))))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/')
  assert.equal(await response.json(),true)
  assert.equal(await verify({remoteAddress:'192.168.1.1',localAddress:'127.0.0.1'}),false)
  assert.equal(await verify({remoteAddress:'127.0.0.1',localAddress:'127.0.0.1',remotePort:1,localPort:server.address().port}),false)
})
