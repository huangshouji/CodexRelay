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
  assert.doesNotMatch(path,/(^|\/)(config\.json|state\.json|\.env|address\.png|Pair$|\.DS_Store|node_modules|\.codex\/)|\.(log|pem|p12|key|db|sqlite|sock|jsonl|plist|zip)$/i)
}
for (const file of ['LICENSE','.agents/plugins/marketplace.json','plugins/relay/.mcp.json',
  'plugins/relay/.codex-plugin/plugin.json','安装.command','install.mjs']) assert.ok(files.includes(file),file)
mkdirSync('dist',{recursive:true})
const filename=name+'.zip'
git('archive','--format=zip','--prefix='+name+'/','--output=dist/'+filename,tag)
const checksum=createHash('sha256').update(readFileSync('dist/'+filename)).digest('hex')
writeFileSync('dist/SHA256SUMS',checksum+'  '+filename+'\n')
console.log('dist/'+filename,checksum)
