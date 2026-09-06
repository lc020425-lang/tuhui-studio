param([ValidateSet('Start', 'Stop', 'Status')][string]$Action = 'Status')
$ErrorActionPreference = 'Stop'
$Root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$StatePath = Join-Path $Root '.local\dev-processes.json'
$Launcher = Join-Path $PSScriptRoot 'local-dev-service.cjs'

function Read-LocalPorts {
    $backend = @{}
    $frontend = @{}
    foreach ($line in (Get-Content -LiteralPath (Join-Path $Root 'backend\.env'))) {
        if ($line -match '^([^#=]+)=(.*)$') { $backend[$matches[1]] = $matches[2] }
    }
    foreach ($line in (Get-Content -LiteralPath (Join-Path $Root 'frontend\.env.local'))) {
        if ($line -match '^([^#=]+)=(.*)$') { $frontend[$matches[1]] = $matches[2] }
    }
    if ($backend.BACKEND_HOST -ne '127.0.0.1' -or $frontend.VITE_HOST -ne '127.0.0.1') { throw 'Loopback binding required' }
    return @([int]$backend.PORT, [int]$frontend.FRONTEND_PORT)
}

function Assert-OwnedProcess($Entry) {
    $current = Get-CimInstance Win32_Process -Filter "ProcessId = $($Entry.ProcessId)"
    if (-not $current) { return $null }
    if ($current.Name -ne 'node.exe' -or $current.CommandLine.IndexOf($Launcher, [StringComparison]::OrdinalIgnoreCase) -lt 0) {
        throw 'PID belongs to another process; refusing to stop it'
    }
    $expected = [DateTimeOffset]::Parse([string]$Entry.StartedAtUtc)
    if ([Math]::Abs(($current.CreationDate.ToUniversalTime() - $expected.UtcDateTime).TotalSeconds) -gt 1) {
        throw 'PID has been reused; refusing to stop it'
    }
    return $current
}

if ($Action -eq 'Stop') {
    if (-not (Test-Path -LiteralPath $StatePath)) { Write-Output 'No recorded local services.'; return }
    $state = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
    if ($state.Root -ne $Root) { throw 'Process state is for a different project' }
    if ($state.StoppedAtUtc) { Write-Output 'Recorded local services are already stopped.'; return }
    $owned = @($state.Services | ForEach-Object { Assert-OwnedProcess $_ } | Where-Object { $_ })
    foreach ($process in $owned) {
        # Target only this launcher's verified PID and its own watcher/server descendants.
        & taskkill.exe /PID $process.ProcessId /T /F
        if ($LASTEXITCODE -ne 0) { throw 'Could not stop a recorded local process tree' }
    }
    $state | Add-Member -NotePropertyName StoppedAtUtc -NotePropertyValue ([DateTime]::UtcNow.ToString('o')) -Force
    $state | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $StatePath -Encoding UTF8
    Write-Output 'Recorded local development services stopped. Database and logs retained.'
    return
}

$ports = Read-LocalPorts
if ($Action -eq 'Status') {
    if (Test-Path -LiteralPath $StatePath) {
        $state = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
        $state.Services | ForEach-Object { [pscustomobject]@{ Service = $_.Name; ProcessId = $_.ProcessId; Running = [bool](-not $state.StoppedAtUtc -and (Assert-OwnedProcess $_)); Log = $_.Stdout } } | Format-Table -AutoSize
    }
    Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in $ports } | Select-Object LocalAddress, LocalPort, OwningProcess
    return
}

if (Test-Path -LiteralPath $StatePath) {
    $old = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
    if (-not $old.StoppedAtUtc) {
        foreach ($entry in $old.Services) {
            if (Assert-OwnedProcess $entry) { throw 'A recorded service is already running; use Status or Stop first' }
        }
    }
}
$occupied = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in $ports })
if ($occupied.Count) { throw 'A configured port is occupied; no process was stopped or changed' }
$Node = (Get-Command node.exe).Source
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$logs = Join-Path $Root '.local\logs'
New-Item -ItemType Directory -Path $logs -Force | Out-Null
$services = @()
foreach ($name in @('backend', 'frontend')) {
    $stdout = Join-Path $logs "$name-$stamp.stdout.log"
    $stderr = Join-Path $logs "$name-$stamp.stderr.log"
    $process = Start-Process -FilePath $Node -ArgumentList @('"' + $Launcher + '"', $name, '"' + $stdout + '"', '"' + $stderr + '"') -WorkingDirectory $Root -WindowStyle Hidden -PassThru
    $services += [pscustomobject]@{ Name = $name; ProcessId = $process.Id; StartedAtUtc = $process.StartTime.ToUniversalTime().ToString('o'); Stdout = $stdout; Stderr = $stderr }
    [pscustomobject]@{ Root = $Root; Services = $services } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $StatePath -Encoding UTF8
}
$ready = $false
for ($attempt = 0; $attempt -lt 60; $attempt++) {
    foreach ($entry in $services) {
        if (-not (Assert-OwnedProcess $entry)) { throw "Local $($entry.Name) exited. Inspect its retained logs; run Stop to stop any surviving launcher." }
    }
    try {
        $health = Invoke-RestMethod -Uri "http://127.0.0.1:$($ports[0])/api/health" -TimeoutSec 2
        $page = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$($ports[1])/login" -TimeoutSec 2
        if ($page.StatusCode -eq 200 -and $health.status -eq 'ok') { $ready = $true; break }
    } catch { }
    Start-Sleep -Seconds 1
}
if (-not $ready) { throw 'Services did not become healthy. Logs retained; use Status/Stop, do not start duplicates.' }
Write-Output "Frontend: http://127.0.0.1:$($ports[1])/login"
Write-Output "Backend health: http://127.0.0.1:$($ports[0])/api/health"
Write-Output "Logs: $logs"
Write-Output 'Stop with: powershell.exe -NoProfile -File .\scripts\local-dev.ps1 Stop'
