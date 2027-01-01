import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'

export function verifyCLI(binary) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-schema-'))
  try {
    execFileSync(binary, ['app-server', 'generate-ts', '--experimental', '--out', dir],
      { stdio: 'pipe', timeout: 30000 })
    const schema = readFileSync(join(dir, 'ClientRequest.ts'), 'utf8')
    const required = ['thread/list', 'thread/turns/list', 'thread/items/list', 'thread/queue/list',
      'thread/queue/add', 'thread/queue/delete', 'plugin/install', 'thread/resume', 'turn/start', 'turn/steer']
    const missing = required.filter(k => !schema.includes(JSON.stringify(k)))
    if (missing.length) throw new Error('缺少 ' + missing.join(', '))
  } catch (e) {
    const reason = e.message.startsWith('缺少 ') ? e.message : '无法生成协议定义'
    throw new Error('当前 Codex CLI 不兼容，' + reason + '。请更新桌面端或指定 RELAY_CODEX。')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

export function ownedRoute(status, host, port, proxy) {
  const web = status.Web?.[host]?.Handlers
  return !!(status.TCP?.[port]?.HTTPS && web?.['/']?.Proxy === proxy && Object.keys(web).length === 1 &&
    !Object.entries(status.AllowFunnel || {}).some(([k, value]) => value && k.endsWith(':' + port)) &&
    Object.keys(status.Web).filter(k => k.endsWith(':' + port)).length === 1)
}

export function routeFree(status, port) {
  const usesPort = key => key.endsWith(':' + port)
  return !status.TCP?.[port] && !Object.keys(status.Web || {}).some(usesPort) &&
    !Object.entries(status.AllowFunnel || {}).some(([key, value]) => value && usesPort(key))
}
