import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');
const powershell = path.join(process.env.SystemRoot || process.env.WINDIR || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
let directory: string;
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
function ps(command: string) {
  return execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], { cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
}
const loader = path.join(root, 'scripts/runtime/load-environment.example.ps1');
const backup = path.join(root, 'scripts/runtime/backup-db.ps1');

describe.skipIf(process.platform !== 'win32')('runtime scripts with isolated fixtures', () => {
  beforeEach(() => { directory = mkdtempSync(path.join(os.tmpdir(), 'tuhui-runtime-script-test-')); });
  afterEach(() => {
    const resolved = realpathSync(directory);
    if (path.dirname(resolved).toLowerCase() !== realpathSync(os.tmpdir()).toLowerCase() || !path.basename(resolved).startsWith('tuhui-runtime-script-test-')) throw new Error('Unexpected test cleanup path');
    rmSync(resolved, { recursive: true });
  });
  it('parses both PowerShell sources without executing operational commands', () => {
    for (const file of [loader, backup]) {
      const result = ps('$tokens = $null; $errors = $null; [System.Management.Automation.Language.Parser]::ParseFile(' + quote(file) + ', [ref]$tokens, [ref]$errors) | Out-Null; if ($errors.Count) { throw ($errors | Out-String) }; Write-Output "syntax-ok"');
      expect(result).toContain('syntax-ok');
    }
  });
  it('loads literal fixture values without expansion or a hard-coded PORT', () => {
    const fixture = path.join(directory, 'fake-settings.txt');
    writeFileSync(fixture, "# fixture only\nPORT=43210\nexport TUHUI_TEST_LITERAL=\"$(throw wrong) # keep\"\nTUHUI_TEST_EMPTY=\nTUHUI_TEST_URL=http://localhost/path # comment\n");
    const result = ps('. ' + quote(loader) + ' -EnvironmentFile ' + quote(fixture) + '; [ordered]@{ port=$env:PORT; literal=$env:TUHUI_TEST_LITERAL; empty=[string]$env:TUHUI_TEST_EMPTY; url=$env:TUHUI_TEST_URL } | ConvertTo-Json -Compress');
    expect(JSON.parse(result.trim().split(/\r?\n/).at(-1)!)).toEqual({ port: '43210', literal: '$(throw wrong) # keep', empty: '', url: 'http://localhost/path' });
  });
  it('rejects malformed settings without partially changing the process environment', () => {
    const fixture = path.join(directory, 'fake-invalid-settings.txt'); writeFileSync(fixture, "TUHUI_TEST_FLAG=new\ninvalid line\n");
    const result = ps('$env:TUHUI_TEST_FLAG="before"; try { . ' + quote(loader) + ' -EnvironmentFile ' + quote(fixture) + '; throw "unexpected success" } catch { Write-Output $env:TUHUI_TEST_FLAG }');
    expect(result.trim()).toBe('before');
  });
  it('exports an intact binary dump using a fake Docker process', () => {
    // Node runs the local file named exec, so no Docker daemon or database is contacted.
    writeFileSync(path.join(directory, 'exec'), "const fs=require('node:fs');fs.writeFileSync('arguments.json',JSON.stringify(process.argv.slice(2)));process.stdout.write(Buffer.from([80,71,68,77,80,0,255,128,10]));");
    const output = path.join(directory, 'backup files');
    ps('& ' + quote(backup) + ' -OutputDirectory ' + quote(output) + ' -DockerExecutable ' + quote(process.execPath));
    const files = readdirSync(output); expect(files).toHaveLength(1); expect(files[0]).toMatch(/^ai_drawing-\d{8}-\d{6}-[a-f0-9]+\.dump$/);
    expect([...readFileSync(path.join(output, files[0]))]).toEqual([80, 71, 68, 77, 80, 0, 255, 128, 10]);
    expect(JSON.parse(readFileSync(path.join(directory, 'arguments.json'), 'utf8'))).toEqual(['tuhui-e2e-pg', 'pg_dump', '--username=postgres', '--dbname=ai_drawing', '--format=custom', '--no-password']);
  });
  it('removes only its incomplete output after a fake pg_dump failure', () => {
    writeFileSync(path.join(directory, 'exec'), "process.stdout.write('partial');process.stderr.write('fixture failure');process.exitCode=7;");
    const output = path.join(directory, 'backups');
    expect(() => ps('& ' + quote(backup) + ' -OutputDirectory ' + quote(output) + ' -DockerExecutable ' + quote(process.execPath))).toThrow();
    expect(readdirSync(output)).toEqual([]);
  });
});
