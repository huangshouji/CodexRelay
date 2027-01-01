import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { get } from 'node:http'
import { validateNetwork, networkInfo, networkMonitor } from '../lib/network.mjs'
import { managerServer } from '../lib/manager.mjs'
import { webServer } from '../lib/http.mjs'

function fixture() {
  const host = 'mac.demo.ts.net:7449'
  const config = { host, port:17591, name:'Mac', login:'user@test', userID:7,
    devices:[{id:'mac'}, {id:'first', ips:['100.99.0.9']}, {id:'second'}] }
  const peer = (ID, ip) => ({ ID, HostName:ID, UserID:7, OS:'iOS', Online:true, TailscaleIPs:[ip] })
  const net = { BackendState:'Running', CertDomains:['mac.demo.ts.net'], User:{7:{LoginName:config.login}},
    Self:{...peer('mac','100.99.0.1'), OS:'macOS', DNSName:'mac.demo.ts.net.'},
    Peer:{a:peer('first','100.99.0.2'), b:peer('second','100.99.0.3'), c:peer('new','100.99.0.9')} }
  const routes = { TCP:{7449:{HTTPS:true}}, Web:{[host]:{Handlers:{'/':{Proxy:'http://127.0.0.1:17591'}}}} }
  return {config, net, routes, check:() => validateNetwork(config, net, routes)}
}

test('Mac needs its registered identity, certificate, and a private exclusive Serve route', async () => {
  const {config, check} = fixture()
  delete config.userID // Pre-upgrade registrations still pin the login and Mac ID.
  assert.equal(check().available, true)
  for (const patch of [
    f => { f.config.paused = true },
    f => { f.config.userID = 12 },
    f => { f.config.login = 'other' },
    f => { f.net.BackendState = 'Stopped' },
    f => { f.net.Self.ID = 'different' },
    f => { f.net.Self.Tags = ['tag:test'] },
    f => { f.net.Self.Online = false },
    f => { f.net.Self.DNSName = 'other.demo.ts.net.' },
    f => { f.net.Self.TailscaleIPs = [] },
    f => { f.net.Peer.c.TailscaleIPs = f.net.Peer.a.TailscaleIPs },
    f => { f.net.Peer.c.ID = f.net.Peer.a.ID },
    f => { f.net.CertDomains = [] },
    f => { f.routes.TCP = {} },
    f => { f.routes.AllowFunnel = {[config.host]:true} },
    f => { f.routes.AllowFunnel = {'other:7449':true} },
    f => { f.routes.Web['other:7449'] = {} },
    f => { f.routes.Web[config.host].Handlers['/extra'] = {} },
    f => { f.routes.Web[config.host].Handlers['/'].Proxy = 'http://127.0.0.1:8000' }
  ]) {
    const f = fixture()
    patch(f)
    const result = f.check()
    assert.equal(result.online, false, String(patch))
    assert.equal(result.available, false)
    assert.deepEqual(result.devices, [])
    assert.ok(result.note)
  }
  assert.match((await networkInfo({paused:true})).note, /暂停/)
  assert.equal((await networkInfo({})).online, false)
})

test('Mac trusts only registered, online iOS devices and their current addresses', () => {
  const {check, net, config} = fixture()
  net.Peer.a.TailscaleIPs.push('fd7a:115c:a1e0::2')
  assert.deepEqual(check().devices.map(d => d.ips), [
    ['100.99.0.1'], ['100.99.0.2','fd7a:115c:a1e0::2'], ['100.99.0.3']
  ])
  const first = net.Peer.a
  for (const change of [{Online:false}, {UserID:8}, {ID:'replacement'}, {OS:'linux'},
    {Tags:['tag:x']}, {Expired:true}, {TailscaleIPs:[]}, {TailscaleIPs:['invalid']}]) {
    net.Peer.a = {...first, ...change}
    assert.deepEqual(check().devices.map(d => d.id), ['mac','second'])
  }
  delete net.Peer.a
  net.Peer.b.Online = false
  assert.equal(check().available, false)
  assert.match(check().note, /离线/)
  delete net.Peer.b
  assert.match(check().note, /登记信息/)
  config.devices.length = 1
  assert.match(check().note, /尚未登记/)
  assert.deepEqual(check().devices.map(d => d.id), ['mac'])
})

test('a late or failed probe cannot keep stale access alive or reopen a stopped server', async t => {
  const {config, check} = fixture()
  let now = Date.now(), probe = check, dropped = 0
  t.mock.method(Date, 'now', () => now)
  const network = networkMonitor(config, () => dropped++, () => probe())
  t.after(network.stop)
  await network.refresh()
  assert.equal(network.status().available, true)
  const {promise, resolve} = Promise.withResolvers()
  probe = () => promise
  const pending = network.refresh()
  now += 25_000
  assert.equal(network.status().online, false)
  assert.equal(dropped, 1)
  resolve(check())
  await pending
  assert.deepEqual(network.access.devices, [])
  probe = check
  await network.refresh()
  probe = () => { throw new Error('invalid response') }
  await network.refresh()
  assert.equal(network.status().online, false)
  assert.equal(dropped, 2)
  probe = check
  const late = network.refresh()
  network.stop()
  await late
  assert.deepEqual(network.access.devices, [])
})

test('the phone server closes live SSE on IP loss, rejects stale requests and recovers', {timeout:5000}, async t => {
  const {config, net, check} = fixture()
  const network = networkMonitor(config, () => server.closeAllConnections(), check)
  const state = {authenticate:() => ({hash:'fixture'})}
  const server = webServer(network.access, state, {list:async () => []}, {ready:() => network.status().online})
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {network.stop(); server.close()})
  const api = (ip, path = '/api/session') => new Promise((resolve, reject) => {
    get('http://127.0.0.1:' + server.address().port + path, {agent:false, headers:{
      host:config.host, 'x-forwarded-for':ip, 'x-forwarded-proto':'https', 'tailscale-user-login':config.login
    }}, res => { res.resume(); resolve(res) }).on('error', reject)
  })
  assert.equal((await api('100.99.0.2')).statusCode, 403)
  await network.refresh()
  assert.equal((await api('100.99.0.9')).statusCode, 403)
  const stream = await api('100.99.0.2', '/api/events')
  assert.equal(stream.statusCode, 200)
  const closed = new Promise(resolve => stream.once('close', resolve))
  net.Peer.a.TailscaleIPs = ['100.99.0.4']
  await network.refresh()
  await closed
  assert.equal((await api('100.99.0.2')).statusCode, 403)
  assert.equal((await api('100.99.0.4')).statusCode, 200)
  assert.equal((await api('100.99.0.1')).statusCode, 200)
  net.BackendState = 'Stopped'
  await network.refresh()
  assert.equal((await api('100.99.0.4')).statusCode, 403)
  net.BackendState = 'Running'
  await network.refresh()
  assert.equal((await api('100.99.0.4')).statusCode, 200)
  assert.deepEqual(config.devices[1].ips, ['100.99.0.9'])
})

test('the manager reports the same network state without exposing peer details or a browser PID', async t => {
  const {config, net, check} = fixture()
  const state = {data:{sessions:[]}, requests:new Map(), compact(){}}
  const manager = managerServer(config, state, {network:check, verify:() => true})
  manager.listen(0, '127.0.0.1')
  await once(manager, 'listening')
  t.after(() => manager.close())
  const origin = 'http://127.0.0.1:' + manager.address().port
  const status = async extra => (await fetch(origin + '/status', {
    headers:{Origin:origin, 'X-Relay-Manager':'1', ...extra}
  })).json()
  const view = await status()
  assert.equal(view.available, true)
  assert.equal(view.pid, undefined)
  assert.equal(view.address, 'https://' + config.host + '/')
  assert.deepEqual(view.phones.map(d => d.name), ['first','second'])
  assert.doesNotMatch(JSON.stringify(view), /100\.99|user@test/)
  const cli = {'X-Relay-CLI':'1'}
  assert.equal((await status({...cli, 'Sec-Fetch-Site':'same-origin'})).pid, undefined)
  net.BackendState = 'Stopped'
  const down = await status(cli)
  assert.equal(down.pid, process.pid)
  assert.equal(down.online, false)
  assert.equal(down.available, false)
  assert.match(down.note, /未连接/)
})
