import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import { home, configPath, jsonRead, jsonWrite, managerPort } from './lib/state.mjs'
import { admin, checkSocketPath } from './lib/admin.mjs'
import { progressFile } from './lib/updates.mjs'
import { ensure, label, macService, run } from './lib/mac-service.mjs'
import { tailscaleSetup } from './lib/mac-devices.mjs'
import { findTools, verifyCLI, copyRuntime } from './scripts/setup.mjs'

const here = import.meta.dirname
const port = 17591
async function checkPort(number) {
  const test = createServer()
  test.listen(number, '127.0.0.1')
  await once(test, 'listening')
  test.close()
  await once(test, 'close')
}
async function checkPorts() {
  for (const number of [port, managerPort]) {
    for (let i = 0; ; i++) {
      try { await checkPort(number); break }
      catch (error) {
        if (error.code !== 'EADDRINUSE' || i >= 20) throw error
        await delay(150)
      }
    }
  }
}

function pluginSetup(codex, app) {
  const plugin = (...args) => run(codex, ['plugin', ...args])
  const previous = JSON.parse(plugin('marketplace', 'list', '--json')).marketplaces.find(m => m.name === 'relay-local')
  const register = () => plugin('add', 'relay@relay-local')
  function remove() {
    plugin('remove', 'relay@relay-local')
    plugin('marketplace', 'remove', 'relay-local')
  }
  let added = false
  function install() {
    if (!previous) {
      plugin('marketplace', 'add', app)
      added = true
    }
    register()
    const { installed } = JSON.parse(plugin('list', '--marketplace', 'relay-local', '--json'))
    const version = jsonRead(join(app, 'package.json')).version
    ensure(installed.some(p => p.pluginId === 'relay@relay-local' && p.enabled && p.version === version),
      '插件注册未生效。')
  }
  function restore() {
    if (previous) register()
    else if (added) {
      const { installed } = JSON.parse(plugin('list', '--marketplace', 'relay-local', '--json'))
      if (installed.some(p => p.pluginId === 'relay@relay-local')) plugin('remove', 'relay@relay-local')
      plugin('marketplace', 'remove', 'relay-local')
    }
  }
  return { previous, install, remove, restore }
}

async function remove(service, plugins, config, preference, network) {
  const running = await service.beforeRestart()
  network.change(config, false)
  if (running) await admin('/revoke').catch(() => {})
  await service.stop()
  if (preference.file) rmSync(preference.file, { force: true })
  rmSync(join(home, 'state.json'), { force: true })
  if (plugins.previous?.root === service.app) plugins.remove()
  rmSync(service.app, { recursive: true, force: true })
  rmSync(configPath, { force: true })
  rmSync(progressFile, { force: true })
  console.log('Relay 已停用，凭证已移除。未修改 Codex 历史、已提交的队列或手动更新备份。')
}

// Keep the old application and both settings files together until the new
// service, manager, plugin and route have been verified. Never copy state.json.
export async function activateInstallation({ service, plugins, network, previous, config, next,
  xml, preference, noAutostart, ports = checkPorts }) {
  const { app, plist, parked } = service
  const root = dirname(app)
  const settings = join(root, 'config.json')
  const target = preference.file || (previous || noAutostart ? parked : plist)
  const pending = join(dirname(next), 'new.plist')
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(pending, xml, { mode: 0o600, flag: 'wx' })
  ensure(isDeepStrictEqual(previous, jsonRead(settings, null)) && isDeepStrictEqual(preference, service.preference()),
    '安装期间配置或登录项已更改，请重新检查。')
  const running = await service.beforeRestart()
  ensure(!running || !preference.disabled, '系统已停用该登录项，请先停止运行中的服务再更新。')
  const shouldStart = !previous || running
  const backup = previous && mkdtempSync(join(root, 'previous-'))
  const savedPlist = backup && join(backup, label + '.plist')
  if (backup) {
    copyFileSync(settings, join(backup, 'config.json'))
    if (preference.file) copyFileSync(target, savedPlist)
  }
  if (running) await service.stop()
  const rollbackFiles = []
  let registered, launched, undoRoute
  try {
    await ports()
    if (backup) {
      renameSync(app, join(backup, 'app'))
      rollbackFiles.push(() => renameSync(join(backup, 'app'), app))
    }
    renameSync(next, app)
    rollbackFiles.push(() => renameSync(app, next))
    jsonWrite(settings, config)
    rollbackFiles.push(() => backup ? copyFileSync(join(backup, 'config.json'), settings) : rmSync(settings, { force: true }))
    renameSync(pending, target)
    rollbackFiles.push(() => preference.file ? copyFileSync(savedPlist, target) : rmSync(target, { force: true }))
    registered = true
    plugins.install()
    // A stopped installation must stay inaccessible throughout a manual update.
    if (shouldStart) {
      if (!config.paused) undoRoute = network.change(config, true, !!previous)
      launched = true
      await service.start(config, { checkNetwork: !config.paused })
    }
    return { backup, running: shouldStart, autostart: target === plist && !preference.disabled }
  } catch (error) {
    try {
      if (launched) await service.stop()
      let incomplete = false
      try { undoRoute?.() } catch { incomplete = true }
      // A newly added marketplace needs the new manifest for removal.
      // Existing marketplaces must be registered against the restored app.
      try { if (registered && !plugins.previous) plugins.restore() } catch { incomplete = true }
      for (const restore of rollbackFiles.reverse()) restore()
      try { if (registered && plugins.previous) plugins.restore() } catch { incomplete = true }
      if (running) await service.start(previous)
      ensure(!incomplete, '请检查插件和转发。')
      if (backup) rmSync(backup, { recursive: true, force: true })
    } catch {
      throw new Error('安装失败，自动恢复未完成，请检查服务和插件后用原版本修复。' +
        (backup ? '请保留备份目录 ' + backup : ''), { cause: error })
    }
    if (previous) throw new Error('安装失败，已恢复原版本和配置。' + error.message, { cause: error })
    throw error
  }
}

async function install({ service, plugins, network, tools, preference, existing, checkOnly, noAutostart }) {
  checkSocketPath()
  run('/usr/bin/swiftc', ['--version'])
  verifyCLI(tools.codex)
  console.log('Node.js ' + process.version + '、Swift 和 Codex 协议检查通过。')
  const { config: registration, phones } = network.discover(existing)
  const { node, codex, tailscale, path } = tools
  const config = { ...registration, port, managerPort, codex, tailscale }
  if (!config.paused) network.check(config, !!existing)
  ensure(!plugins.previous || plugins.previous.root === service.app, '已有另一个 relay-local 插件源，未覆盖。')
  if (!service.job()) await checkPorts()
  else if (!existing?.managerPort) await checkPort(managerPort)
  if (checkOnly) {
    console.log('Tailscale、HTTPS、端口和插件源检查通过。发现同账号 iOS 设备 ' + phones.length + ' 台。')
    console.log('环境检查完成，未更改服务、配对或转发配置。')
    return
  }
  mkdirSync(home, { recursive: true, mode: 0o700 })
  chmodSync(home, 0o700)
  const staged = mkdtempSync(join(home, 'install-'))
  try {
    const next = join(staged, 'app')
    copyRuntime(here, next, node)
    for (const script of ['server.mjs', 'control.mjs', 'plugins/relay/sidebar.mjs', 'lib/mac-service.mjs', 'lib/mac-devices.mjs'])
      run(node, ['--check', join(next, script)])
    console.log('正在构建本机配对窗口…')
    run('/usr/bin/swiftc', [join(here, 'Pair.swift'), '-o', join(next, 'Pair')], { timeout: 120000 })
    run(join(next, 'Pair'), [join(next, 'manager', 'address.png')], { input: 'https://' + config.host + '/\n\n' })
    const plistData = {
      Label: label, ProgramArguments: [node, join(service.app, 'server.mjs')], WorkingDirectory: service.app,
      RunAtLoad: true, KeepAlive: true, ThrottleInterval: 10,
      EnvironmentVariables: { PATH: path, HOME: homedir() }, StandardErrorPath: join(home, 'errors.log')
    }
    const xml = run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '-'], { input: JSON.stringify(plistData) })
    network.discover(config)
    const result = await activateInstallation({ service, plugins, network, previous: existing, config, next, xml, preference, noAutostart })
    if (result.backup) console.log('已备份原程序、配置和登录项  ' + result.backup)
    console.log('登录自启动' + (result.autostart ? '已启用。' : '已关闭。') + '已登记 iOS 设备 ' + (config.devices.length - 1) + ' 台。')
    if (preference.disabled) console.log('系统已停用该登录项，未启动服务。需要开启时请运行 node control.mjs autostart on。')
    else if (!result.running) console.log('服务保持停止状态，双击「启动.command」可启动。')
    if (config.paused) console.log('手机入口保持暂停。')
    if (phones.length > config.devices.length - 1 || config.devices.length === 1)
      console.log('需要添加或更换 iPhone 时，双击「登记手机.command」。')
    console.log('本机插件 relay@relay-local 已安装。请点击 Codex 侧栏的「配对管理」。如暂未显示，可在任务结束后重新打开桌面端。')
  } finally { rmSync(staged, { recursive: true, force: true }) }
}

async function main(action) {
  process.umask(0o077)
  ensure(process.platform === 'darwin' && Number(process.versions.node.split('.')[0]) >= 22, '需要 macOS 和 Node.js 22 或更高版本。')
  ensure(process.getuid() !== 0, '请在登录的普通用户下运行，不要使用 sudo。')
  ensure([undefined, '--check', '--no-autostart', 'remove'].includes(action) && process.argv.length <= 3,
    '用法为 node install.mjs [--check|--no-autostart|remove]')
  const service = macService()
  const existing = jsonRead(configPath, null)
  const preference = service.preference()
  const installed = jsonRead(join(service.app, 'package.json'), null)
  if (existing) {
    ensure(existing.port === port && installed?.name === 'codex-relay', '无法确认原安装目录，已保留原文件。')
  } else {
    ensure(!preference.file && !service.job() && !existsSync(service.app) && !existsSync(join(home, 'state.json')),
      '登录项、授权文件或安装目录已被占用，已停止安装。')
  }
  if (action !== '--check') service.checkUpdate()
  const tools = findTools()
  const plugins = pluginSetup(tools.codex, service.app)
  const network = tailscaleSetup(tools.tailscale)
  if (action === 'remove') {
    ensure(existing, '尚未安装 Relay。')
    return remove(service, plugins, existing, preference, network)
  }
  return install({ service, plugins, network, tools, preference, existing,
    checkOnly: action === '--check', noAutostart: action === '--no-autostart' })
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  main(process.argv[2]).catch(error => {
    console.error(error.code === 'EADDRINUSE' ? '本机端口 ' + error.port + ' 已被占用。' : error.message)
    process.exitCode = 1
  })
}
