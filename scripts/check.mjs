import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import assert from 'node:assert/strict'

process.chdir(join(import.meta.dirname,'..'))
const json = path => JSON.parse(readFileSync(path,'utf8'))
const pkg=json('package.json')
const market=json('.agents/plugins/marketplace.json')
const plugin=market.plugins[0]
const root=plugin.source.path
const manifest=json(join(root,'.codex-plugin/plugin.json'))
assert.equal(manifest.name,plugin.name)
assert.equal(manifest.version,pkg.version,'Keep the release and plugin versions in sync')
assert.equal(json('windows/package.json').version,pkg.version)
assert.equal(json('windows/plugins/relay/.codex-plugin/plugin.json').version,pkg.version)
for (const prefix of ['','windows/']) {
  const page=readFileSync(prefix+'manager/index.html','utf8')
  assert.ok(page.includes('<meta name="relay-version" content="'+pkg.version+'">'),prefix+'manager version')
  for (const id of ['version','check-update','release-body']) assert.ok(page.includes('id="'+id+'"'),prefix+id)
}
assert.equal(pkg.license,'MIT')
assert.ok(readFileSync('LICENSE','utf8').includes('MIT License'))
const server=json(join(root,manifest.mcpServers)).mcpServers.relay_pairing
for (const file of [manifest.onboardingSkill,manifest.interface.composerIcon,manifest.interface.logo,server.args[0]]) {
  assert.ok(existsSync(join(root,file)),file)
}
for (const dir of ['.','scripts','lib','test','public','manager',root,'windows','windows/lib','windows/scripts','windows/plugins/relay','windows/test']) {
  for (const name of readdirSync(dir)) {
    const file=join(dir,name)
    if (/\.m?js$/.test(file)) execFileSync(process.execPath,['--check',file])
    if (process.platform==='darwin' && /\.(command|sh)$/.test(file)) execFileSync('/bin/zsh',['-n',file])
  }
}
console.log('Relay '+pkg.version+' · syntax, manifest and license OK')
