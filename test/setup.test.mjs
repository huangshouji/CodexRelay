import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, readlinkSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findTools, copyRuntime, ownedRoute, routeFree } from '../scripts/setup.mjs'
import { State } from '../lib/state.mjs'

test('finds non-default Node, Codex and Tailscale installations and honors explicit choices',()=>{
  const dir = '/tools with spaces'
  const node = join('/usr/local/bin','node')
  const cli = join(dir,'codex')
  const candidates = [node,cli,join('/Applications','Tailscale.app/Contents/MacOS/Tailscale'),'/custom/codex']
  const options = {env:{PATH:dir+':.'}, user:'/demo', execPath:'/node/22/bin/node',
    exists:p=>candidates.includes(p),real:p=>p===node?'/node/22/bin/node':p}
  const tools=findTools(options)
  assert.equal(tools.node,node)
  assert.equal(tools.codex,cli)
  assert.equal(tools.tailscale,candidates[2])
  assert.ok(!tools.path.split(':').includes('.'))
  options.env.RELAY_CODEX = '/custom/codex'
  assert.equal(findTools(options).codex,candidates[3])
  options.env.RELAY_CODEX = './codex'
  assert.throws(()=>findTools(options),/RELAY_CODEX/)
})

test('never claims a foreign, shared, or public HTTPS route',()=>{
  const host='mac.example.ts.net:7449', proxy='http://127.0.0.1:17591'
  const status={TCP:{443:{HTTPS:true}}, Web:{'other:443':{Handlers:{}}}}
  const ours=()=>ownedRoute(status,host,7449,proxy)
  assert.ok(routeFree(status,7449))
  status.AllowFunnel={[host]:true}
  assert.ok(!routeFree(status,7449))
  status.TCP[7449]={HTTPS:true}
  status.Web[host]={Handlers:{'/':{Proxy:proxy}}}
  assert.ok(!ours())
  delete status.AllowFunnel
  assert.ok(ours())
  status.Web[host].Handlers['/service']={Proxy:proxy}
  assert.ok(!ours())
  delete status.Web[host].Handlers['/service']
  status.Web[host].Handlers['/'].Proxy='http://127.0.0.1:8888'
  assert.ok(!ours())
  assert.ok(!routeFree(status,7449))
})

test('staging an update keeps credentials out of the app and resolves the MCP executable', t=>{
  const home=mkdtempSync(join(tmpdir(),'relay setup '))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const current = new State(home)
  const token=current.pair(current.newPin(),'phone')
  const app=join(home,'stage')
  const backend=join(app,'plugins/relay/.mcp.json')
  copyRuntime(join(import.meta.dirname,'..'),app,process.execPath)
  const config=JSON.parse(readFileSync(backend))
  assert.equal(config.mcpServers.relay_pairing.command,process.execPath)
  assert.equal(readlinkSync(join(app,'node')),process.execPath)
  assert.ok(existsSync(join(app,'.agents/plugins/marketplace.json')))
  for (const file of ['state.json','config.json','manager/address.png','admin.sock']) assert.ok(!existsSync(join(app,file)))
  assert.ok(new State(home).authenticate('Bearer '+token,'phone'))
})

test('macOS preflight counts socket path bytes before replacing the app',{skip:process.platform!=='darwin'},async()=>{
  const { checkSocketPath }=await import('../lib/admin.mjs')
  assert.doesNotThrow(()=>checkSocketPath('a'.repeat(103)))
  assert.throws(()=>checkSocketPath('长'.repeat(35)),/路径过长/)
})
