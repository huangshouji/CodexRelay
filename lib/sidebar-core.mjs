// Shared Stdio MCP App factory for local Relay pairing management. No thread or shell APIs.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'

const origin = 'http://127.0.0.1:17592'
const title = '配对管理'
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true }
const noArgs = { type: 'object', properties: {}, additionalProperties: false }
const actions = ['approve', 'reject', 'remove', 'revoke-all']
const visibility = ['app']
const entrypoints = [{ type: 'global' }]
const deviceId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const failed = text => ({ isError: true, content: [{ type: 'text', text }] })
const invalid = () => { throw Object.assign(new Error('Invalid parameters'), { code: -32602 }) }

async function manager(path, body) {
  const response = await fetch(origin + '/' + path, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(9500),
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Relay-Manager': '1' },
    body: body && JSON.stringify(body)
  })
  if (!response.ok) throw new Error('Relay unavailable')
  return response.json()
}

export function createSidebar({ runtime, version, logo, qrMode = 'image', bridgeUrl }) {
  const icons = [{ src: logo, mimeType: 'image/png', sizes: ['180x180'] }]
  const serverInfo = { name: 'relay-pairing', title, version }
  const uri = 'ui://relay/pairing-' + version + '.html'
  const resource = { uri, name: 'pairing', title, mimeType: 'text/html;profile=mcp-app' }
  const tools = [
    {
      name: 'pairing', title, icons, description: '打开本机的 iPhone 配对管理页。', inputSchema: noArgs,
      annotations: { ...readOnly, title },
      _meta: { ui: { resourceUri: uri, visibility, entrypoints }, 'openai/ui': { entrypoints } }
    },
    {
      name: 'pairing_status', title: '刷新配对状态', description: '仅供配对管理页读取本机设备状态。',
      inputSchema: noArgs, annotations: readOnly, _meta: { ui: { visibility } }
    },
    {
      name: 'pairing_view', title: '加载新版配对管理页', description: '仅读取本机已安装的配对界面。',
      inputSchema: {
        type: 'object', properties: { version: { type: 'string' }, confirmation: { type: 'string' } },
        required: ['version', 'confirmation'], additionalProperties: false
      },
      annotations: readOnly, _meta: { ui: { visibility } }
    },
    {
      name: 'relay_update', title: '检查或升级 Relay', description: '仅由配对管理页发起，检查 GitHub 正式版或安装刚刚检查到的版本。',
      inputSchema: {
        type: 'object', properties: {
          action: { type: 'string', enum: ['update/check', 'update/install'] }, id: { type: 'string' }, confirmation: { type: 'string' }
        }, required: ['action', 'id', 'confirmation'], additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: false },
      _meta: { ui: { visibility } }
    },
    {
      name: 'pairing_edit', title: '编辑配对设备', description: '仅在用户通过管理页保存设备名称或授权有效期时使用。',
      inputSchema: {
        type: 'object', properties: {
          id: { type: 'string' }, revision: { type: 'integer', minimum: 0 }, alias: { type: 'string', maxLength: 48 },
          validity: { type: 'string', maxLength: 24 }, confirmation: { type: 'string' }
        }, required: ['id', 'revision', 'alias', 'validity', 'confirmation'], additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false, idempotentHint: false },
      _meta: { ui: { visibility } }
    },
    {
      name: 'pairing_action', title: '更改设备配对', description: '仅在用户点击配对管理页中的操作时使用。',
      inputSchema: {
        type: 'object', properties: {
          action: { type: 'string', enum: actions }, id: { type: 'string' }, confirmation: { type: 'string' }
        }, required: ['action', 'id', 'confirmation'], additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false, idempotentHint: false },
      _meta: { ui: { visibility } }
    }
  ]

  // Serve the same page as the local manager without framing it or enabling CORS.
  // State is always live; QR is embedded either as PNG (macOS) or qrcode.js (Windows).
  async function readView(root = runtime) {
    const asset = (file, encoding = 'utf8') => readFile(join(root, 'manager', file), encoding)
    const [html, css, js, icon] = await Promise.all([
      asset('index.html'), asset('manage.css'), asset('manage.js'),
      readFile(join(root, 'public', 'icon.svg'), 'base64')
    ])
    let template = html.replace(/<title>.*?<\/title>/, '<title>' + title + '</title>')
      .replaceAll('/logo.svg', 'data:image/svg+xml;base64,' + icon)
      .replace('<link rel="stylesheet" href="/manage.css">', () => '<style id="relay-css">' + css + '</style>')
      .replace('<script src="/manage.js" defer></script>', '')
    if (qrMode === 'qrcode') {
      const qr = await asset('qrcode.js')
      template = template.replace('<script src="/qrcode.js" defer></script>', '')
      return { template, scripts: [qr, js] }
    }
    const qr = await asset('address.png', 'base64')
    template = template.replace('/address.png', 'data:image/png;base64,' + qr)
    return { template, scripts: [js] }
  }

  async function renderPage(root = runtime) {
    const [{ template, scripts }, bridge] = await Promise.all([
      readView(root), readFile(bridgeUrl, 'utf8')
    ])
    const script = source => '<script>' + source.replace(/<\/script/gi, '<\\/script') + '</script>'
    return template.replace('</body>', () =>
      script(bridge.replace('__RELAY_VERSION__', version)) + scripts.map(script).join('') + '</body>')
  }

  function makeHandler(request = manager, root = runtime) {
    // The widget receives this handle only with a successful status read.
    // It is neither a Relay login token nor an approval code for an iPhone.
    const confirmation = randomUUID()
    async function call({ name, arguments: args = {} }) {
      if (!args || typeof args !== 'object' || Array.isArray(args)) invalid()
      if (name === 'pairing_view') {
        if (Object.keys(args).length !== 2 || args.confirmation !== confirmation ||
            typeof args.version !== 'string' || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(args.version)) invalid()
        try {
          // Only fixed assets from the installed app. Never interpolate status or release notes into code.
          const assets = await readView(root)
          const { update } = await request('status')
          if (update?.current === args.version && !update.busy &&
              assets.template.includes('<meta name="relay-version" content="' + args.version + '">'))
            return { content: [], _meta: { relay: assets } }
        } catch { /* The installer may still be switching directories. */ }
        return failed('新版界面尚未就绪。')
      }
      if (name === 'relay_update') {
        const { action, id } = args
        if (Object.keys(args).length !== 3 || args.confirmation !== confirmation || typeof id !== 'string' ||
            !(action === 'update/check' && id === 'latest' || action === 'update/install' && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(id))) invalid()
        try { return { content: [], _meta: { relay: await request(action, { id }) } } }
        catch { return failed('请刷新后重新检查更新。') }
      }
      if (name === 'pairing_edit') {
        const { id, revision, alias, validity } = args
        if (Object.keys(args).length !== 5 || args.confirmation !== confirmation ||
            typeof id !== 'string' || !deviceId.test(id) || !Number.isSafeInteger(revision) || revision < 0 ||
            typeof alias !== 'string' || alias.length > 48 || typeof validity !== 'string' ||
            !/^(?:keep|never|(?:1|7|30|90|180|365)d|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)$/.test(validity)) invalid()
        try {
          await request('edit', { id, revision, alias, validity })
          return { content: [], _meta: { relay: { ok: true } } }
        } catch { return failed('保存失败，请刷新后重新编辑。') }
      }
      if (name === 'pairing_action') {
        const { action, id } = args
        if (Object.keys(args).length !== 3 || args.confirmation !== confirmation ||
            !actions.includes(action) || typeof id !== 'string' ||
            !(action === 'revoke-all' ? id === 'all' : deviceId.test(id))) invalid()
        try {
          await request(action, { id })
          return { content: [], _meta: { relay: { ok: true } } }
        } catch { return failed('操作未完成，请刷新后检查设备状态。') }
      }
      if (Object.keys(args).length) invalid()
      if (name === 'pairing') return { content: [] }
      if (name !== 'pairing_status') invalid()
      try {
        const relay = await request('status')
        return { content: [], _meta: { relay, confirmation } }
      } catch { return failed('无法连接本机 Relay 服务。') }
    }
    return async (method, params = {}) => {
      switch (method) {
        case 'initialize': {
          const supported = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']
          return {
            protocolVersion: supported.includes(params.protocolVersion) ? params.protocolVersion : supported.at(-1),
            capabilities: { tools: {}, resources: {} }, serverInfo
          }
        }
        case 'ping': return {}
        case 'tools/list': return { tools }
        case 'resources/list': return { resources: [resource] }
        case 'resources/templates/list': return { resourceTemplates: [] }
        case 'resources/read':
          if (params.uri !== uri) invalid()
          return {
            contents: [{
              uri, mimeType: resource.mimeType, text: await renderPage(root),
              _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } } }
            }]
          }
        case 'tools/call': return call(params)
        default: throw Object.assign(new Error('Method not found'), { code: -32601 })
      }
    }
  }

  function runStdio(handle = makeHandler()) {
    const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
    createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', async line => {
      let msg
      try { msg = JSON.parse(line) }
      catch { return send({ id: null, error: { code: -32700, message: 'Parse error' } }) }
      if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string')
        return send({ id: null, error: { code: -32600, message: 'Invalid request' } })
      if (msg.id == null) return
      try { send({ id: msg.id, result: await handle(msg.method, msg.params) }) }
      catch (e) {
        const known = [-32601, -32602].includes(e.code)
        send({ id: msg.id, error: { code: known ? e.code : -32603, message: known ? e.message : 'Relay unavailable' } })
      }
    })
  }

  return { renderPage, makeHandler, runStdio }
}
