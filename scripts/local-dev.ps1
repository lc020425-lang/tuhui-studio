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

function ConvertTo-NativePathArgument([string]$Path) {
    # All arguments are fixed project file paths, not shell fragments. Reject the
    # characters and trailing separators that could break a quoted Windows argv.
    if ([string]::IsNullOrWhiteSpace($Path) -or $Path -match '["\x00-\x1f]' -or
        $Path.EndsWith('\') -or $Path.EndsWith('/') -or
        -not [IO.Path]::IsPathRooted($Path) -or [IO.Path]::GetFullPath($Path) -ne $Path) {
        throw 'Expected an absolute, safely quotable local file path'
    }
    return '"' + $Path + '"'
}

function Start-LocalServiceProcess {
    param(
        [ValidateSet('backend', 'frontend')][string]$Name,
        [string]$Stdout,
        [string]$Stderr
    )
    $commandLine = @(
        (ConvertTo-NativePathArgument $Node)
        (ConvertTo-NativePathArgument $Launcher)
        $Name
        (ConvertTo-NativePathArgument $Stdout)
        (ConvertTo-NativePathArgument $Stderr)
    ) -join ' '
    try {
        $currentUserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        if (-not $currentUserSid) { throw 'Could not determine the current user SID' }
        # The WMI provider, rather than the terminal/tool host, creates the node
        # launcher. CREATE_BREAKAWAY_FROM_JOB (0x01000000) | CREATE_NO_WINDOW
        # (0x08000000) avoids a terminal-owned job and a visible console. Node owns
        # the log sinks; no PowerShell redirection reader must survive this call.
        $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{
            ShowWindow = [uint16]0
            CreateFlags = [uint32]0x09000000
        } -ErrorAction Stop
        $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine = $commandLine
            CurrentDirectory = $Root
            ProcessStartupInformation = $startup
        } -ErrorAction Stop
    } catch {
        throw "CIM launch of local $Name failed; no shell fallback was attempted. $($_.Exception.Message)"
    }
    if ($null -eq $result -or $null -eq $result.ReturnValue) {
        throw "CIM launch of local $Name failed: missing ReturnValue; no shell fallback was attempted."
    }
    if ($result.ReturnValue -ne 0) {
        throw "CIM launch of local $Name failed (ReturnValue=$($result.ReturnValue)); no shell fallback was attempted."
    }
    [uint32]$processId = 0
    if (-not [uint32]::TryParse([string]$result.ProcessId, [ref]$processId) -or $processId -eq 0) {
        throw "CIM launch of local $Name returned an invalid ProcessId; no shell fallback was attempted."
    }
    try {
        $createdProcess = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $processId" -ErrorAction Stop
        if (-not $createdProcess -or $createdProcess.CreationDate -isnot [DateTime]) {
            throw 'The launcher exited or its creation timestamp is unavailable'
        }
        if ($createdProcess.ProcessId -ne $processId -or $createdProcess.Name -ne 'node.exe' -or
            $createdProcess.CommandLine -cne $commandLine) {
            throw 'The returned PID does not match the requested launcher command'
        }
        $owner = Invoke-CimMethod -InputObject $createdProcess -MethodName GetOwnerSid -ErrorAction Stop
        if ($null -eq $owner -or $null -eq $owner.ReturnValue -or $owner.ReturnValue -ne 0 -or $owner.Sid -ne $currentUserSid) {
            throw 'Could not verify that the launcher belongs to the current user'
        }
        $entry = [pscustomobject]@{
            Name = $Name
            ProcessId = $processId
            StartedAtUtc = $createdProcess.CreationDate.ToUniversalTime().ToString('o')
            Stdout = $Stdout
            Stderr = $Stderr
        }
        # Recheck after the owner lookup, using the same guard as Status/Stop.
        # Do not journal a disappeared or reused PID, even within its tolerance.
        $verified = Assert-OwnedProcess $entry
        if (-not $verified -or $verified.CreationDate -ne $createdProcess.CreationDate -or
            $verified.CommandLine -cne $commandLine) {
            throw 'The launcher identity changed before it could be recorded'
        }
        return $entry
    } catch {
        throw "CIM launch of local $Name (PID $processId) could not be verified. No unverified process was stopped or recorded; inspect retained logs before retrying. $($_.Exception.Message)"
    }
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
$Node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$logs = Join-Path $Root '.local\logs'
New-Item -ItemType Directory -Path $logs -Force | Out-Null
$services = @()
foreach ($name in @('backend', 'frontend')) {
    $stdout = Join-Path $logs "$name-$stamp.stdout.log"
    $stderr = Join-Path $logs "$name-$stamp.stderr.log"
    $services += Start-LocalServiceProcess -Name $name -Stdout $stdout -Stderr $stderr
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
