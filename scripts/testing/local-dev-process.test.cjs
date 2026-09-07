'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const source = fs.readFileSync(path.resolve(__dirname, '../local-dev.ps1'), 'utf8').replace(/^\uFEFF/, '');
const root = 'C:\\isolated fixtures\\drawing & 50% (测试)';
const nodePath = 'C:\\Program Files\\nodejs\\node.exe';
const launcher = root + '\\scripts\\local-dev-service.cjs';
const created = '2026-01-02T03:04:05.1234560Z';
const stdout = name => root + '\\.local\\logs\\' + name + '-20260907-120000.stdout.log';
const stderr = name => root + '\\.local\\logs\\' + name + '-20260907-120000.stderr.log';
const commandLine = name => `"${nodePath}" "${launcher}" ${name} "${stdout(name)}" "${stderr(name)}"`;

// Run the real PowerShell control flow with an in-memory filesystem and faked
// process/network boundaries. Never execute local-dev.ps1 against the real host.
// Parsing with a virtual filename also exercises paths with spaces/metacharacters
// without creating fixture files, reading .env, or launching any Node service.
const harness = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
$s = $inputData.scenario
$root = $inputData.root
$launcher = $root + '\scripts\local-dev-service.cjs'
$statePath = $root + '\.local\dev-processes.json'
$calls = New-Object 'System.Collections.Generic.List[object]'
$states = New-Object 'System.Collections.Generic.List[object]'
$processes = @{}
$queries = 0
$creates = 0
$currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseInput($inputData.source, $root + '\scripts\local-dev.ps1', [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
# Fail closed if the production script acquires a new command boundary: every
# process, filesystem and network operation below must remain a fake.
$allowed = @('Read-LocalPorts','Assert-OwnedProcess','Start-LocalServiceProcess','ConvertTo-NativePathArgument','Join-Path','Get-Content','Get-CimInstance','New-CimInstance','Invoke-CimMethod','Write-Output','Test-Path','ConvertFrom-Json','ForEach-Object','Where-Object','taskkill.exe','Add-Member','ConvertTo-Json','Set-Content','Get-NetTCPConnection','Select-Object','Format-Table','Get-Command','Get-Date','New-Item','Out-Null','Start-Process','Invoke-RestMethod','Invoke-WebRequest','Start-Sleep')
foreach ($command in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.CommandAst] }, $true)) {
    if ($command.GetCommandName() -notin $allowed) { throw ('Unfaked command: ' + $command.Extent.Text) }
}
function Get-Content {
    param($LiteralPath, [switch]$Raw)
    if ($LiteralPath -eq ($script:root + '\backend\.env')) { return @('BACKEND_HOST=127.0.0.1','PORT=3100') }
    if ($LiteralPath -eq ($script:root + '\frontend\.env.local')) { return @('VITE_HOST=127.0.0.1','FRONTEND_PORT=5100') }
    if ($LiteralPath -eq $script:statePath -and $script:s.initialState) { return ($script:s.initialState | ConvertTo-Json -Depth 8) }
    throw 'Unexpected filesystem read'
}
function Test-Path { param($LiteralPath) if ($LiteralPath -ne $script:statePath) { throw 'Unexpected path check' }; return [bool]$script:s.initialState }
function New-Item { param($ItemType,$Path,[switch]$Force) if ($Path -ne ($script:root + '\.local\logs')) { throw 'Unexpected directory creation' } }
function Set-Content {
    param([Parameter(ValueFromPipeline=$true)]$Value,$LiteralPath,$Encoding)
    process { if ($LiteralPath -ne $script:statePath) { throw 'Unexpected filesystem write' }; $script:states.Add(($Value | ConvertFrom-Json)) }
}
function Get-Command { param($Name,$CommandType) if ($Name -ne 'node.exe') { throw 'Unexpected executable lookup' }; if ($script:s.nodePaths) { foreach ($candidate in $script:s.nodePaths) { [pscustomobject]@{ Source = $candidate } }; return }; $p = $script:inputData.nodePath; if ($script:s.nodePath) { $p = $script:s.nodePath }; return [pscustomobject]@{ Source = $p } }
function Get-Date { param($Format) if ($Format -ne 'yyyyMMdd-HHmmss') { throw 'Unexpected date format' }; return '20260907-120000' }
function Get-NetTCPConnection { param($State,$ErrorAction) if ($script:s.occupiedPort) { return [pscustomobject]@{ LocalAddress='127.0.0.1'; LocalPort=3100; OwningProcess=9999 } } }
function Invoke-RestMethod { param($Uri,$TimeoutSec) if ($Uri -ne 'http://127.0.0.1:3100/api/health') { throw 'Unexpected health URL' }; return [pscustomobject]@{ status='ok' } }
function Invoke-WebRequest { param($Uri,$TimeoutSec,[switch]$UseBasicParsing) if ($Uri -ne 'http://127.0.0.1:5100/login') { throw 'Unexpected frontend URL' }; return [pscustomobject]@{ StatusCode=200 } }
function Start-Sleep { param($Seconds) throw 'Unexpected readiness retry in isolated test' }
function taskkill.exe { $script:calls.Add(@{ method='taskkill'; arguments=@($args) }); $global:LASTEXITCODE=0 }
function New-CimInstance {
    param($ClassName,[switch]$ClientOnly,$Property,$ErrorAction)
    $script:calls.Add(@{ method='startup'; class=$ClassName; clientOnly=[bool]$ClientOnly; properties=$Property; showWindowType=$Property.ShowWindow.GetType().Name; createFlagsType=$Property.CreateFlags.GetType().Name })
    if ($script:s.startupThrows) { throw 'synthetic startup failure' }
    return [pscustomobject]$Property
}
function Add-FakeProcess($Id, $CommandLine) {
    $name='node.exe'; if ($script:s.wrongProcessName) { $name='unrelated.exe' }
    if ($script:s.wrongCommandLine) { $CommandLine='unrelated command line' }
    $date=[datetime]::Parse($script:inputData.created).ToUniversalTime()
    if ($script:s.missingCreationDate) { $date=$null }
    $script:processes[[string]$Id]=[pscustomobject]@{ ProcessId=$Id; Name=$name; CommandLine=$CommandLine; CreationDate=$date }
}
function Start-Process {
    param($FilePath,$ArgumentList,$WorkingDirectory,$WindowStyle,[switch]$PassThru,$RedirectStandardOutput,$RedirectStandardError)
    $script:creates++
    $script:calls.Add(@{ method='Start-Process'; arguments=$PSBoundParameters })
    $id=7200+$script:creates
    Add-FakeProcess $id ('"' + $FilePath + '" ' + ($ArgumentList -join ' '))
    return [pscustomobject]@{ Id=$id; StartTime=[datetime]::Parse($script:inputData.created) }
}
function Invoke-CimMethod {
    param($ClassName,$MethodName,$Arguments,$InputObject,$ErrorAction)
    if ($MethodName -eq 'Create') {
        $script:creates++
        $script:calls.Add(@{ method='Create'; class=$ClassName; arguments=$Arguments; errorAction=$ErrorAction })
        if ($script:s.createThrows) { throw 'synthetic native failure' }
        $result=[pscustomobject]@{ ReturnValue=[uint32]0; ProcessId=[uint32](7200+$script:creates) }
        if ($script:s.PSObject.Properties['nativeResult'] -and (-not $script:s.failSecond -or $script:creates -eq 2)) { $result=$script:s.nativeResult }
        if ($null -ne $result -and $result.ProcessId) { Add-FakeProcess $result.ProcessId $Arguments.CommandLine }
        return $result
    }
    if ($MethodName -eq 'GetOwnerSid') {
        $script:calls.Add(@{ method='GetOwnerSid'; processId=$InputObject.ProcessId })
        if ($script:s.ownerThrows) { throw 'synthetic owner failure' }
        if ($script:s.PSObject.Properties['ownerResult']) {
            $owner=$script:s.ownerResult
            if ($owner -and $owner.Sid -eq '<current-user>') { $owner.Sid=$script:currentSid }
            return $owner
        }
        return [pscustomobject]@{ ReturnValue=[uint32]0; Sid=$script:currentSid }
    }
    throw 'Unexpected native method'
}
function Get-CimInstance {
    param($ClassName,$Filter,$ErrorAction)
    if ($ClassName -ne 'Win32_Process' -or $Filter -notmatch '^ProcessId = (\d+)$') { throw 'Unexpected process query' }
    $script:queries++
    $id=$matches[1]
    $script:calls.Add(@{ method='query'; filter=$Filter })
    if ($script:s.queryThrows) { throw 'synthetic query failure' }
    if ($script:s.missingProcess) { return $null }
    if ($script:s.initialState) {
        $entry=$script:s.initialState.Services | Where-Object { [string]$_.ProcessId -eq $id } | Select-Object -First 1
        if ($entry) { Add-FakeProcess $entry.ProcessId ('"node.exe" "' + $script:launcher + '" ' + $entry.Name) }
    }
    $p=$script:processes[$id]
    # CIM queries produce independent snapshots, not a shared mutable process.
    if ($p) { $p=$p.PSObject.Copy() }
    if ($script:s.reusedPid -and $p) { $p.CreationDate=[datetime]::Parse('2026-01-03T00:00:00Z').ToUniversalTime() }
    if ($script:s.wrongObservedPid -and $p) { $p.ProcessId=9999 }
    if ($script:s.badSecondStopEntry -and $id -eq '7202') { $p.CommandLine='unrelated second process' }
    if ($script:queries -eq 2 -and $script:s.verificationGap) {
        switch ($script:s.verificationGap) {
            'exit' { return $null }
            'reuse' { $p.CreationDate=$p.CreationDate.AddMilliseconds(500) }
            'command' { $p.CommandLine=$p.CommandLine + ' unexpected-argument' }
        }
    }
    return $p
}
$errorMessage=$null
try {
    if ($s.invalidService) {
        foreach ($definition in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $false)) { . ([scriptblock]::Create($definition.Extent.Text)) }
        $Root=$inputData.root; $Launcher=$launcher; $Node=$inputData.nodePath
        Start-LocalServiceProcess -Name $s.invalidService -Stdout ($Root+'\.local\logs\out.log') -Stderr ($Root+'\.local\logs\err.log') | Out-Null
    } else {
        $action='Start'; if ($s.action) { $action=$s.action }
        & ($ast.GetScriptBlock()) -Action $action | Out-Null
    }
} catch { $errorMessage=$_.Exception.Message }
[pscustomobject]@{ error=$errorMessage; calls=@($calls.ToArray()); states=@($states.ToArray()) } | ConvertTo-Json -Depth 15 -Compress
`;

function run(scenario = {}) {
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(harness, 'utf16le').toString('base64')], {
    input: JSON.stringify({ source, scenario, root, nodePath, created }),
    encoding: 'utf8', timeout: 20000, windowsHide: true, maxBuffer: 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim());
}
const windowsTest = (name, fn) => test(name, { skip: process.platform !== 'win32' }, fn);
const callsFor = (result, method) => result.calls.filter(call => call.method === method);
function assertNoFallback(result) {
  assert.equal(callsFor(result, 'Start-Process').length, 0, 'must not attach services to the tool host or fall back to a shell');
  assert.equal(callsFor(result, 'taskkill').length, 0, 'failed launch must never kill an unverified process');
}
const recorded = name => ({ Name: name, ProcessId: name === 'backend' ? 7201 : 7202, StartedAtUtc: created, Stdout: stdout(name), Stderr: stderr(name) });

windowsTest('launches hidden breakaway processes through native CIM, not the tool-host child tree', () => {
  const result = run();
  assert.equal(result.error, null);
  assertNoFallback(result);
  const startup = callsFor(result, 'startup');
  assert.equal(startup.length, 2);
  for (const call of startup) {
    assert.equal(call.class, 'Win32_ProcessStartup');
    assert.equal(call.clientOnly, true);
    assert.deepEqual(call.properties, { ShowWindow: 0, CreateFlags: 0x09000000 });
    assert.equal(call.showWindowType, 'UInt16');
    assert.equal(call.createFlagsType, 'UInt32');
  }
  assert.deepEqual(callsFor(result, 'Create').map(call => call.class), ['Win32_Process', 'Win32_Process']);
  assert.deepEqual(callsFor(result, 'Create').map(call => call.errorAction), ['Stop', 'Stop']);
});

windowsTest('passes only quoted fixed paths and a service enum, retaining process-owned logs without redirection', () => {
  const result = run();
  assert.equal(result.error, null);
  const launches = callsFor(result, 'Create');
  assert.equal(launches.length, 2);
  for (const [index, call] of launches.entries()) {
    const name = ['backend', 'frontend'][index];
    assert.deepEqual(Object.keys(call.arguments).sort(), ['CommandLine', 'CurrentDirectory', 'ProcessStartupInformation']);
    assert.equal(call.arguments.CommandLine, commandLine(name));
    assert.equal(call.arguments.CurrentDirectory, root);
  }
  assert.doesNotMatch(source, /-RedirectStandard(?:Input|Output|Error)\b/i);
});

windowsTest('records current-user-owned PID and actual creation timestamp in the existing incremental state schema', () => {
  const result = run();
  assert.equal(result.error, null);
  assert.deepEqual(callsFor(result, 'GetOwnerSid').map(call => call.processId), [7201, 7202]);
  assert.deepEqual(result.states, [
    { Root: root, Services: [recorded('backend')] },
    { Root: root, Services: [recorded('backend'), recorded('frontend')] },
  ]);
});

for (const [name, scenario] of [
  ['startup construction error', { startupThrows: true }],
  ['native invocation error', { createThrows: true }],
  ['nonzero ReturnValue', { nativeResult: { ReturnValue: 2, ProcessId: 7201 } }],
  ['missing native result', { nativeResult: null }],
  ['missing ReturnValue', { nativeResult: { ProcessId: 7201 } }],
  ['null ReturnValue', { nativeResult: { ReturnValue: null, ProcessId: 7201 } }],
  ['zero PID', { nativeResult: { ReturnValue: 0, ProcessId: 0 } }],
  ['missing PID', { nativeResult: { ReturnValue: 0 } }],
  ['nonnumeric PID', { nativeResult: { ReturnValue: 0, ProcessId: '7201 OR 1=1' } }],
  ['out-of-range PID', { nativeResult: { ReturnValue: 0, ProcessId: 4294967296 } }],
]) {
  windowsTest('fails closed without state or fallback after ' + name, () => {
    const result = run(scenario);
    assert.match(result.error || '', /CIM.*launch|native.*launch/i);
    assertNoFallback(result);
    assert.equal(callsFor(result, 'query').length, 0);
    assert.equal(result.states.length, 0);
    assert.ok(callsFor(result, 'Create').length <= 1);
  });
}

for (const [name, scenario] of [
  ['query failure', { queryThrows: true }],
  ['process exits before verification', { missingProcess: true }],
  ['creation timestamp missing', { missingCreationDate: true }],
  ['wrong executable', { wrongProcessName: true }],
  ['wrong observed PID', { wrongObservedPid: true }],
  ['wrong command line', { wrongCommandLine: true }],
  ['different user SID', { ownerResult: { ReturnValue: 0, Sid: 'S-1-0-0' } }],
  ['owner lookup denied', { ownerResult: { ReturnValue: 2, Sid: '<current-user>' } }],
  ['owner lookup throws', { ownerThrows: true }],
  ['missing owner result', { ownerResult: null }],
  ['missing owner ReturnValue', { ownerResult: { Sid: '<current-user>' } }],
  ['null owner ReturnValue', { ownerResult: { ReturnValue: null, Sid: '<current-user>' } }],
  ['missing owner SID', { ownerResult: { ReturnValue: 0 } }],
]) {
  windowsTest('does not claim or stop an unverified process: ' + name, () => {
    const result = run(scenario);
    assert.match(result.error || '', /CIM.*launch.*7201/i);
    assertNoFallback(result);
    assert.equal(result.states.length, 0);
    assert.equal(callsFor(result, 'Create').length, 1);
  });
}

windowsTest('retains the first verified state when the second native launch fails', () => {
  const result = run({ failSecond: true, nativeResult: { ReturnValue: 8, ProcessId: 0 } });
  assert.match(result.error || '', /frontend.*ReturnValue.*8/);
  assert.deepEqual(result.states, [{ Root: root, Services: [recorded('backend')] }]);
  assertNoFallback(result);
});

windowsTest('rejects an invalid service before creating a native process', () => {
  const result = run({ invalidService: 'backend --eval=unexpected' });
  assert.match(result.error || '', /ValidateSet|validation|validate argument/i);
  assert.equal(callsFor(result, 'Create').length, 0);
  assertNoFallback(result);
});

for (const value of ['C:\\node" --eval=unexpected.exe', 'C:\\node\n.exe', 'C:\\trailing\\', 'node.exe']) {
  windowsTest('rejects a path that cannot be a safely quoted fixed file: ' + JSON.stringify(value), () => {
    const result = run({ nodePath: value });
    assert.match(result.error || '', /path/i);
    assert.equal(callsFor(result, 'Create').length, 0);
    assert.equal(result.states.length, 0);
    assertNoFallback(result);
  });
}

windowsTest('occupied configured ports block all launch and stop operations', () => {
  const result = run({ occupiedPort: true });
  assert.match(result.error || '', /configured port is occupied/);
  assert.equal(callsFor(result, 'Create').length, 0);
  assert.equal(result.states.length, 0);
  assertNoFallback(result);
});

windowsTest('already recorded live services still block duplicate launches', () => {
  const result = run({ initialState: { Root: root, Services: [recorded('backend')] } });
  assert.match(result.error || '', /already running/);
  assert.equal(callsFor(result, 'Create').length, 0);
  assertNoFallback(result);
});

windowsTest('Stop targets only the verified PID trees and preserves logs and original state', () => {
  const initialState = { Root: root, Services: [recorded('backend'), recorded('frontend')] };
  const result = run({ action: 'Stop', initialState });
  assert.equal(result.error, null);
  assert.deepEqual(callsFor(result, 'taskkill').map(call => call.arguments), [
    ['/PID', 7201, '/T', '/F'], ['/PID', 7202, '/T', '/F'],
  ]);
  assert.equal(callsFor(result, 'Create').length, 0);
  assert.equal(result.states.length, 1);
  assert.deepEqual(result.states[0].Services, initialState.Services);
  assert.equal(result.states[0].Root, root);
  assert.ok(Number.isFinite(Date.parse(result.states[0].StoppedAtUtc)));
});

for (const [name, extra, message] of [
  ['reused PID', { reusedPid: true }, /PID has been reused/],
  ['another executable', { wrongProcessName: true }, /PID belongs to another process/],
  ['another launcher', { wrongCommandLine: true }, /PID belongs to another process/],
]) {
  windowsTest('Stop still refuses ' + name + ' without touching any process tree', () => {
    const result = run({ action: 'Stop', initialState: { Root: root, Services: [recorded('backend')] }, ...extra });
    assert.match(result.error || '', message);
    assertNoFallback(result);
    assert.equal(result.states.length, 0);
  });
}

windowsTest('Stop refuses state from another project without querying or stopping a process', () => {
  const result = run({ action: 'Stop', initialState: { Root: 'C:\\another project', Services: [recorded('backend')] } });
  assert.match(result.error || '', /different project/);
  assertNoFallback(result);
  assert.equal(callsFor(result, 'query').length, 0);
  assert.equal(result.states.length, 0);
});

for (const verificationGap of ['exit', 'reuse', 'command']) {
  windowsTest('does not journal a PID that changes after the owner lookup: ' + verificationGap, () => {
    const result = run({ verificationGap });
    assert.match(result.error || '', /CIM.*launch.*7201/i);
    assert.equal(callsFor(result, 'GetOwnerSid').length, 1);
    assert.equal(result.states.length, 0);
    assert.equal(callsFor(result, 'Create').length, 1);
    assertNoFallback(result);
  });
}

windowsTest('Stop verifies every recorded entry before killing even the first owned tree', () => {
  const result = run({ action: 'Stop', initialState: { Root: root, Services: [recorded('backend'), recorded('frontend')] }, badSecondStopEntry: true });
  assert.match(result.error || '', /PID belongs to another process/);
  assertNoFallback(result);
  assert.equal(result.states.length, 0);
});

windowsTest('uses the first executable when Windows PATH contains multiple Node installations', () => {
  const result = run({ nodePaths: [nodePath, 'D:\\Tool Cache\\node.exe'] });
  assert.equal(result.error, null);
  assert.deepEqual(callsFor(result, 'Create').map(call => call.arguments.CommandLine), ['backend', 'frontend'].map(commandLine));
});
