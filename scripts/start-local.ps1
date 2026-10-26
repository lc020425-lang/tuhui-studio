param([switch]$Status)
$ErrorActionPreference = 'Stop'
$runtimeScript = Join-Path $PSScriptRoot 'local-runtime.cjs'
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
$command = if ($Status) { 'status' } else { 'start' }
& $nodePath $runtimeScript $command
exit $LASTEXITCODE
