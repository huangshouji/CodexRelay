import { accessSync, constants, cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'

const common = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
const executable = path => {
  try {
    accessSync(path,constants.X_OK)
    return statSync(path).isFile()
  } catch { return false }
}

export function findTools({env = process.env, user = homedir(), execPath = process.execPath,
  exists = executable, real = realpathSync} = {}) {
  const dirs = [...new Set([...(env.PATH || '').split(':').filter(d=>isAbsolute(d)), ...common])]
  const onPath = name => dirs.map(d=>join(d,name))
  function select(key, candidates) {
    const choices = env[key] ? [env[key]] : candidates
    const file = choices.find(f=>isAbsolute(f) && exists(f))
    if (!file) throw new Error('找不到可执行文件，请检查安装或用 ' + key + ' 指定绝对路径。')
    return file
  }
  // Prefer a stable launcher if node was launched through a package manager symlink.
  const node = onPath('node').find(f=>exists(f) && real(f) === real(execPath)) || execPath
  const apps = ['/Applications',join(user,'Applications')]
  const bundled = apps.flatMap(base=>[
    join(base,'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'),
    join(base,'Codex.app/Contents/Resources/codex')
  ])
  const codex = select('RELAY_CODEX', [...bundled, ...onPath('codex')])
  const tailscale = select('RELAY_TAILSCALE', [...onPath('tailscale'),
    ...apps.map(base=>join(base,'Tailscale.app/Contents/MacOS/Tailscale'))])
  const path = [...new Set([dirname(node),dirname(codex),dirname(tailscale),...common])].join(':')
  return {node, codex, tailscale, path}
}

export function verifyCLI(binary) {
  const dir = mkdtempSync(join(tmpdir(),'relay-schema-'))
  try {
    execFileSync(binary,['app-server','generate-ts','--experimental','--out',dir],
      {stdio:'pipe',timeout:30000})
    const schema = readFileSync(join(dir,'ClientRequest.ts'),'utf8')
    const required = ['thread/list','thread/turns/list','thread/items/list','thread/queue/list',
      'thread/queue/add','thread/queue/delete','plugin/install']
    const missing = required.filter(k=>!schema.includes(JSON.stringify(k)))
    if (missing.length) throw new Error('缺少 ' + missing.join(', '))
  } catch (e) {
    const reason = e.message.startsWith('缺少 ') ? e.message : '无法生成协议定义'
    throw new Error('当前 Codex CLI 不兼容，' + reason + '。请更新桌面端或指定 RELAY_CODEX。')
  } finally { rmSync(dir,{recursive:true,force:true}) }
}

export function copyRuntime(source, destination, node) {
  for (const file of ['server.mjs','control.mjs','package.json','lib','public','manager','plugins','.agents','scripts/setup.mjs']) {
    cpSync(join(source,file),join(destination,file),{
      recursive:true,force:true,filter: path=>!/(?:^|\/)(?:\.verify|\.DS_Store|address\.png)$/.test(path)
    })
  }
  // A GUI-launched MCP server and skills cannot assume the terminal's PATH.
  const config = join(destination,'plugins/relay/.mcp.json')
  const mcp = JSON.parse(readFileSync(config,'utf8'))
  mcp.mcpServers.relay_pairing.command = node
  writeFileSync(config,JSON.stringify(mcp,null,2)+'\n',{mode:0o600})
  const runtime = join(destination,'node')
  rmSync(runtime,{force:true})
  symlinkSync(node,runtime)
}

export function ownedRoute(status,host,port,proxy) {
  const web = status.Web?.[host]?.Handlers
  return !!(status.TCP?.[port]?.HTTPS && web?.['/']?.Proxy === proxy && Object.keys(web).length === 1 &&
    !status.AllowFunnel?.[host] && Object.keys(status.Web).filter(k=>k.endsWith(':'+port)).length === 1)
}

export function routeFree(status,port) {
  const usesPort = key=>key.endsWith(':'+port)
  return !status.TCP?.[port] && !Object.keys(status.Web || {}).some(usesPort) &&
    !Object.entries(status.AllowFunnel || {}).some(([key,value])=>value && usesPort(key))
}
