import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

const ps = join(process.env.SystemRoot, 'System32','WindowsPowerShell','v1.0','powershell.exe')
const run = promisify(execFile)
export async function verify(socket) {
  if(socket.remoteAddress!=='127.0.0.1'||socket.localAddress!=='127.0.0.1'||socket.destroyed)return false
  try {
    await run(ps,['-NoProfile','-NonInteractive','-File',join(import.meta.dirname,'../scripts/check-owner.ps1'),
      String(socket.remotePort),String(socket.localPort)],{windowsHide:true,timeout:7500})
    return !socket.destroyed
  } catch { return false }
}
