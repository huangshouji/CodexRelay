# Prepare the per-user Windows runtime. Never changes Serve or pairing state.
[CmdletBinding()]
param([switch]$Check, [switch]$Update)
$ErrorActionPreference = 'Stop'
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
if (!$tailscale) { $tailscale = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe' }
$tailscale = (Resolve-Path -LiteralPath $tailscale).Path
$config = @{node=$node; codex=$codex; tailscale=$tailscale; port=17591; managerPort=17592}
$root = Join-Path $env:LOCALAPPDATA 'CodexRelay'
Push-Location -LiteralPath $PSScriptRoot
try {
    & $node scripts/preflight.mjs $codex $tailscale
    if ($LASTEXITCODE) { throw 'Preflight failed.' }
    $shared = (Resolve-Path -LiteralPath '..\lib\releases.mjs','..\lib\update-core.mjs').Path
    $current = Join-Path $root 'app'
    $settings = Join-Path $root 'config.json'
    if ($Update) {
        $old = Get-Content -LiteralPath $settings -Encoding UTF8 -Raw | ConvertFrom-Json
        $package = Get-Content -LiteralPath (Join-Path $current 'package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
        if ($package.name -ne 'codex-relay' -or $old.port -ne 17591 -or $old.managerPort -ne 17592) {
            throw 'Unrecognized Relay installation.'
        }
        if ($old.ts) { $config.ts = $old.ts }
    }
    if ($Check) { return }
    if ($Update -and ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 17592)) {
        throw 'Stop the running Relay service before updating.'
    }
    if (!$Update) {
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
    }
    $id = [guid]::NewGuid().ToString('N')
    $app = Join-Path $root "staging-$id"
    New-Item -ItemType Directory -Path $app | Out-Null
    $utf8 = [Text.UTF8Encoding]::new($false)
    foreach ($name in @('.agents','lib','manager','plugins','public','scripts','server.mjs',
                        'control.mjs','start.ps1','tailscale-setup.mjs','LICENSE','package.json')) {
        Copy-Item -LiteralPath $name -Destination $app -Recurse -Force
    }
    [IO.File]::WriteAllText((Join-Path $app 'node.txt'), $node, $utf8)
    $mcp = Join-Path $app 'plugins\relay\.mcp.json'
    $manifest = Get-Content -LiteralPath $mcp -Encoding UTF8 -Raw | ConvertFrom-Json
    $manifest.mcpServers.relay_pairing.command = $node
    [IO.File]::WriteAllText($mcp, ($manifest | ConvertTo-Json -Depth 6), $utf8)
    Copy-Item -LiteralPath $shared -Destination (Join-Path $app 'lib') -Force
    $next = Join-Path $root "config.json.$id"
    [IO.File]::WriteAllText($next, ($config | ConvertTo-Json -Depth 8), $utf8)
    if ($Update) {
        $previous = Join-Path $root "previous-$id"
        $saved = Join-Path $root "config.json.previous-$id"
        Rename-Item -LiteralPath $current -NewName "previous-$id"
        try {
            Rename-Item -LiteralPath $app -NewName 'app'
            [IO.File]::Replace($next,$settings,$saved)
        } catch {
            if (Test-Path -LiteralPath $current) { Rename-Item -LiteralPath $current -NewName "staging-$id" }
            Rename-Item -LiteralPath $previous -NewName 'app'
            throw
        }
        Write-Output "Previous app and settings saved under previous-$id and config.json.previous-$id."
    } else {
        Rename-Item -LiteralPath $app -NewName 'app'
        Rename-Item -LiteralPath $next -NewName 'config.json'
    }
    Write-Output 'Windows runtime prepared. See README.md to register the plugin and start Relay.'
} finally {
    Pop-Location
}
