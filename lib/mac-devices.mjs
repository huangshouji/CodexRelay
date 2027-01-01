import { isDeepStrictEqual } from 'node:util'
import { validDevice } from './network.mjs'
import { ownedRoute, routeFree } from './setup-core.mjs'
import { configPath, jsonRead, jsonWrite } from './state.mjs'
import { ensure, run } from './mac-service.mjs'

const tlsPort = 7449
const conflict = '7449 已由其他服务使用或转发配置已改变，保持不变。'
const device = p => ({ id: p.ID, ips: p.TailscaleIPs, name: p.HostName })
const clean = value => String(value || '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '')

export function registration(net, previous) {
  const me = net.Self
  const login = net.User?.[me?.UserID]?.LoginName
  ensure(net.BackendState === 'Running' && validDevice(me) && me.Online !== false && me.UserID && login,
    '请先在 Mac 登录并连接无标签的个人 Tailscale 账号。')
  const dns = me.DNSName?.replace(/\.$/, '')
  ensure(dns && net.CertDomains?.includes(dns), '请先为这台 Mac 启用 Tailscale HTTPS 证书。')
  const host = dns + ':' + tlsPort
  if (previous) {
    ensure(previous.host === host && previous.login === login && previous.devices?.[0]?.id === me.ID &&
      (previous.userID === undefined || previous.userID === me.UserID),
      'Mac 的 Tailscale 设备、账号或域名已变化，请恢复原身份后重试。原配置和配对均已保留。')
  }
  const phones = Object.values(net.Peer || {}).filter(p =>
    validDevice(p) && p.ID !== me.ID && p.UserID === me.UserID && p.OS === 'iOS')
  // Never expand the allowed set on an update. An offline device may be absent
  // from this snapshot, but its registration must survive until it returns.
  const selected = previous ? previous.devices.slice(1).map(old => {
    const live = phones.find(p => p.ID === old.id)
    return live ? device(live) : old
  }) : phones.map(device)
  const config = { ...previous, login, host, name: me.HostName, userID: me.UserID,
    devices: [device(me), ...(previous?.paused ? [] : selected)] }
  return { config, phones }
}

export function tailscaleSetup(binary, exec = run) {
  const ts = (...args) => exec(binary, args, { maxBuffer: 8 * 1024 * 1024 })
  const discover = config => registration(JSON.parse(ts('status', '--json')), config)
  const proxy = config => 'http://127.0.0.1:' + config.port
  function route(config) {
    const status = JSON.parse(ts('serve', 'status', '--json') || '{}')
    if (ownedRoute(status, config.host, tlsPort, proxy(config))) return 'owned'
    return routeFree(status, tlsPort) ? 'free' : 'foreign'
  }
  function check(config, existing) {
    const state = route(config)
    ensure(state === 'free' || (existing && state === 'owned'), conflict)
  }
  function change(config, enable, existing = true) {
    if (enable) discover(config)
    const before = route(config)
    const after = enable ? 'owned' : 'free'
    if (!enable && before === 'foreign') {
      console.warn(conflict)
      return
    }
    if (before === after) {
      ensure(!enable || existing, conflict)
      return
    }
    ensure(before !== 'foreign', conflict)
    function apply(target) {
      if (target === 'owned') ts('serve', '--bg', '--https=' + tlsPort, proxy(config))
      else ts('serve', '--https=' + tlsPort, 'off')
      ensure(route(config) === target, '未能确认 Relay 的 Tailscale 专用转发。')
    }
    function undo() {
      if (before === 'owned') discover(config)
      const current = route(config)
      if (current === before) return
      ensure(current === after, conflict)
      apply(before)
    }
    // A command can time out after tailscaled has already applied the change.
    try { apply(after) }
    catch (error) {
      try { undo() }
      catch { throw new Error('转发状态未能恢复，请检查 Tailscale 的 7449 端口。', { cause:error }) }
      throw error
    }
    return undo
  }
  return { discover, check, change }
}

export async function chooseDevices(config, network, pause, ask, log = console.log) {
  if (pause) {
    log('暂停后，所有手机将断开连接。浏览器授权仍会保留，如有设备遗失请另外撤销配对。')
    if ((await ask('输入 OFF 暂停手机入口，直接回车取消。 ')).trim() !== 'OFF') return
    return { ...config, paused: true, devices: config.devices.slice(0, 1) }
  }
  const { phones } = network.discover(config)
  ensure(phones.length, '没有可登记的 iOS 设备，请在手机上连接同一个无标签的 Tailscale 账号。')
  log('请选择自己控制的 iOS 设备。请同时选中需要保留的旧设备，未选中的设备将失去访问权限。')
  phones.forEach((phone, i) => {
    const known = config.devices.slice(1).some(d => d.id === phone.ID)
    log((i + 1) + '  ' + clean(phone.HostName) + '  ' + clean(phone.TailscaleIPs[0]) +
      (phone.Online ? '  在线' : '  离线') + (known ? '  已登记' : ''))
  })
  const answer = (await ask('输入序号，可用空格或逗号多选，直接回车取消。 ')).trim()
  if (!answer) return
  const selected = [...new Set(answer.split(/[\s,，]+/))].map(index => {
    ensure(/^[1-9]\d*$/.test(index) && phones[index - 1], '设备序号无效，原有设置未更改。')
    return phones[index - 1]
  })
  log('登记后将仅允许以下手机连接。已有配对保留，新浏览器仍需授权。')
  for (const p of selected) log('  ' + clean(p.HostName) + '  ' + clean(p.TailscaleIPs[0]))
  log('开启私网 HTTPS 时，Mac 域名可能写入公开证书透明度日志。')
  if ((await ask('输入 ON 确认登记并启用入口，直接回车取消。 ')).trim() !== 'ON') return
  const fresh = network.discover(config)
  const devices = selected.map(p => {
    const match = fresh.phones.find(q => q.ID === p.ID)
    ensure(match, '设备或网络已发生变化，请重新确认登记。')
    return device(match)
  })
  return { ...fresh.config, paused: false, devices: [fresh.config.devices[0], ...devices] }
}

export async function applyDevices(previous, config, service, network, file = configPath) {
  ensure(isDeepStrictEqual(previous, jsonRead(file)), '配置已变化，请重新登记。')
  if (!config.paused) network.check(config, true)
  const running = await service.beforeRestart()
  if (running) {
    const login = service.preference()
    ensure(login.matches && !login.disabled, '登录项无法正常重启，请先检查登录自启动设置。')
    await service.stop()
  }
  let saved, undo
  try {
    jsonWrite(file, config)
    saved = true
    undo = network.change(config, !config.paused)
    if (running) await service.start(config, { checkNetwork: !config.paused })
  } catch (error) {
    try {
      if (running) await service.stop()
      if (saved) jsonWrite(file, previous)
      try { undo?.() }
      finally { if (running) await service.start(previous) }
    } catch { throw new Error('设备设置未完成，恢复时出现异常。请检查状态和 Tailscale 转发。') }
    throw error
  }
  return running
}
