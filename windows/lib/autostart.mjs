import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { home } from './state.mjs'

export const shortcutName = 'Codex Relay.lnk'
const description = 'CodexRelay'

const defaultPowerShell = (env = process.env) =>
  join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

function defaultRun(command, { env = process.env, extraEnv = {} } = {}) {
  return execFileSync(defaultPowerShell(env), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 15000,
    windowsHide: true,
    env: { ...env, ...extraEnv }
  }).trim()
}

export function buildShortcutSpec(appDir, { systemRoot = process.env.SystemRoot || 'C:\\Windows', homeDir = home } = {}) {
  const startScript = join(appDir, 'start.ps1')
  return {
    targetPath: join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    arguments: `-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${startScript}"`,
    workingDirectory: homeDir,
    windowStyle: 7,
    description
  }
}

export function defaultStartupDir({ env = process.env, run = defaultRun } = {}) {
  const resolved = run(
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);[Environment]::GetFolderPath("Startup")',
    { env }
  )
  if (resolved) return resolved
  if (env.APPDATA) return join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
  throw new Error('无法定位当前用户的 Windows 启动文件夹。')
}

export const shortcutPath = startupDir => join(startupDir, shortcutName)

const normPath = value => (value ? resolve(String(value)).toLowerCase() : '')
const normArgs = value => String(value || '').trim().toLowerCase()

function matchesSpec(current, spec) {
  return (
    !!current &&
    normPath(current.targetPath) === normPath(spec.targetPath) &&
    normPath(current.workingDirectory) === normPath(spec.workingDirectory) &&
    normArgs(current.arguments) === normArgs(spec.arguments) &&
    Number(current.windowStyle) === spec.windowStyle
  )
}

export function inspectAutostart({
  appDir = join(home, 'app'),
  homeDir = home,
  startupDir,
  env = process.env,
  run = defaultRun
} = {}) {
  const dir = startupDir || defaultStartupDir({ env, run })
  const path = shortcutPath(dir)
  const spec = buildShortcutSpec(appDir, { systemRoot: env.SystemRoot || 'C:\\Windows', homeDir })
  if (!existsSync(path)) return { enabled: false, matches: false, path, spec, current: null }
  const script = [
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
    '$sh=New-Object -ComObject WScript.Shell',
    '$lnk=$sh.CreateShortcut($env:RELAY_SHORTCUT)',
    '@{targetPath=$lnk.TargetPath;arguments=$lnk.Arguments;workingDirectory=$lnk.WorkingDirectory;windowStyle=$lnk.WindowStyle;description=$lnk.Description}|ConvertTo-Json -Compress'
  ].join(';')
  const raw = run(script, { env, extraEnv: { RELAY_SHORTCUT: path } })
  const current = raw ? JSON.parse(raw) : null
  return { enabled: true, matches: matchesSpec(current, spec), path, spec, current }
}

export function enableAutostart({
  appDir = join(home, 'app'),
  homeDir = home,
  startupDir,
  env = process.env,
  run = defaultRun
} = {}) {
  const startScript = join(appDir, 'start.ps1')
  if (!existsSync(startScript)) throw new Error('未找到 start.ps1，无法设置登录自启动。')
  const dir = startupDir || defaultStartupDir({ env, run })
  mkdirSync(dir, { recursive: true })
  const path = shortcutPath(dir)
  const spec = buildShortcutSpec(appDir, { systemRoot: env.SystemRoot || 'C:\\Windows', homeDir })
  const script = [
    '$sh=New-Object -ComObject WScript.Shell',
    '$lnk=$sh.CreateShortcut($env:RELAY_SHORTCUT)',
    '$lnk.TargetPath=$env:RELAY_TARGET',
    '$lnk.Arguments=$env:RELAY_ARGS',
    '$lnk.WorkingDirectory=$env:RELAY_WORKDIR',
    '$lnk.WindowStyle=7',
    '$lnk.Description=$env:RELAY_DESC',
    '$lnk.Save()'
  ].join(';')
  run(script, {
    env,
    extraEnv: {
      RELAY_SHORTCUT: path,
      RELAY_TARGET: spec.targetPath,
      RELAY_ARGS: spec.arguments,
      RELAY_WORKDIR: spec.workingDirectory,
      RELAY_DESC: spec.description
    }
  })
  return { enabled: true, matches: true, path, spec }
}

export function disableAutostart({ startupDir, env = process.env, run = defaultRun } = {}) {
  const dir = startupDir || defaultStartupDir({ env, run })
  const path = shortcutPath(dir)
  const removed = existsSync(path)
  if (removed) rmSync(path, { force: true })
  return { enabled: false, removed, path }
}
