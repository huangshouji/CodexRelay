import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { admin } from './lib/admin.mjs'
import { applyDevices, chooseDevices, tailscaleSetup } from './lib/mac-devices.mjs'
import { ensure, macService, managerOrigin, managerStatus } from './lib/mac-service.mjs'
import { waitForPhone } from './lib/manager-core.mjs'
import { networkInfo } from './lib/network.mjs'
import { home, configPath, jsonRead, uuid } from './lib/state.mjs'

const service = macService()
const usage = '用法：node control.mjs status | start | stop | autostart [on|off|status] | devices | pause | pair-window | handoff | wait | revoke'
function showPreference() {
  const info = service.preference()
  const label = !info.file ? '未配置' : info.disabled ? '系统已停用' : !info.matches ? '登录项需要修复'
    : info.enabled ? '已启用' : '已关闭'
  console.log('登录自启动  ' + label)
}
async function showStatus(config) {
  try { showPreference() } catch (e) { console.warn('登录自启动检查失败。' + e.message) }
  const status = await admin('/status').catch(() => null)
  ensure(status, 'Relay 未运行或未响应。请双击「启动.command」，或在本机查看 errors.log。')
  console.log('Relay ' + (status.version ? 'v' + status.version + ' ' : '') + '运行中。已登记 iOS 设备 ' +
    status.phones + ' 台，有效配对 ' + status.sessions + ' 个。')
  if (status.tasks || status.requests) console.log('手机任务 ' + status.tasks + ' 个，待确认配对 ' + status.requests + ' 个。')
  const [manager, net] = await Promise.all([managerStatus(status).catch(() => null), networkInfo(config)])
  if (manager) console.log('本机配对管理  ' + managerOrigin + '/')
  else console.warn('本机配对管理不可用，请检查 17592 端口、用户账号和 errors.log。')
  console.log('Tailscale  ' + net.note)
  if (net.available && manager?.available !== false) console.log('手机入口  ' + status.url)
  else if (net.available && manager?.note) console.log(manager.note)
  if (!manager || (!net.online && !config.paused)) process.exitCode = 1
}
async function editDevices(config, pause) {
  ensure(process.stdin.isTTY, '请在 Mac 终端交互操作，或双击「登记手机.command」「暂停手机入口.command」。')
  const network = tailscaleSetup(config.tailscale)
  const ui = createInterface({ input: process.stdin, output: process.stdout })
  let next
  try { next = await chooseDevices(config, network, pause, q => ui.question(q)) }
  finally { ui.close() }
  if (!next) return console.log('已取消，原有设置未更改。')
  const running = await applyDevices(config, next, service, network)
  console.log(pause ? '手机入口已暂停。双击「登记手机.command」可恢复。'
    : '已登记 iOS 设备 ' + (next.devices.length - 1) + ' 台。')
  if (!running) console.log('本机服务仍处于停止状态。双击「启动.command」可启动。')
  else if (!pause) await showStatus(next)
}
async function main(action = 'status', arg) {
  ensure(process.platform === 'darwin' && process.getuid() !== 0, '请在已登录的 Mac 普通用户下操作，不要使用 sudo。')
  ensure(process.argv.length <= 4 && (arg === undefined || action === 'autostart'), usage)
  if (action === 'wait') return waitForPhone()
  const config = jsonRead(configPath, null)
  ensure(config, '未找到 Relay 配置，请先双击「安装.command」。')
  switch (action) {
    case 'status': return showStatus(config)
    case 'autostart':
      if (arg === undefined || arg === 'status') return showPreference()
      ensure(['on', 'off'].includes(arg), usage)
      service.checkUpdate()
      service.setAutostart(arg === 'on')
      return showPreference()
    case 'start':
      service.checkUpdate()
      await service.start(config)
      console.log('本机服务已启动。配对管理  ' + managerOrigin + '/')
      return
    case 'stop':
      if (await service.beforeRestart()) await service.stop()
      console.log('本机服务已停止，登录自启动设置不变。')
      return
    case 'devices':
    case 'pause':
      service.checkUpdate()
      return editDevices(config, action === 'pause')
    case 'handoff':
    case 'pair-window': {
      const id = process.env.CODEX_THREAD_ID
      const handoff = action === 'handoff'
      if (handoff && !uuid.test(id)) throw new Error('请在要接力的 Codex 会话中使用此命令。')
      const status = await admin('/status')
      const net = await networkInfo(config)
      ensure(net.available, net.note)
      const address = status.url + (handoff ? '#/' + id : '')
      const code = handoff ? '' : (await admin('/pin')).code
      const child = spawn(join(home, 'app', 'Pair'), [], { detached: true, stdio: ['pipe','ignore','ignore'] })
      await once(child, 'spawn')
      child.stdin.end(address + '\n' + code + '\n')
      child.unref()
      console.log(handoff ? '请在已配对的浏览器中打开  ' + address : '请查看 Mac 上的配对窗口。配对码 5 分钟内有效。')
      return
    }
    case 'revoke':
      ensure((await admin('/revoke')).ok, '撤销配对失败，请检查 Relay 服务。')
      console.log('所有登录凭证和未使用的配对码均已撤销。已提交到 Codex 的任务不受影响。')
      return
    default:
      throw new Error(usage)
  }
}
main(...process.argv.slice(2)).catch(e => {
  console.error(['ENOENT','ECONNREFUSED'].includes(e.code) ? '未能连接 Relay 或找不到所需程序，请双击「状态.command」检查。' : e.message)
  process.exitCode = 1
})
