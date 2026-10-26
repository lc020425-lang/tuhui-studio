$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$runtimeState = Join-Path $projectRoot '.aiproject\local\pids.json'
if (-not (Test-Path -LiteralPath $runtimeState -PathType Leaf)) { Write-Output 'No local runtime state found.'; exit 0 }
$state = Get-Content -LiteralPath $runtimeState -Raw | ConvertFrom-Json
if ([System.IO.Path]::GetFullPath($state.root) -ne $projectRoot) { throw 'Runtime state belongs to another project.' }
foreach ($entry in $state.processes) {
    $ownedProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $($entry.pid)" -ErrorAction SilentlyContinue
    if (-not $ownedProcess) { continue }
    $commandLine = $ownedProcess.CommandLine.Replace('\', '/')
    $expectedScript = $entry.script.Replace('\', '/')
    if (-not $commandLine.Contains($expectedScript)) { throw "Refusing to stop unrelated process $($entry.pid)." }
    $expectedStart = if ($entry.startedAt -is [DateTime]) { $entry.startedAt.ToUniversalTime() } else { [DateTimeOffset]::Parse($entry.startedAt).UtcDateTime }
    if ([Math]::Abs(($ownedProcess.CreationDate.ToUniversalTime() - $expectedStart).TotalSeconds) -gt 10) { throw "Process $($entry.pid) has been reused; refusing to stop it." }
    & taskkill.exe /PID ([string]$entry.pid) /T /F | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Could not stop local process $($entry.pid)." }
    Write-Output "Stopped local $($entry.name)."
}
Write-Output 'Local application stopped. Database, Redis and Agent data are retained.'

