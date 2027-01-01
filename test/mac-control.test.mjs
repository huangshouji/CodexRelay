import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { activateInstallation } from '../install.mjs'
import { label, macService, managerStatus } from '../lib/mac-service.mjs'
import { applyDevices, chooseDevices, registration, tailscaleSetup } from '../lib/mac-devices.mjs'
import { jsonRead, jsonWrite, State } from '../lib/state.mjs'

function tailnet() {
  const phone = n => ({ ID: 'id' + n, UserID: 1, OS: 'iOS', HostName: 'Phone' + n, Online: true, TailscaleIPs: ['100.64.0.' + n] })
  return {
    BackendState: 'Running', CertDomains: ['mac.example.ts.net'], User: {1: {LoginName: 'person'}},
    Self: { ...phone(1), OS: 'macOS', DNSName: 'mac.example.ts.net.', HostName: 'Mac' },
    Peer: {
      a: phone(2), b: { ...phone(3), Online: false }, c: { ...phone(4), UserID: 2 },
      d: { ...phone(5), Tags: ['tag:work'] }, e: { ...phone(6), OS: 'macOS' }
    }
  }
}
const ids = config => config.devices.map(d => d.id)
const ask = (...answers) => async () => answers.shift()
const quiet = () => {}

test('Mac registration keeps explicit choices across reinstalls and revalidates multiple iOS devices at confirmation', async () => {
  const net = tailnet()
  const network = { discover: previous => registration(net, previous) }
  const { config } = network.discover()
  assert.deepEqual(ids(config), ['id1', 'id2', 'id3'])
  assert.equal(await chooseDevices(config, network, false, ask('1', ''), quiet), undefined)
  assert.equal(await chooseDevices(config, network, true, ask(''), quiet), undefined)
  await assert.rejects(chooseDevices(config, network, false, ask('3'), quiet), /序号/)
  const one = await chooseDevices(config, network, false, ask('1', 'ON'), quiet)
  assert.deepEqual(ids(network.discover(one).config), ['id1', 'id2'])
  assert.deepEqual(ids(await chooseDevices(one, network, false, ask('1，2', 'ON'), quiet)), ['id1', 'id2', 'id3'])
  const paused = await chooseDevices(config, network, true, ask('OFF'), quiet)
  assert.ok(paused.paused)
  assert.deepEqual(ids(network.discover(paused).config), ['id1'])
  const changed = async prompt => {
    if (!prompt.includes('ON')) return '2'
    net.Peer.b.UserID = 2
    return 'ON'
  }
  await assert.rejects(chooseDevices(paused, network, false, changed, quiet), /重新确认/)
  delete net.Peer.a
  assert.deepEqual(ids(network.discover(one).config), ['id1', 'id2'])
  for (const patch of [{login:'other'}, {host:'other'}, {userID:3}, {devices:[{id:'other'}]}])
    assert.throws(() => registration(net, {...config, ...patch}), /原身份/)
})

function routes({ timeout = false } = {}) {
  const status = { TCP: {443: {HTTPS:true}}, Web: {'other:443': {Handlers: {}}} }
  const calls = []
  const host = 'mac.example.ts.net:7449'
  const network = tailscaleSetup('/mock/tailscale', (_, args) => {
    if (args[0] === 'status') return JSON.stringify(tailnet())
    if (args[1] === 'status') return JSON.stringify(status)
    calls.push(args)
    if (args[2] === 'off') {
      delete status.TCP[7449]
      delete status.Web[host]
    } else {
      status.TCP[7449] = {HTTPS:true}
      status.Web[host] = {Handlers:{'/':{Proxy:args.at(-1)}}}
      if (timeout) throw new Error('timeout')
    }
  })
  return { status, calls, network, host }
}

test('Serve changes only the exclusive Relay port, and never takes over existing routes on first install', t => {
  const { status, calls, network, host } = routes()
  const config = { ...registration(tailnet()).config, port: 17591 }
  const undo = network.change(config, true, false)
  assert.throws(() => network.change(config, true, false), /7449/)
  assert.equal(network.change(config, true), undefined)
  status.Web[host].Handlers['/other'] = {Proxy:'http://127.0.0.1:8888'}
  assert.throws(() => network.check(config, true), /7449/)
  const warning = t.mock.method(console, 'warn', quiet)
  network.change(config, false)
  assert.match(warning.mock.calls[0].arguments[0], /7449/)
  assert.equal(calls.length, 1)
  delete status.Web[host].Handlers['/other']
  undo()
  assert.deepEqual(calls, [['serve','--bg','--https=7449','http://127.0.0.1:17591'], ['serve','--https=7449','off']])
  assert.deepEqual(status, { TCP:{443:{HTTPS:true}}, Web:{'other:443':{Handlers:{}}} })
  const interrupted = routes({ timeout:true })
  assert.throws(() => interrupted.network.change(config, true), /timeout/)
  assert.deepEqual(interrupted.status, status)
})

function fixture(t, { installed = true, running = true } = {}) {
  const user = mkdtempSync(join(tmpdir(), 'relay mac '))
  t.after(() => rmSync(user, {recursive:true,force:true}))
  const root = join(user, 'private')
  const app = join(root, 'app')
  const file = join(root, 'config.json')
  const server = join(app, 'server.mjs')
  const config = { ...registration(tailnet()).config, port:17591 }
  const plist = join(user, 'Library/LaunchAgents', label + '.plist')
  const spec = { Label:label, WorkingDirectory:app, ProgramArguments:[process.execPath,server], KeepAlive:true, RunAtLoad:true }
  const runtime = (dir, version) => {
    mkdirSync(dir, {recursive:true})
    writeFileSync(join(dir, 'server.mjs'), '')
    jsonWrite(join(dir, 'package.json'), {name:'codex-relay', version})
  }
  if (installed) {
    runtime(app, '1.0.0')
    jsonWrite(file, config)
    mkdirSync(join(user, 'Library/LaunchAgents'), { recursive:true })
    jsonWrite(plist, spec)
  }
  const next = join(root, 'stage/app')
  runtime(next, '1.1.0')
  const version = () => jsonRead(join(app, 'package.json')).version
  const job = { path: installed && running ? plist : '', pid:55, requests:0, tasks:0 }
  const exec = (bin, args) => {
    if (bin === '/usr/bin/plutil') return readFileSync(args.at(-1), 'utf8')
    assert.equal(bin, '/bin/launchctl')
    switch (args[0]) {
      case 'print-disabled': return ''
      case 'print':
        if (!job.path) throw Object.assign(new Error(), {status:113})
        return 'path = ' + job.path + '\n\t\t' + server + '\n\tpid = ' + job.pid
      case 'bootout': job.path = ''; return
      case 'bootstrap': job.path = args[2]; job.pid++; return
      default: assert.fail(args[0])
    }
  }
  const request = async () => {
    if (!job.path || job.breakAdmin) throw new Error('Stopped')
    const current = jsonRead(file)
    return { ...job, version:version(), phones:current.devices.length - 1, url:'https://' + current.host + '/' }
  }
  const manager = async status => {
    if (job.breakVersion === status.version || (job.breakPause && jsonRead(file).paused)) throw new Error('Manager failed')
    return { pid:job.pid, requests:job.legacyRequests || [], online:!jsonRead(file).paused }
  }
  const service = macService({ user, root, uid:501, exec, request, manager, sleep:async()=>{} })
  const { network, calls } = routes()
  const plugins = { previous: installed ? {root:app} : null, install() {}, restore() {} }
  const install = () => activateInstallation({
    previous:installed ? config : null, config:{...config, codex:'/new/codex'}, service, plugins, network,
    next, xml:JSON.stringify({...spec, ThrottleInterval:10}), preference:service.preference(),
    noAutostart:true, ports:async()=>{}
  })
  return { file, service, job, config, network, calls, install, plugins, version, root, spec }
}

test('login preference is independent of start and stop, and a foreign launch item is protected', async t => {
  const { service, job, config, spec } = fixture(t)
  assert.ok(service.preference().enabled)
  service.setAutostart(false)
  assert.equal(job.pid, 55)
  assert.equal(service.preference().file, service.parked)
  await service.stop()
  await service.stop()
  await service.start(config)
  await service.start(config)
  assert.equal(job.pid, 56)
  assert.equal(job.path, service.parked)
  service.setAutostart(true)
  assert.equal(service.job().pid, 56)
  job.tasks = 1
  await assert.rejects(service.beforeRestart(), /任务/)
  job.tasks = 0
  job.requests = 1
  await assert.rejects(service.beforeRestart(), /配对/)
  jsonWrite(service.plist, {...spec, Label:'another.job'})
  assert.throws(() => service.setAutostart(false), /原文件/)
  assert.ok(existsSync(service.plist))
  job.path = '/another/job.plist'
  await assert.rejects(service.stop(), /同名服务/)
})

test('manager status checks the CLI request, the server PID and legacy response shape', async () => {
  const request = pid => async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:17592/status')
    assert.equal(options.headers['X-Relay-CLI'], '1')
    return Response.json({pid, requests:[], sessions:[]})
  }
  assert.equal((await managerStatus({pid:3, requests:0}, request(3))).pid, 3)
  await assert.rejects(managerStatus({pid:3, requests:0}, request(4)), /管理端口/)
  await assert.rejects(managerStatus({pid:3, requests:0}, request()), /管理端口/)
  assert.ok(await managerStatus({pid:3}, request()))
})

test('a running job requires live status, including manager requests on older versions', async t => {
  const { service, job, install, version } = fixture(t)
  job.breakAdmin = true
  await assert.rejects(install(), /进程仍在运行/)
  job.breakAdmin = false
  delete job.requests
  delete job.tasks
  job.breakVersion = version()
  await assert.rejects(service.beforeRestart(), /旧版/)
  delete job.breakVersion
  job.legacyRequests = [{}]
  await assert.rejects(service.beforeRestart(), /待确认/)
  job.legacyRequests = []
  assert.ok(await service.beforeRestart())
  assert.equal(service.job().pid, 55)
  assert.equal(version(), '1.0.0')
})

test('pause rolls back registration and the dedicated Serve route when restart fails', async t => {
  const { file, service, job, config, network, calls } = fixture(t)
  network.change(config, true)
  const next = { ...config, paused:true, devices:config.devices.slice(0,1) }
  job.breakPause = true
  await assert.rejects(applyDevices(config, next, service, network, file), /管理启动失败/)
  assert.deepEqual(jsonRead(file), config)
  assert.equal(calls.length, 3)
  assert.ok(service.job())
  await service.stop()
  assert.equal(await applyDevices(config, next, service, network, file), false)
  assert.equal(service.job(), null)
  assert.deepEqual(jsonRead(file), next)
})

test('manual update keeps login and stop preferences, original app/config/plist, and live grants', async t => {
  const { file, service, install, root, config, version, spec, job, calls } = fixture(t, { running:false })
  const state = new State(root)
  const token = state.pair(state.newPin(), 'id2')
  service.setAutostart(false)
  const { backup, running, autostart } = await install()
  assert.ok(!running && !autostart && !service.job())
  assert.equal(job.pid, 55, 'no temporary service was started')
  assert.deepEqual(calls, [], 'no Serve route was added')
  assert.equal(service.preference().file, service.parked)
  assert.equal(version(), '1.1.0')
  assert.equal(jsonRead(file).codex, '/new/codex')
  assert.equal(jsonRead(join(backup, 'app/package.json')).version, '1.0.0')
  assert.deepEqual(jsonRead(join(backup, 'config.json')), config)
  assert.deepEqual(jsonRead(join(backup, label + '.plist')), spec)
  assert.ok(!existsSync(join(backup, 'state.json')))
  assert.ok(new State(root).authenticate('Bearer ' + token, 'id2'))
})

test('manual update restores the original installation after failed registration or startup', async t => {
  for (const failure of ['plugin', 'startup']) {
    const { file, service, job, calls, install, plugins, config, version, spec } = fixture(t)
    if (failure === 'plugin') plugins.install = () => { throw new Error('plugin') }
    else job.breakVersion = '1.1.0'
    let restored
    plugins.restore = () => { restored = version() }
    await assert.rejects(install(), /已恢复原版本/)
    assert.equal(restored, '1.0.0')
    assert.equal(version(), '1.0.0')
    assert.deepEqual(jsonRead(file), config)
    assert.deepEqual(jsonRead(service.plist), spec)
    assert.ok(service.job())
    assert.equal(calls.length, failure === 'plugin' ? 0 : 2)
  }
})

test('first install can skip auto-start and failed first start removes only newly created files', async t => {
  for (const fail of [false,true]) {
    const { file, install, service, job } = fixture(t, { installed:false })
    if (fail) {
      job.breakVersion = '1.1.0'
      await assert.rejects(install(), /管理启动失败/)
      for (const path of [file, service.app, service.plist, service.parked]) assert.ok(!existsSync(path))
      assert.equal(service.job(), null)
    } else {
      assert.ok((await install()).running)
      assert.equal(service.preference().file, service.parked)
      assert.ok(service.job())
    }
  }
})
