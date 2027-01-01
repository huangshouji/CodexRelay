import { waitForPhone } from './lib/manager-core.mjs'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { home, uuid } from './lib/state.mjs'
import { disableAutostart, enableAutostart, inspectAutostart } from './lib/autostart.mjs'

const origin = 'http://127.0.0.1:17592'

async function api(route, body) {
  const r = await fetch(origin + '/' + route, {
    method: body ? 'POST' : 'GET',
    headers: {
      'X-Relay-Manager': '1',
      'X-Relay-CLI': '1',
      'Content-Type': 'application/json',
      Origin: origin
    },
    redirect: 'error',
    signal: AbortSignal.timeout(10500),
    body: body ? JSON.stringify(body) : undefined
  })
  if (!r.ok) throw new Error('状态不可用')
  return r.json()
}

function autostartLabel(info) {
  if (!info.enabled) return '未启用'
  return info.matches ? `已启用（${info.path}）` : '需更新（可执行 node control.mjs autostart on）'
}

async function handleAutostart(mode = 'status') {
  if (mode === 'on') {
    const info = enableAutostart({ appDir: import.meta.dirname, homeDir: home })
    console.log('已启用登录自启动  ' + info.path)
    return
  }
  if (mode === 'off') {
    const info = disableAutostart()
    console.log(info.removed ? '已关闭登录自启动。' : '登录自启动未启用。')
    return
  }
  if (mode === 'status') {
    const info = inspectAutostart({ appDir: import.meta.dirname, homeDir: home })
    console.log('登录自启动  ' + autostartLabel(info))
    return
  }
  throw new Error('用法：node control.mjs autostart [on|off|status]')
}

async function startService() {
  const running = await api('status').catch(() => null)
  if (running) {
    console.log('本机服务已在运行。')
    return
  }
  const server = join(import.meta.dirname, 'server.mjs')
  if (!existsSync(server)) throw new Error('未找到 server.mjs。')
  const child = spawn(process.execPath, [server], {
    cwd: home,
    windowsHide: true,
    detached: true,
    stdio: 'ignore'
  })
  let failed = false
  child.once('error', () => { failed = true })
  child.unref()
  const deadline = Date.now() + 8000
  while (!failed && Date.now() < deadline) {
    await delay(300)
    if (await api('status').catch(() => null)) {
      console.log('本机服务已启动。')
      return
    }
  }
  throw new Error('未能启动本机 Relay 服务。')
}

async function main(action, arg) {
  if (action === 'wait') return waitForPhone()
  if (action === 'autostart') { await handleAutostart(arg); return }
  if (action === 'start') { await startService(); return }
  if (action === 'stop') { await api('shutdown', { id: 'shutdown' }); return }
  if (action === 'revoke') { await api('revoke-all', { id: 'all' }); console.log('已撤销全部配对。'); return }
  const info = await api('status')
  if (!['handoff', 'status'].includes(action)) throw new Error('Unknown action')
  const handoff = action === 'handoff'
  const id = process.env.CODEX_THREAD_ID
  if (handoff && !uuid.test(id)) throw new Error('Invalid thread')
  const suffix = handoff ? '#/' + id : ''
  console.log('本机服务运行中，有效配对 ' + info.sessions.length + ' 个。')
  console.log(info.tail ? 'Tailscale  ' + info.tail.url + suffix : info.note)
  if (action === 'status') {
    try {
      const auto = inspectAutostart({ appDir: import.meta.dirname, homeDir: home })
      console.log('登录自启动  ' + autostartLabel(auto))
    } catch { /* Do not fail status if Startup folder cannot be queried. */ }
  }
  if (handoff && info.tail) {
    const child = spawn(process.env.SystemRoot + '\\explorer.exe', [origin + '/' + suffix], { windowsHide: true, stdio: 'ignore', detached: true })
    child.unref()
  }
}

const action = process.argv[2] || 'status'
main(action, process.argv[3]).catch(err => {
  if (action === 'wait' || action === 'autostart' || action === 'start') console.error(err?.message || '操作失败。')
  else console.error('未能执行，请在运行目录执行 .\\start.ps1 -Open，并在相应会话中重试。')
  process.exitCode = 1
})
