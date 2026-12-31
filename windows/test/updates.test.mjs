import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { activate, unpack } from '../lib/upgrade-worker.mjs'
import { createUpdater } from '../lib/updates.mjs'
import { setImmediate as tick } from 'node:timers/promises'

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'relay upgrade-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

test('checking is manual, resets old notes and does not install an unchecked build',async t=>{
  const file=join(fixture(t),'result.json')
  const feed=[{version:'1.8.0',notes:'修复问题'},{version:'1.9.0'},{version:'1.7.0'}]
  const updates=createUpdater({file,version:'1.7.0',latest:()=>feed.shift(),start:assert.fail})
  assert.equal(updates.status().phase,'idle')
  assert.equal(feed.length,3)
  for (const notes of ['修复问题','此版本未提供更新说明。',undefined]){
    assert.equal(updates.action('check','latest').notes,undefined)
    await tick()
    assert.equal(updates.status().notes,notes)
    assert.throws(()=>updates.action('install','2.0.0'),{status:409})
  }
  assert.equal(updates.status().phase,'current')
})

for (const fail of ['none','plugin','startup']) {
  test('Windows program switch and recovery: '+fail,async t=>{
    const dir=fixture(t),app=join(dir,'app'),next=join(dir,'next'),previous=join(dir,'previous')
    const from='1.7.0',version='1.8.0',actions=[]
    for(const [path,v] of [[app,from],[next,version]]) {
      mkdirSync(path)
      writeFileSync(join(path,'version'),v)
    }
    const change=()=>activate({app,next,previous,from,version,
      progress:p=>actions.push(p),stop:async()=>actions.push('stop'),
      plugin:v=>{actions.push('plugin-'+v);if(fail==='plugin' && v===version)throw new Error()},
      reload:async v=>{actions.push('start-'+v);if(fail==='startup' && v===version)throw new Error()}})
    if(fail==='none')await change()
    else {
      await assert.rejects(change(),/已恢复/)
      assert.deepEqual(actions.slice(-3),['rollback','plugin-'+from,'start-'+from])
    }
    assert.equal(readFileSync(join(app,'version'),'utf8'),fail==='none'?version:from)
  })
}

test('Windows unpack takes shared modules and public assets from root, skipping shims', t=>{
  const dir=fixture(t), stage=join(dir,'stage'), next=join(dir,'next'), zip=join(dir,'release.zip')
  const version=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version
  const prefix='CodexRelay-v'+version
  const shared=[
    'lib/releases.mjs','lib/update-core.mjs','lib/setup-core.mjs','lib/rpc.mjs',
    'lib/state.mjs','lib/threads.mjs','lib/http-core.mjs','lib/manager-core.mjs',
    'lib/sidebar-core.mjs','manager/manage.js','plugins/relay/bridge.js'
  ]
  const write=(rel,data)=>{
    const full=join(stage,prefix,rel)
    mkdirSync(join(full,'..'),{recursive:true})
    writeFileSync(full,data)
  }
  const pkg=JSON.stringify({name:'codex-relay',version})
  const plugin=JSON.stringify({name:'relay',version})
  const market=JSON.stringify({name:'relay-local',plugins:[{name:'relay',source:{path:'./plugins/relay'}}]})
  const mcp=JSON.stringify({mcpServers:{relay_pairing:{command:'node',args:['./sidebar.mjs']}}})
  for(const rel of shared){
    write(rel, rel==='manager/manage.js' ? '// root manage' : '// root '+rel)
    if(rel.startsWith('lib/')) write('windows/'+rel, 'export * from "../../'+rel+'"')
  }
  write('public/index.html','<!doctype html>')
  write('public/app.js','// root app')
  write('windows/package.json',pkg)
  write('windows/server.mjs','// windows server')
  write('windows/plugins/relay/.codex-plugin/plugin.json',plugin)
  write('windows/plugins/relay/.mcp.json',mcp)
  write('windows/plugins/relay/sidebar.mjs','// windows sidebar')
  write('windows/.agents/plugins/marketplace.json',market)
  write('windows/lib/upgrade-worker.mjs','// windows worker')
  const tar=join(process.env.SystemRoot,'System32','tar.exe')
  execFileSync(tar,['-a','-cf',zip,'-C',stage,prefix],{windowsHide:true})
  unpack(zip,version,next,process.execPath)
  for(const rel of shared){
    assert.ok(existsSync(join(next,rel)),rel)
    assert.match(readFileSync(join(next,rel),'utf8'),/^\/\/ root /)
  }
  assert.equal(readFileSync(join(next,'public/app.js'),'utf8'),'// root app')
  assert.equal(readFileSync(join(next,'server.mjs'),'utf8'),'// windows server')
  assert.equal(JSON.parse(readFileSync(join(next,'plugins/relay/.mcp.json'),'utf8')).mcpServers.relay_pairing.command,process.execPath)
})
