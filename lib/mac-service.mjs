import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { admin } from './admin.mjs'
import { home, jsonRead, managerPort } from './state.mjs'
import { createUpdater } from './updates.mjs'

export const label = 'local.codex.relay'
export const managerOrigin = 'http://127.0.0.1:' + managerPort
export const run = (file, args, options = {}) => execFileSync(file, args, {
  encoding: 'utf8', stdio: 'pipe', timeout: 30000, ...options
})
export function ensure(ok, message) { if (!ok) throw new Error(message) }

export async function managerStatus(status, fetcher = fetch) {
  const result = await fetcher(managerOrigin + '/status', {
    headers: { Origin: managerOrigin, 'X-Relay-Manager': '1', 'X-Relay-CLI': '1' },
    signal: AbortSignal.timeout(11000), redirect: 'error'
  })
  ensure(result.ok, '管理页无法响应。')
  const data = await result.json()
  // Older versions did not return the manager PID.
  ensure(Array.isArray(data.requests) && Array.isArray(data.sessions) &&
    (data.pid === status.pid || (data.pid === undefined && status.requests === undefined)) &&
    (!status.url || data.address === status.url), '管理端口没有连接到当前 Relay 服务。')
  return data
}

export function checkIdle(status) {
  ensure(!status?.tasks, '手机启动的任务仍在运行，请等任务完成后再操作。')
  ensure(!status?.requests, '请先处理待确认的配对请求。')
}

// A disabled login item is parked outside LaunchAgents. Manual starts still
// use the same user job, so KeepAlive and the updater work in either mode.
export function macService({ root = home, user = homedir(), uid = process.getuid?.(),
  exec = run, request = admin, manager = managerStatus, sleep = delay } = {}) {
  const domain = 'gui/' + uid
  const service = domain + '/' + label
  const app = join(root, 'app')
  const server = join(app, 'server.mjs')
  const plist = join(user, 'Library/LaunchAgents', label + '.plist')
  const parked = join(root, label + '.plist')
  const launch = (...args) => exec('/bin/launchctl', args, { timeout: 10000 })
  const pkg = () => jsonRead(join(app, 'package.json'), null)
  function checkUpdate() {
    const version = pkg()?.version
    if (version) ensure(!createUpdater({ version, file: join(root, 'update-result.json') }).status().busy,
      'Relay 正在升级，请等待升级完成。')
  }
  function job() {
    let info
    try { info = launch('print', service) }
    catch (err) {
      if (err.status === 113) return null
      throw new Error('无法检查当前用户的 Relay 服务，请在登录 Mac 的普通账号中操作。')
    }
    const lines = info.split('\n').map(s => s.trim())
    ensure(lines.includes(server) && [plist, parked].some(file => lines.includes('path = ' + file)),
      '同名服务并非当前 Relay，已停止操作。')
    return { pid: Number(info.match(/^\s*pid = (\d+)/m)?.[1]) }
  }
  function preference() {
    const files = [plist, parked].filter(file => lstatSync(file, { throwIfNoEntry: false }))
    ensure(files.length <= 1, '发现两份 Relay 登录项，请检查后再操作。')
    const file = files[0]
    if (!file) return { enabled: false }
    const conflict = '登录项文件不属于当前 Relay，已保留原文件。'
    ensure(lstatSync(file).isFile(), conflict)
    const spec = JSON.parse(exec('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file]))
    ensure(spec.Label === label && spec.WorkingDirectory === app && !spec.Program &&
      spec.ProgramArguments?.length === 2 && spec.ProgramArguments[1] === server, conflict)
    const disabled = /"local\.codex\.relay"\s*=>\s*(?:disabled|true)/.test(launch('print-disabled', domain))
    return { file, enabled: file === plist && !disabled, disabled,
      matches: spec.RunAtLoad === true && spec.KeepAlive === true && existsSync(spec.ProgramArguments[0]) && existsSync(server) }
  }
  function setAutostart(enabled) {
    job()
    const current = preference()
    ensure(current.file, '未找到登录项，请双击「安装.command」修复。')
    if (enabled) ensure(current.matches, '登录项需更新，请双击「安装.command」修复。')
    const target = enabled ? plist : parked
    if (current.file !== target) {
      mkdirSync(dirname(target), { recursive: true })
      renameSync(current.file, target)
    }
    if (enabled && current.disabled) launch('enable', service)
  }
  async function stop() {
    if (!job()) return
    launch('bootout', service)
    for (let i = 0; i < 60; i++) {
      if (!job() && !await request('/status').catch(() => null)) return
      await sleep(100)
    }
    throw new Error('Relay 服务尚未退出，请稍后重试。')
  }
  async function start(config, { checkNetwork = false } = {}) {
    const { file, matches, disabled } = preference()
    ensure(file && matches, '登录项不可用，请双击「安装.command」修复。')
    ensure(!disabled, '登录项已被系统停用，请先运行 node control.mjs autostart on。')
    const current = job()
    if (!current) launch('bootstrap', domain, file)
    else if (!current.pid) launch('kickstart', service)
    const version = pkg()?.version
    const deadline = Date.now() + 12000
    for (let i = 0; i < 80 && Date.now() < deadline; i++) {
      const status = await request('/status').catch(() => null)
      if (status && status.pid === job()?.pid && (status.version || '1.4.0') === version &&
          status.url === 'https://' + config.host + '/' && status.phones === config.devices.length - 1) {
        // The admin socket may start listening slightly ahead of the manager.
        const info = await manager(status).catch(() => null)
        if (info && (!checkNetwork || info.online)) return status
      }
      await sleep(150)
    }
    throw new Error('本机服务、私网入口或配对管理启动失败，请检查 Relay 的 errors.log。')
  }
  async function beforeRestart() {
    checkUpdate()
    const current = job()
    const status = await request('/status').catch(() => null)
    ensure(!current?.pid || status, 'Relay 进程仍在运行，无法确认手机任务和配对状态，请稍后重试。')
    ensure(!status || (current?.pid && current.pid === status.pid), '另有服务占用 Relay 管理接口，请先检查。')
    if (status && status.requests === undefined) {
      const legacy = await manager(status).catch(() => null)
      ensure(Array.isArray(legacy?.requests), '无法确认旧版 Relay 的配对请求，请检查本机管理页。')
      checkIdle({ requests: legacy.requests.length, tasks:status.tasks })
    } else if (status) {
      ensure([status.requests, status.tasks].every(Number.isSafeInteger), '无法确认手机任务和配对状态，请稍后重试。')
      checkIdle(status)
    }
    ensure(Object.is(current?.pid, job()?.pid), '服务状态已变化，请稍后重试。')
    checkUpdate()
    return !!current
  }
  return { app, plist, parked, job, preference, setAutostart, checkUpdate, beforeRestart, start, stop }
}
