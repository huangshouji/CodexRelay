import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

process.chdir(join(import.meta.dirname,'..'))
const git = (...args) => execFileSync('git',args,{encoding:'utf8'}).trim()
const pkg=JSON.parse(readFileSync('package.json'))
assert.match(pkg.version,/^\d+\.\d+\.\d+$/)
const name='CodexRelay-v'+pkg.version
const tag='refs/tags/v'+pkg.version
assert.equal(git('status','--porcelain'),'','Commit your changes before packaging')
assert.equal(git('rev-parse',tag+'^{commit}'),git('rev-parse','HEAD'),'Tag must point to HEAD')
const files=git('ls-tree','-rz','--name-only',tag).split('\0')
for (const path of files.filter(Boolean)) {
  assert.doesNotMatch(path,/(^|\/)(config\.json|state\.json|node\.txt|\.env|address\.png|Pair$|\.DS_Store|node_modules|\.codex\/)|\.(log|pem|p12|pfx|crt|der|cer|mobileconfig|key|db|sqlite|sock|jsonl|plist|zip)$/i)
}
for (const file of ['LICENSE','.agents/plugins/marketplace.json','plugins/relay/.mcp.json',
  'plugins/relay/.codex-plugin/plugin.json','安装.command','install.mjs',
  'lib/releases.mjs','lib/update-core.mjs','lib/setup-core.mjs','lib/http-core.mjs',
  'lib/manager-core.mjs','lib/sidebar-core.mjs','windows/lib/updates.mjs','windows/lib/upgrade-worker.mjs',
  'windows/README.md','windows/prepare.ps1','windows/start.ps1','windows/server.mjs',
  'windows/.agents/plugins/marketplace.json','windows/plugins/relay/.codex-plugin/plugin.json',
  'windows/plugins/relay/.mcp.json','windows/manager/qrcode.LICENSE.txt']) assert.ok(files.includes(file),file)
mkdirSync('dist',{recursive:true})
const filename=name+'.zip'
// Keep macOS shell scripts in LF format even when packaging on Windows.
git('-c','core.autocrlf=false','archive','--format=zip','--prefix='+name+'/','--output=dist/'+filename,tag)
const checksum=createHash('sha256').update(readFileSync('dist/'+filename)).digest('hex')
writeFileSync('dist/SHA256SUMS',checksum+'  '+filename+'\n')
console.log('dist/'+filename,checksum)
