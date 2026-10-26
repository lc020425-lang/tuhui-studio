#requires -Version 5.1
[CmdletBinding()]
param([string] $EnvironmentFile = 'D:\tuhui\runtime.env')

# Invoke in the shell that will launch the services. This template does not start anything.
& {
    param([string] $ConfigPath)
    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw '环境文件不存在，请指定固定路径' }
    $tuhuiParsed = @{}
    $tuhuiLineNumber = 0
    foreach ($tuhuiLine in (Get-Content -LiteralPath $ConfigPath -Encoding UTF8)) {
        $tuhuiLineNumber += 1
        if ($tuhuiLine -match '^\s*(#|$)') { continue }
        if ($tuhuiLine -notmatch '^\s*(?:export\s+)?(?<name>[A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?<value>.*)$') { throw "环境文件第 $tuhuiLineNumber 行格式无效" }
        $tuhuiKey = $Matches.name
        $tuhuiValue = $Matches.value.Trim()
        if ($tuhuiValue.StartsWith('"')) {
            if ($tuhuiValue -notmatch '^"(?<quoted>[^"]*)"\s*(?:#.*)?$') { throw "环境文件第 $tuhuiLineNumber 行引号格式无效" }
            $tuhuiValue = $Matches.quoted
        } elseif ($tuhuiValue.StartsWith("'")) {
            if ($tuhuiValue -notmatch "^'(?<quoted>[^']*)'\s*(?:#.*)?$") { throw "环境文件第 $tuhuiLineNumber 行引号格式无效" }
            $tuhuiValue = $Matches.quoted
        } else {
            $tuhuiValue = [regex]::Replace($tuhuiValue, '\s+#.*$', '').TrimEnd()
        }
        $tuhuiParsed[$tuhuiKey] = $tuhuiValue
    }
    # Validate the whole file before changing process variables. Values stay literal.
    foreach ($tuhuiEntry in $tuhuiParsed.GetEnumerator()) {
        [Environment]::SetEnvironmentVariable($tuhuiEntry.Key, $tuhuiEntry.Value, [EnvironmentVariableTarget]::Process)
    }
    Write-Host ('已加载 ' + $tuhuiParsed.Count + ' 项环境变量；未启动服务。')
} $EnvironmentFile
