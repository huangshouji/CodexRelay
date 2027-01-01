import { execFile } from 'node:child_process'
import { isIP } from 'node:net'
import { promisify } from 'node:util'
import { ownedRoute } from './setup-core.mjs'

const run = promisify(execFile)
const offline = note => ({ online:false, available:false, note, peers:[], devices:[] })
const paused = () => offline('手机入口已暂停。请在 Mac 上双击「登记手机.command」以恢复访问。')
const failed = () => offline('无法读取 Tailscale 状态，请检查 Mac 上的 Tailscale 服务。')
export const validDevice = p => typeof p?.ID === 'string' && !!p.ID && !p.Tags?.length && !p.Expired &&
  Array.isArray(p.TailscaleIPs) && p.TailscaleIPs.length > 0 && p.TailscaleIPs.every(ip => isIP(ip))

// Registration pins identity. Only the current Tailscale snapshot may grant an IP.
export function validateNetwork(config, net, routes) {
  if (config.paused === true) return paused()
  const me = net?.Self
  if (net?.BackendState !== 'Running' || me?.Online === false)
    return offline('Mac 未连接 Tailscale，请先在 Mac 上登录并连接。')
  if (!validDevice(me) || me.ID !== config.devices?.[0]?.id || !me.UserID ||
      (config.userID !== undefined && config.userID !== me.UserID) ||
      !config.login || net.User?.[me.UserID]?.LoginName !== config.login)
    return offline('Mac 的 Tailscale 设备或账号与登记信息不符，请检查登录账号和设备标签。')
  const dns = me.DNSName?.replace(/\.$/, '')
  if (!dns || config.host !== dns + ':7449')
    return offline('Mac 的 Tailscale 域名已变化，请核对并恢复原域名。')
  if (!Array.isArray(net.CertDomains) || !net.CertDomains.includes(dns))
    return offline('此 Mac 的私网域名未启用 HTTPS 证书，请检查 Tailscale DNS 设置。')
  if (!routes || !ownedRoute(routes, config.host, 7449, 'http://127.0.0.1:' + config.port))
    return offline('Tailscale 专用转发未就绪，请核对 7449 的 HTTPS 转发和目标，并确认已关闭 Funnel。')

  // A forwarded address must identify exactly one node, including unregistered peers.
  const byID = new Map(), addresses = new Set(me.TailscaleIPs)
  for (const peer of Object.values(net.Peer || {})) {
    if (!Array.isArray(peer?.TailscaleIPs)) continue
    if (peer.ID === me.ID || byID.has(peer.ID) || peer.TailscaleIPs.some(ip => addresses.has(ip)))
      return offline('Tailscale 设备身份或私网地址冲突，请检查设备列表。')
    byID.set(peer.ID, peer)
    for (const ip of peer.TailscaleIPs) addresses.add(ip)
  }
  const phones = config.devices.slice(1).map(d => byID.get(d.id))
    .filter(p => validDevice(p) && p.ID !== me.ID && p.OS === 'iOS' && p.UserID === me.UserID)
  const peers = [me, ...phones]
  const devices = peers.filter(p => p === me || p.Online === true)
    .map(p => ({ id:p.ID, name:p.HostName, ips:p.TailscaleIPs }))
  const available = devices.length > 1
  const note = config.devices.length === 1 ? '尚未登记 iPhone，请在 Mac 上双击「登记手机.command」。'
    : !phones.length ? '没有找到符合登记信息的 iPhone，请核对设备、账号和标签。换机后请双击「登记手机.command」。'
    : !available ? '已登记的 iPhone 暂时离线。请唤醒手机并连接 Tailscale，二维码会自动恢复。'
    : config.devices.length > 2 ? '已登记 iOS 设备 ' + (config.devices.length - 1) + ' 台，当前在线 ' + (devices.length - 1) + ' 台。'
    : '已登记的 iPhone 在线。'
  return { online:true, available, note, peers, devices }
}

export async function networkInfo(config) {
  if (config.paused === true) return paused()
  try {
    const read = async args => {
      const { stdout } = await run(config.tailscale, args, {timeout:5000, maxBuffer:8*1024*1024})
      return JSON.parse(stdout)
    }
    // Serve may fail while disconnected. Prefer the specific host diagnosis.
    const [net, routes] = await Promise.all([
      read(['status', '--json']), read(['serve', 'status', '--json']).catch(() => null)
    ])
    return validateNetwork(config, net, routes)
  } catch { return failed() }
}

// Keep the installed registration intact for future probes, even while offline.
export function networkMonitor(config, disconnect, probe = networkInfo) {
  const access = { ...config, devices:[] }
  let current = offline('正在检查 Tailscale…')
  let checking = false, stopped = false, until = 0, expiry
  function apply(next) {
    const removed = access.devices.some(old => {
      const live = next.devices.find(d => d.id === old.id)
      return !live || old.ips.some(ip => !live.ips.includes(ip))
    })
    current = next
    access.devices = next.devices
    // Existing SSE streams no longer pass through the HTTP request guard.
    if (removed) disconnect()
  }
  function expire() {
    apply(offline('Tailscale 状态检查超时，正在重新连接。'))
  }
  function status() {
    if (current.online && Date.now() >= until) expire()
    return current
  }
  async function refresh() {
    if (checking || stopped) return
    checking = true
    const started = Date.now()
    try {
      const result = await probe(config)
      if (stopped) return
      clearTimeout(expiry)
      until = started + 24_500
      const remaining = until - Date.now()
      if (remaining <= 0) return expire()
      if (result.online) expiry = setTimeout(expire, remaining)
      apply(result)
    } catch {
      clearTimeout(expiry)
      if (!stopped) apply(failed())
    } finally { checking = false }
  }
  function stop() {
    stopped = true
    clearTimeout(expiry)
    apply(offline('Relay 正在停止。'))
  }
  return { access, status, refresh, stop }
}
