import { execFileSync } from 'node:child_process'
import { fromSubnet } from '../lib/network.mjs'
import { verifyCLI } from './setup.mjs'

const [ip, prefix, gateway, codex] = process.argv.slice(2)
if (process.platform !== 'win32' || parseInt(process.versions.node,10) < 22)
  throw new Error('Windows and Node.js 22+ are required.')
const lan = {ip, prefix:Number(prefix)}
if (!fromSubnet(ip,lan) || !fromSubnet(gateway,lan))
  throw new Error('Use a private IPv4 interface with a local gateway and prefix length 16 to 30.')
execFileSync(process.env.RELAY_OPENSSL || 'openssl',['version'],{windowsHide:true,stdio:'pipe'})
verifyCLI(codex)
console.log('Windows network, Node.js, OpenSSL and Codex protocol checks passed.')
