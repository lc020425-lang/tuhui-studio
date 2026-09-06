$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$fixture = Join-Path $root ('.local\verification\launcher-state-' + [Guid]::NewGuid().ToString('N'))
foreach ($directory in @('scripts', 'backend', 'frontend', '.local')) {
    New-Item -ItemType Directory -Path (Join-Path $fixture $directory) -Force | Out-Null
}
Copy-Item -LiteralPath (Join-Path $root 'scripts\local-dev.ps1') -Destination (Join-Path $fixture 'scripts\local-dev.ps1')
"BACKEND_HOST=127.0.0.1`nPORT=61031" | Set-Content -LiteralPath (Join-Path $fixture 'backend\.env')
"VITE_HOST=127.0.0.1`nFRONTEND_PORT=61032" | Set-Content -LiteralPath (Join-Path $fixture 'frontend\.env.local')
$statePath = Join-Path $fixture '.local\dev-processes.json'
$script:lookups = 0
function Get-CimInstance {
    $script:lookups++
    [pscustomobject]@{ Name = 'node.exe'; CommandLine = 'C:\unrelated-project\app.js'; CreationDate = [DateTime]::Now; ProcessId = 1234 }
}
function Get-NetTCPConnection { [pscustomobject]@{ LocalPort = 61031; LocalAddress = '127.0.0.1'; OwningProcess = 1234 } }
function Start-Process { throw 'TEST SAFETY FENCE: no real process may start' }
function taskkill.exe { throw 'TEST SAFETY FENCE: no real process may stop' }
function Write-State([bool]$Stopped) {
    $value = [ordered]@{ Root = $fixture; Services = @([ordered]@{ Name = 'backend'; ProcessId = 1234; StartedAtUtc = '2020-01-01T00:00:00Z'; Stdout = 'fixture.log' }) }
    if ($Stopped) { $value.StoppedAtUtc = '2020-01-01T00:01:00Z' }
    $value | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statePath -Encoding UTF8
}
Write-State $true
$message = ''
try { & (Join-Path $fixture 'scripts\local-dev.ps1') Start | Out-Null } catch { $message = $_.Exception.Message }
if ($message -notmatch 'configured port is occupied' -or $script:lookups -ne 0) {
    throw "FAIL stopped-state Start checked historical PIDs rather than live ports: $message"
}
& (Join-Path $fixture 'scripts\local-dev.ps1') Stop | Out-Null
& (Join-Path $fixture 'scripts\local-dev.ps1') Status | Out-Null
if ($script:lookups -ne 0) { throw 'FAIL stopped-state Stop/Status checked historical PIDs' }
Write-State $false
foreach ($action in @('Start', 'Stop')) {
    $message = ''
    try { & (Join-Path $fixture 'scripts\local-dev.ps1') $action | Out-Null } catch { $message = $_.Exception.Message }
    if ($message -notmatch 'PID belongs to another process') { throw "FAIL active-state $action lost ownership protection: $message" }
}
Write-Output 'PASS: stopped Start/Stop/Status ignore historical PIDs; active Start/Stop still reject foreign owners. No real processes inspected, started or stopped.'
