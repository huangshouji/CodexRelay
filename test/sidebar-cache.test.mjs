import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'

const repo = join(import.meta.dirname, '..')
const version = JSON.parse(readFileSync(join(repo,'package.json'))).version

for (const platform of ['Windows','macOS']) {
  test(platform+' starts the cached plugin without a repository or sibling lib directory', t => {
    const home = mkdtempSync(join(tmpdir(),'relay cache #'))
    t.after(() => rmSync(home,{recursive:true,force:true}))
    const win = platform === 'Windows'
    const src = win ? join(repo,'windows') : repo
    const base = join(home,win ? 'AppData/Local' : 'Library/Application Support')
    const app = join(base,'CodexRelay/app')
    const cache = join(home,'.codex/plugins/cache/relay-local/relay',version)
    const env = {...process.env, HOME:home, USERPROFILE:home, LOCALAPPDATA:base}

    // The marketplace copies only plugins/relay. All manager assets live in app.
    cpSync(join(src,'plugins/relay'),cache,{recursive:true})
    cpSync(join(repo,'plugins/relay/bridge.js'),join(cache,'bridge.js'))
    cpSync(join(repo,'lib/sidebar-core.mjs'),join(app,'lib/sidebar-core.mjs'))
    cpSync(join(src,'manager'),join(app,'manager'),{recursive:true})
    cpSync(join(repo,'manager/manage.js'),join(app,'manager/manage.js'))
    cpSync(join(repo,'public/icon.svg'),join(app,'public/icon.svg'))
    if (!win) writeFileSync(join(app,'manager/address.png'),'fixture')

    const {args} = JSON.parse(readFileSync(join(cache,'.mcp.json'))).mcpServers.relay_pairing
    const uri = 'ui://relay/pairing-'+version+'.html'
    const input = [['initialize',{protocolVersion:'2025-11-25'}],['tools/list',{}],['resources/read',{uri}]]
      .map(([method,params],id) => JSON.stringify({jsonrpc:'2.0',id,method,params})).join('\n')+'\n'
    const replies = execFileSync(process.execPath,args,{
      cwd:cache,env,input,encoding:'utf8',windowsHide:true,timeout:15000
    }).trim().split('\n').map(line=>JSON.parse(line)).sort((a,b)=>a.id-b.id)
    assert.equal(replies[0].result.serverInfo.version,version)
    assert.equal(replies[1].result.tools[0]._meta.ui.resourceUri,uri)
    const html = replies[2].result.contents[0].text
    assert.match(html,/<title>配对管理<\/title>/)
    assert.doesNotMatch(html,/(src|href)="\/|__RELAY_VERSION__/)
    const scripts = [...html.matchAll(/<script>([^]*?)<\/script>/g)]
    assert.equal(scripts.length,win ? 3 : 2)
    for (const [,code] of scripts) new Script(code)
  })
}
