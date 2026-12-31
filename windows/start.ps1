param([switch]$Open)
$ErrorActionPreference='Stop'
$node=(Get-Content -Raw -LiteralPath "$PSScriptRoot\node.txt" -Encoding UTF8).Trim()
function Test-RelayManager {
    $tcp=[Net.Sockets.TcpClient]::new()
    try { $tcp.Connect('127.0.0.1',17592);return $true }
    catch { return $false }
    finally { $tcp.Dispose() }
}
if (!(Test-RelayManager)) {
    $homeDir=Split-Path -Parent $PSScriptRoot
    $server=Join-Path $PSScriptRoot 'server.mjs'
    Start-Process -FilePath $node -ArgumentList "`"$server`"" -WorkingDirectory $homeDir -WindowStyle Hidden
    if ($Open) {
        for ($i=0;$i -lt 15;$i++) {
            Start-Sleep -Milliseconds 350
            if (Test-RelayManager) {break}
        }
    }
}
if ($Open) {Start-Process -FilePath 'http://127.0.0.1:17592/'}
