param([int]$ClientPort, [int]$ServerPort)
# Restrict the manager to the current user's own loopback client.
$ErrorActionPreference = 'Stop'
$conn = Get-NetTCPConnection -State Established -LocalAddress 127.0.0.1 -RemoteAddress 127.0.0.1 -LocalPort $ClientPort -RemotePort $ServerPort
if (@($conn).Count -ne 1) { exit 1 }
$client = Get-CimInstance Win32_Process -Filter ("ProcessId=" + [int]$conn.OwningProcess)
$owner = Invoke-CimMethod -InputObject $client -MethodName GetOwnerSid
if ($owner.ReturnValue -eq 0 -and $owner.Sid -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { exit 0 }
exit 1
