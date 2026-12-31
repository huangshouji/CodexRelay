# Prepare a fresh per-user Windows runtime. Does not start Relay or change Serve.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ipaddress]$LanIP,
    [switch]$AllowRouted192,
    [switch]$Check
)
$ErrorActionPreference = 'Stop'
$ip = $LanIP.IPAddressToString
$addr = Get-NetIPAddress -AddressFamily IPv4 -IPAddress $ip -AddressState Preferred
if (@($addr).Count -ne 1) { throw 'Choose one active IPv4 address.' }
$adapter = Get-NetAdapter -InterfaceIndex $addr.InterfaceIndex -Physical
$gateway = (Get-NetRoute -InterfaceIndex $adapter.ifIndex -DestinationPrefix '0.0.0.0/0' |
    Sort-Object RouteMetric | Select-Object -First 1).NextHop
if (!$gateway) { throw 'No default gateway on this physical network adapter.' }
$router = (Get-NetNeighbor -InterfaceIndex $adapter.ifIndex -IPAddress $gateway).LinkLayerAddress
if ($router -notmatch '^([a-f0-9]{2}-){5}[a-f0-9]{2}$' -or $router -eq '00-00-00-00-00-00') {
    throw 'Gateway not in neighbor cache. Check the connection and retry.'
}
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$codex = $env:RELAY_CODEX
if (!$codex) {
    $bundle = (Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation
    if ($bundle) { $codex = Join-Path $bundle 'app\resources\codex.exe' }
    if (!$codex -or !(Test-Path -LiteralPath $codex)) {
        $codex = (Get-Command codex.exe -CommandType Application | Select-Object -First 1).Source
    }
}
$codex = (Resolve-Path -LiteralPath $codex).Path
$tailscale = $env:RELAY_TAILSCALE
if (!$tailscale) {
    $tailscale = (Get-Command tailscale.exe -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1).Source
}
$lan = @{
    ip=$ip; prefix=[int]$addr.PrefixLength; port=7450; gateway=$gateway
    mac=$adapter.MacAddress.ToLower().Replace('-',':'); router=$router.ToLower()
}
if ($AllowRouted192) {
    if (!$ip.StartsWith('192.168.')) { throw 'This option requires a 192.168.x.x adapter.' }
    $lan.clientCIDR='192.168.0.0/16'
}
$config = @{lan=$lan; node=$node; codex=$codex; tailscale=$tailscale; port=17591; managerPort=17592}
$root = Join-Path $env:LOCALAPPDATA 'CodexRelay'
Push-Location -LiteralPath $PSScriptRoot
try {
    & $node scripts/preflight.mjs $ip $lan.prefix $gateway $codex
    if ($LASTEXITCODE) { throw 'Preflight failed.' }
    if ($Check) { return }
    if (Test-Path -LiteralPath $root) { throw 'Existing Relay directory. Nothing overwritten.' }
    $dir = New-Item -ItemType Directory -Path $root
    $acl = Get-Acl -LiteralPath $dir.FullName
    $acl.SetAccessRuleProtection($true,$false)
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
    foreach ($sid in @($me, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'),
        [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))) {
        $acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            $sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    }
    Set-Acl -LiteralPath $dir.FullName -AclObject $acl
    $app = Join-Path $root 'app'
    New-Item -ItemType Directory -Path $app | Out-Null
    $utf8 = [Text.UTF8Encoding]::new($false)
    [IO.File]::WriteAllText((Join-Path $root 'config.json'), ($config | ConvertTo-Json -Depth 5), $utf8)
    foreach ($name in @('.agents','lib','manager','plugins','public','scripts','server.mjs',
                        'control.mjs','start.ps1','tailscale-setup.mjs','LICENSE','package.json')) {
        Copy-Item -LiteralPath $name -Destination $app -Recurse -Force
    }
    [IO.File]::WriteAllText((Join-Path $app 'node.txt'), $node, $utf8)
    $mcp = Join-Path $app 'plugins\relay\.mcp.json'
    $manifest = Get-Content -LiteralPath $mcp -Encoding UTF8 -Raw | ConvertFrom-Json
    $manifest.mcpServers.relay_pairing.command = $node
    [IO.File]::WriteAllText($mcp, ($manifest | ConvertTo-Json -Depth 6), $utf8)
    & $node --input-type=module -e "import {createCertificate} from './scripts/certificate.mjs';createCertificate(process.argv[1],process.argv[2])" $root $ip
    if ($LASTEXITCODE) { throw 'Certificate creation failed. Do not start this incomplete copy.' }
    Write-Output 'Windows runtime prepared. See README.md to register the plugin and start Relay.'
} finally {
    Pop-Location
}
