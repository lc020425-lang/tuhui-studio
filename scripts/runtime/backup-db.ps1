#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string] $OutputDirectory,
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_.-]*$')][string] $Container = 'tuhui-e2e-pg',
    [ValidatePattern('^[A-Za-z_][A-Za-z0-9_.-]*$')][string] $Database = 'ai_drawing',
    [ValidatePattern('^[A-Za-z_][A-Za-z0-9_.-]*$')][string] $DatabaseUser = 'postgres',
    [ValidateNotNullOrEmpty()][string] $DockerExecutable = 'docker'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$tuhuiOutput = [System.IO.Path]::GetFullPath($OutputDirectory)
[System.IO.Directory]::CreateDirectory($tuhuiOutput) | Out-Null
$tuhuiName = $Database + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8) + '.dump'
$tuhuiDump = Join-Path $tuhuiOutput $tuhuiName
$tuhuiPartial = $tuhuiDump + '.partial'
$tuhuiDocker = (Get-Command -Name $DockerExecutable -CommandType Application -ErrorAction Stop).Source
$tuhuiProcess = New-Object System.Diagnostics.Process
$tuhuiProcess.StartInfo.FileName = $tuhuiDocker
# Arguments contain only validated identifiers; passwords are never placed on the command line.
$tuhuiProcess.StartInfo.Arguments = "exec $Container pg_dump --username=$DatabaseUser --dbname=$Database --format=custom --no-password"
$tuhuiProcess.StartInfo.UseShellExecute = $false
$tuhuiProcess.StartInfo.CreateNoWindow = $true
$tuhuiProcess.StartInfo.RedirectStandardOutput = $true
$tuhuiProcess.StartInfo.RedirectStandardError = $true
$tuhuiFile = $null
$tuhuiStarted = $false
$tuhuiOwnsPartial = $false
try {
    $tuhuiFile = [System.IO.File]::Open($tuhuiPartial, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    $tuhuiOwnsPartial = $true
    $tuhuiStarted = $tuhuiProcess.Start()
    if (-not $tuhuiStarted) { throw '无法启动 Docker 备份进程' }
    $tuhuiErrorRead = $tuhuiProcess.StandardError.ReadToEndAsync()
    # Copy bytes directly: Windows PowerShell text redirection can corrupt a custom-format dump.
    $tuhuiProcess.StandardOutput.BaseStream.CopyTo($tuhuiFile)
    $tuhuiProcess.WaitForExit()
    $tuhuiErrorText = $tuhuiErrorRead.GetAwaiter().GetResult()
    if ($tuhuiProcess.ExitCode -ne 0) { throw ('pg_dump 失败（退出码 ' + $tuhuiProcess.ExitCode + '）：' + $tuhuiErrorText.Trim()) }
    if ($tuhuiFile.Length -eq 0) { throw 'pg_dump 未输出任何备份内容' }
    $tuhuiFile.Dispose(); $tuhuiFile = $null
    Move-Item -LiteralPath $tuhuiPartial -Destination $tuhuiDump -ErrorAction Stop
    $tuhuiOwnsPartial = $false
    Write-Output $tuhuiDump
} catch {
    if ($tuhuiStarted -and -not $tuhuiProcess.HasExited) { $tuhuiProcess.Kill(); $tuhuiProcess.WaitForExit() }
    if ($null -ne $tuhuiFile) { $tuhuiFile.Dispose(); $tuhuiFile = $null }
    if ($tuhuiOwnsPartial -and (Test-Path -LiteralPath $tuhuiPartial -PathType Leaf)) { Remove-Item -LiteralPath $tuhuiPartial -ErrorAction SilentlyContinue }
    throw
} finally {
    if ($null -ne $tuhuiFile) { $tuhuiFile.Dispose() }
    $tuhuiProcess.Dispose()
}
