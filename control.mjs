import { waitForPhone } from './lib/manager-core.mjs'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { admin } from './lib/admin.mjs'
import { home, configPath, jsonRead, uuid } from './lib/state.mjs'

async function main(action) {
  if (action === 'wait') return waitForPhone()
  const s = await admin('/status')
  switch (action) {
    case 'status': {
      const config = jsonRead(configPath)
      const service = JSON.parse(execFileSync(config.tailscale, ['serve','status','--json'], {timeout: 8000}))
      const active = service.Web?.[config.host]?.Handlers?.['/']?.Proxy === 'http://127.0.0.1:' + config.port
      console.log('Relay 本机服务运行中。已登记 iOS 设备 ' + s.phones + ' 台，有效配对 ' + s.sessions + ' 个。')
      if (!active) throw new Error('未检测到 Relay 的 Tailscale 转发，请重新运行安装脚本。')
      console.log('手机入口  ' + s.url)
      return
    }
    case 'handoff':
    case 'pair-window': {
      const id = process.env.CODEX_THREAD_ID
      const handoff = action === 'handoff'
      if (handoff && !uuid.test(id)) throw new Error('请在要接力的 Codex 会话中使用此命令。')
      const address = s.url + (handoff ? '#/' + id : '')
      const code = handoff ? '' : (await admin('/pin')).code
      const child = spawn(join(home, 'app', 'Pair'), [], { detached: true, stdio: ['pipe','ignore','ignore'] })
      await once(child, 'spawn')
      child.stdin.end(address + '\n' + code + '\n')
      child.unref()
      console.log(handoff ? '请在已配对的浏览器中打开  ' + address : '请查看 Mac 上的配对窗口。配对码 5 分钟内有效。')
      return
    }
    case 'revoke':
      await admin('/revoke')
      console.log('所有登录凭证和未使用的配对码均已撤销。已提交到 Codex 的任务不受影响。')
      return
    default:
      throw new Error('支持 status、pair-window、handoff、wait、revoke')
  }
}
main(process.argv[2]).catch(e => {
  console.error(['ENOENT','ECONNREFUSED'].includes(e.code) ? 'Relay 未运行，请双击「安装.command」。' : e.message)
  process.exitCode = 1
})
