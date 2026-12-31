import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { home, configPath, jsonRead, jsonWrite, managerPort } from './lib/state.mjs'
import { admin, checkSocketPath } from './lib/admin.mjs'
import { createUpdater, progressFile } from './lib/updates.mjs'
import { findTools, verifyCLI, copyRuntime, ownedRoute, routeFree } from './scripts/setup.mjs'

process.umask(0o077)
const here = import.meta.dirname
const label = 'local.codex.relay'
const domain = 'gui/' + process.getuid()
const service = domain + '/' + label
const plist = join(homedir(), 'Library/LaunchAgents', label + '.plist')
const app = join(home, 'app')
const port = 17591
const tlsPort = 7449
const proxy = 'http://127.0.0.1:' + port
let node, codex, tailscale, path
const run = (file, args, opts = {}) => execFileSync(file, args, { encoding:'utf8', timeout: 30000, ...opts })
const ts = (...args) => run(tailscale, args)
const serve = () => JSON.parse(ts('serve','status','--json') || '{}')
const launch = (...args) => run('/bin/launchctl', args, { stdio:'pipe' })
const plugin = (...args) => run(codex, ['plugin', ...args])
const market = () => JSON.parse(plugin('marketplace','list','--json')).marketplaces.find(m => m.name === 'relay-local')
function assert(ok, message) { if (!ok) throw new Error(message) }

function owned(status, host) {
  return ownedRoute(status, host, tlsPort, proxy)
}
function loaded() {
  try { launch('print',service); return true } catch { return false }
}
async function stop() {
  if (!loaded()) return
  launch('bootout', service)
  for (let i = 0; i < 50 && loaded(); i++) await delay(100)
  assert(!loaded(), '旧的 Relay 服务还在退出，请稍后重试。')
}
async function checkPort(number) {
  const test = createServer()
  test.listen(number, '127.0.0.1')
  await once(test, 'listening')
  test.close()
  await once(test, 'close')
}
async function remove() {
  const config = jsonRead(configPath)
  const status = serve()
  if (owned(status, config.host)) ts('serve','--https=' + tlsPort, 'off')
  else if (status.TCP?.[tlsPort]) console.warn('7449 端口的配置已变化，原样保留。')
  if (loaded()) await admin('/revoke').catch(() => {})
  await stop()
  rmSync(plist, { force: true })
  rmSync(join(home,'state.json'), { force: true })
  if (market()?.root === app) {
    plugin('remove','relay@relay-local')
    plugin('marketplace','remove','relay-local')
  }
  rmSync(app, { recursive: true, force: true })
  rmSync(configPath, { force: true })
  rmSync(progressFile, { force: true })
  console.log('Relay 已停用，凭证已移除。未修改 Codex 历史和已提交的队列。')
}
async function install(checkOnly) {
  checkSocketPath()
  run('/usr/bin/swiftc',['--version'],{stdio:'pipe'})
  verifyCLI(codex)
  console.log('Node.js ' + process.version + '、Swift 和 Codex 协议检查通过。')
  const net = JSON.parse(ts('status', '--json'))
  const me = net.Self
  const login = net.User?.[me?.UserID]?.LoginName
  assert(net.BackendState === 'Running' && login && !me.Tags?.length, '请先在 Mac 登录并连接个人 Tailscale。')
  const dns = me.DNSName.replace(/\.$/,'')
  assert(net.CertDomains?.includes(dns), '此 Tailscale 网络尚未启用设备 HTTPS 证书。')
  const host = dns + ':' + tlsPort
  const devices = [me, ...Object.values(net.Peer || {}).filter(p => p.UserID === me.UserID && p.OS === 'iOS' && !p.Tags?.length)]
    .map(p => ({ id:p.ID, ips:p.TailscaleIPs, name:p.HostName }))
  assert(devices.every(d => d.id && d.ips?.length), '无法识别 Tailscale 设备。')
  const status = serve()
  const existing = jsonRead(configPath, null)
  assert(routeFree(status,tlsPort) || (existing?.host === host && owned(status, host)),
    '7449 已由其他服务使用，保持不变。')
  assert(!(existsSync(plist) || loaded() || existsSync(app)) || existing?.port === port, '登录项或安装目录已被占用，已停止安装。')
  const previous = market()
  assert(!previous || previous.root === app, '已有另一个 relay-local 插件源，未覆盖。')
  if (!loaded()) await checkPort(port)
  if (!existing?.managerPort || !loaded()) await checkPort(managerPort)
  if (checkOnly) {
    console.log('Tailscale、HTTPS、端口和插件源检查通过。发现同账号 iOS 设备 ' + (devices.length-1) + ' 台。')
    console.log('环境检查完成，未更改服务、配对或转发配置。')
    return
  }
  mkdirSync(home, { recursive:true, mode:0o700 })
  chmodSync(home, 0o700)
  const staged = mkdtempSync(join(home, 'install-'))
  try {
    const next = join(staged,'app')
    mkdirSync(next, { mode:0o700 })
    copyRuntime(here,next,node)
    console.log('正在构建本机配对窗口…')
    run('/usr/bin/swiftc', [join(here,'Pair.swift'), '-o', join(next,'Pair')], { timeout: 120000 })
    run(join(next,'Pair'), [join(next,'manager','address.png')], { input: 'https://' + host + '/\n\n' })
    await stop()
    await checkPort(port)
    await checkPort(managerPort)
    if (existsSync(app)) renameSync(app,join(staged,'previous'))
    try { renameSync(next,app) }
    catch (err) {
      if (existsSync(join(staged,'previous'))) renameSync(join(staged,'previous'),app)
      throw err
    }
  } finally {
    if (existsSync(app) || !existsSync(join(staged,'previous'))) rmSync(staged,{recursive:true,force:true})
  }
  if (existing && (existing.login !== login || existing.host !== host))
    rmSync(join(home,'state.json'), { force: true })
  jsonWrite(configPath, { host, name:me.HostName, login, port, managerPort, devices, codex, tailscale })
  const plistData = {
    Label:label, ProgramArguments:[node, join(app,'server.mjs')], WorkingDirectory:app,
    RunAtLoad:true, KeepAlive:true, ThrottleInterval:10,
    EnvironmentVariables:{ PATH:path, HOME:homedir() },
    StandardErrorPath:join(home,'errors.log')
  }
  mkdirSync(join(homedir(),'Library/LaunchAgents'), {recursive:true})
  const xml = run('/usr/bin/plutil', ['-convert','xml1','-o','-','-'], { input: JSON.stringify(plistData) })
  writeFileSync(plist, xml, {mode:0o600})
  launch('bootstrap',domain,plist)
  let running
  for (let i=0; i<60 && !running; i++) {
    await delay(150)
    running = await admin('/status').catch(() => null)
  }
  assert(running?.url === 'https://' + host + '/', '登录项启动失败，请检查 Relay 的 errors.log。')
  const fresh = serve()
  if (!owned(fresh, host)) {
    assert(routeFree(fresh,tlsPort), '7449 端口已被占用，未修改。')
    ts('serve','--bg','--https=' + tlsPort,proxy)
  }
  assert(owned(serve(), host), '未能确认 Tailscale 私网转发。')
  console.log('已启用登录自启动。手机入口  ' + running.url)
  if (devices.length === 1) console.log('尚未找到 iPhone，请将它接入相同的 Tailscale 账号后再次安装。')
  if (!previous) plugin('marketplace','add',app)
  plugin('add','relay@relay-local')
  console.log('本机插件 relay@relay-local 已安装。请点击 Codex 侧栏的「配对管理」。如暂未显示，可在任务结束后重新打开桌面端。')
}
try {
  assert(process.platform === 'darwin' && Number(process.versions.node.split('.')[0]) >= 22, '需要 macOS 和 Node.js 22 或更高版本。')
  assert(process.getuid() !== 0, '请在登录的普通用户下运行，不要使用 sudo。')
  assert([undefined,'--check','remove'].includes(process.argv[2]) && process.argv.length <= 3, '用法为 node install.mjs [--check|remove]')
  ;({ node, codex, tailscale, path } = findTools())
  if (process.argv[2] !== '--check' && existsSync(join(app,'package.json'))) {
    const version=jsonRead(join(app,'package.json')).version
    assert(!createUpdater({version}).status().busy, 'Relay 正在升级，请等待升级完成。')
  }
  if (process.argv[2] === 'remove') await remove()
  else await install(process.argv[2] === '--check')
} catch (e) {
  console.error(e.code === 'EADDRINUSE' ? '本机端口 ' + e.port + ' 已被占用。' : e.message)
  process.exitCode = 1
}
