import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

process.chdir(join(import.meta.dirname, '..'))
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const pkg = JSON.parse(readFileSync('package.json'))
assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
const name = 'CodexRelay-v' + pkg.version
const tag = 'refs/tags/v' + pkg.version
assert.equal(git('status', '--porcelain'), '', 'Commit your changes before packaging')
assert.equal(git('rev-parse', tag + '^{commit}'), git('rev-parse', 'HEAD'), 'Tag must point to HEAD')
const files = git('ls-tree', '-rz', '--name-only', tag).split('\0').filter(Boolean)
for (const path of files) {
  assert.doesNotMatch(path, /(^|\/)(config\.json|state\.json|node\.txt|\.env|address\.png|Pair$|\.DS_Store|node_modules|\.codex\/)|\.(log|pem|p12|pfx|crt|der|cer|mobileconfig|key|db|sqlite|sock|jsonl|plist|zip)$/i)
}
for (const file of ['LICENSE', '.agents/plugins/marketplace.json', 'plugins/relay/.mcp.json',
  'plugins/relay/.codex-plugin/plugin.json', '安装.command', 'install.mjs',
  '启动.command', '停止.command', '开启自启.command', '关闭自启.command', '登记手机.command',
  '暂停手机入口.command', 'scripts/node.sh', 'control.mjs', 'public/html-preview.html',
  'lib/mac-service.mjs', 'lib/mac-devices.mjs', 'lib/network.mjs',
  'lib/releases.mjs', 'lib/update-core.mjs', 'lib/setup-core.mjs', 'lib/http-core.mjs',
  'lib/manager-core.mjs', 'lib/sidebar-core.mjs', 'windows/lib/updates.mjs', 'windows/lib/upgrade-worker.mjs',
  'windows/README.md', 'windows/prepare.ps1', 'windows/start.ps1', 'windows/server.mjs',
  'windows/.agents/plugins/marketplace.json', 'windows/plugins/relay/.codex-plugin/plugin.json',
  'windows/plugins/relay/.mcp.json', 'windows/manager/qrcode.LICENSE.txt']) assert.ok(files.includes(file), file)

// Materialize shared runtime files under windows/ inside the archive only,
// so existing Windows v1.7.0-v1.8.1 updaters can one-click upgrade directly.
const legacyShared = new Set([
  'lib/setup-core.mjs', 'lib/rpc.mjs', 'lib/state.mjs', 'lib/threads.mjs',
  'lib/http-core.mjs', 'lib/manager-core.mjs', 'lib/sidebar-core.mjs',
  'manager/manage.js', 'plugins/relay/bridge.js'
])
const needsWindowsCopy = rel => legacyShared.has(rel) || rel.startsWith('public/')

mkdirSync('dist', { recursive: true })
const filename = name + '.zip'
const tmp = mkdtempSync(join(tmpdir(), 'relay-pack-'))
try {
  mkdirSync(join(tmp, 'objects'))
  const env = {
    ...process.env,
    GIT_INDEX_FILE: join(tmp, 'index'),
    GIT_OBJECT_DIRECTORY: join(tmp, 'objects'),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: join(process.cwd(), '.git', 'objects')
  }
  const gitIso = (...args) => execFileSync('git', args, { encoding: 'utf8', env }).trim()
  const entries = execFileSync('git', ['ls-tree', '-r', '-z', tag], { encoding: 'utf8' })
    .split('\0').filter(Boolean)
    .map(line => {
      const tab = line.indexOf('\t')
      const [mode, , sha] = line.slice(0, tab).split(' ')
      return { mode, sha, path: line.slice(tab + 1) }
    })
  gitIso('read-tree', tag)
  let copied = 0
  for (const { mode, sha, path } of entries) {
    if (!needsWindowsCopy(path)) continue
    gitIso('update-index', '--add', '--cacheinfo', mode + ',' + sha + ',windows/' + path)
    copied++
  }
  assert.ok(copied >= legacyShared.size + 2, 'Expected shared runtime files for legacy Windows updater')
  const tree = gitIso('write-tree')
  // Keep macOS shell scripts in LF format even when packaging on Windows.
  gitIso('-c', 'core.autocrlf=false', 'archive', '--format=zip', '--prefix=' + name + '/', '--output=dist/' + filename, tree)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
const checksum = createHash('sha256').update(readFileSync('dist/' + filename)).digest('hex')
writeFileSync('dist/SHA256SUMS', checksum + '  ' + filename + '\n')
console.log('dist/' + filename, checksum)
