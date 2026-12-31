import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { verifyCLI } from './setup.mjs'

const [codex, tailscale] = process.argv.slice(2)
if (process.platform !== 'win32' || parseInt(process.versions.node,10) < 22)
  throw new Error('Windows and Node.js 22+ are required.')
execFileSync(tailscale,['version'],{windowsHide:true,stdio:'pipe',timeout:8000})
execFileSync(join(process.env.SystemRoot,'System32','tar.exe'),['--version'],{windowsHide:true,stdio:'pipe',timeout:8000})
verifyCLI(codex)
console.log('Windows, Node.js, Tailscale and Codex protocol checks passed.')
