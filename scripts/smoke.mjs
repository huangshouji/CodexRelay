// Build and register the plugin twice in a disposable home. No launchctl or Serve writes.
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { findTools, copyRuntime, verifyCLI } from './setup.mjs'
import { State } from '../lib/state.mjs'

assert.equal(process.platform,'darwin','macOS required')
const {node,codex}=findTools()
const root=join(import.meta.dirname,'..')
const home=realpathSync(mkdtempSync(join(tmpdir(),'relay smoke ')))
const app=join(home,'Library/Application Support/CodexRelay/app')
const env={...process.env,HOME:home,CODEX_HOME:join(home,'.codex')}
const run=(file,args,input='')=>execFileSync(file,args,{cwd:home,env,input,encoding:'utf8',timeout:90000})
const plugin=(...args)=>run(codex,['plugin',...args])
const read=file=>JSON.parse(readFileSync(file,'utf8'))
const version=read(join(root,'package.json')).version
try {
  verifyCLI(codex)
  mkdirSync(env.CODEX_HOME)
  mkdirSync(join(app,'..'),{recursive:true})
  const state=new State(join(app,'..'))
  const token=state.pair(state.newPin(),'demo')
  for(const phase of ['install','update']) {
    const staged=join(home,'next')
    copyRuntime(root,staged,node)
    run('/usr/bin/swiftc',[join(root,'Pair.swift'),'-o',join(staged,'Pair')])
    run(join(staged,'Pair'),[join(staged,'manager/address.png')],'https://mac.example.ts.net:7449/\n\n')
    if(phase==='update') renameSync(app,join(home,'previous'))
    renameSync(staged,app)
    if(phase==='install') plugin('marketplace','add',app)
    plugin('add','relay@relay-local')
    const installed=JSON.parse(plugin('list','--marketplace','relay-local','--json')).installed
    assert.ok(installed.some(p=>p.pluginId==='relay@relay-local' && p.version===version && p.enabled))
    const cached=join(env.CODEX_HOME,'plugins/cache/relay-local/relay',version)
    const config=read(join(cached,'.mcp.json')).mcpServers.relay_pairing
    const messages=[
      ['initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'smoke',version},capabilities:{}}],
      ['tools/list',{}],['resources/read',{uri:'ui://relay/pairing-'+version+'.html'}]
    ].map(([method,params],id)=>JSON.stringify({jsonrpc:'2.0',id,method,params})).join('\n')+'\n'
    const result=execFileSync(config.command,config.args,{cwd:cached,env,input:messages,encoding:'utf8',timeout:15000})
      .trim().split('\n').map(line=>JSON.parse(line)).sort((a,b)=>a.id-b.id)
    assert.equal(result[0].result.serverInfo.version,version)
    assert.equal(result[1].result.tools[0]._meta['openai/ui'].entrypoints[0].type,'global')
    assert.ok(result[2].result.contents[0].text.includes('data:image/png;base64,'))
    assert.ok(new State(join(app,'..')).authenticate('Bearer '+token,'demo'))
    console.log(phase+' · Swift QR, local marketplace, sidebar, pairing state OK')
  }
} finally { rmSync(home,{recursive:true,force:true}) }
