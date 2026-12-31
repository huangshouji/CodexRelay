import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync, unlinkSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { join } from 'node:path'

// The caller supplies a private, newly created directory. Never reuse an installed key.
export function createCertificate(directory, ip) {
  if (!isIPv4(ip)) throw new Error('Expected an IPv4 address')
  const key = join(directory, 'lan.key')
  const cert = join(directory, 'lan.crt')
  if (existsSync(key) || existsSync(cert)) throw new Error('LAN key or certificate already exists')
  const config = join(directory, 'lan-request.cnf')
  const lines = [
    '[req]', 'prompt=no', 'distinguished_name=subject', 'x509_extensions=server',
    '[subject]', 'CN=Codex Relay LAN',
    '[server]', 'basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature',
    'extendedKeyUsage=serverAuth', 'subjectAltName=IP:' + ip
  ]
  writeFileSync(config, lines.join('\n') + '\n', { flag:'wx', mode:0o600 })
  try {
    execFileSync(process.env.RELAY_OPENSSL || 'openssl', [
      'req', '-config', config, '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
      '-sha256', '-nodes', '-days', '365', '-keyout', key, '-out', cert
    ], { windowsHide:true, stdio:'pipe', timeout:15000 })
  } finally {
    unlinkSync(config)
  }
}
