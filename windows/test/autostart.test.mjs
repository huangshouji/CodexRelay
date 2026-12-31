import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  buildShortcutSpec,
  disableAutostart,
  enableAutostart,
  inspectAutostart,
  shortcutName,
  shortcutPath
} from '../lib/autostart.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-autostart-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('buildShortcutSpec uses hidden PowerShell, Bypass policy, and homeDir outside app', () => {
  const homeDir = 'C:\\Users\\Alice Smith\\AppData\\Local\\CodexRelay'
  const appDir = join(homeDir, 'app')
  const spec = buildShortcutSpec(appDir, { systemRoot: 'C:\\Windows', homeDir })
  assert.equal(spec.targetPath, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  assert.equal(
    spec.arguments,
    `-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${join(appDir, 'start.ps1')}"`
  )
  assert.equal(spec.workingDirectory, homeDir)
  assert.equal(spec.windowStyle, 7)
  assert.equal(spec.description, 'CodexRelay')
})

test('enableAutostart creates, inspectAutostart detects match/mismatch, and disableAutostart removes', t => {
  const root = fixture(t)
  const homeDir = join(root, 'CodexRelay Home')
  const appDir = join(homeDir, 'app')
  const otherAppDir = join(homeDir, 'other')
  const startupDir = join(root, 'Startup Folder')
  mkdirSync(appDir, { recursive: true })
  writeFileSync(join(appDir, 'start.ps1'), '# stub\n')

  const initial = inspectAutostart({ appDir, homeDir, startupDir })
  assert.equal(initial.enabled, false)
  assert.equal(initial.matches, false)
  assert.equal(initial.path, shortcutPath(startupDir))
  assert.equal(shortcutName, 'Codex Relay.lnk')

  const enabled = enableAutostart({ appDir, homeDir, startupDir })
  assert.equal(enabled.enabled, true)
  assert.equal(enabled.matches, true)
  assert.ok(existsSync(enabled.path))

  const inspected = inspectAutostart({ appDir, homeDir, startupDir })
  assert.equal(inspected.enabled, true)
  assert.equal(inspected.matches, true)
  assert.equal(inspected.current.windowStyle, 7)
  assert.equal(inspected.current.workingDirectory.toLowerCase(), homeDir.toLowerCase())

  const mismatched = inspectAutostart({ appDir: otherAppDir, homeDir, startupDir })
  assert.equal(mismatched.enabled, true)
  assert.equal(mismatched.matches, false)

  const disabled = disableAutostart({ startupDir })
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.removed, true)
  assert.ok(!existsSync(enabled.path))

  const disabledAgain = disableAutostart({ startupDir })
  assert.equal(disabledAgain.enabled, false)
  assert.equal(disabledAgain.removed, false)
})

test('enableAutostart throws when start.ps1 is missing', t => {
  const root = fixture(t)
  const homeDir = join(root, 'CodexRelay')
  const appDir = join(homeDir, 'app')
  const startupDir = join(root, 'Startup')
  mkdirSync(appDir, { recursive: true })
  assert.throws(() => enableAutostart({ appDir, homeDir, startupDir }), /start\.ps1/)
})
