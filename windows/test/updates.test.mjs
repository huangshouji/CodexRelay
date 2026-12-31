import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { activate } from '../lib/upgrade-worker.mjs'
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
