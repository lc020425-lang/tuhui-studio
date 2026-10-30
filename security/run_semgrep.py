#!/usr/bin/env python3
"""Run a pinned CE scanner with integrity-checked, temporary upstream rules."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parent.parent


class ScanFailure(RuntimeError):
    pass


def verified_archive(data: bytes, expected_sha256: str, destination: Path) -> None:
    if hashlib.sha256(data).hexdigest() != expected_sha256:
        raise ScanFailure('Upstream rule archive SHA-256 mismatch; refusing to extract or scan')
    destination.write_bytes(data)


def safe_extract(archive: Path, destination: Path) -> None:
    with tarfile.open(archive) as source:
        members = source.getmembers()
        if len(members) > 20000 or sum(member.size for member in members) > 100 * 1024 * 1024:
            raise ScanFailure('Upstream rule archive exceeds safety limits')
        for member in members:
            parts = PurePosixPath(member.name)
            if (parts.is_absolute() or PureWindowsPath(member.name).drive
                    or '\\' in member.name or '..' in parts.parts or member.issym()
                    or member.islnk() or not (member.isfile() or member.isdir())):
                raise ScanFailure('Unsafe member in upstream rule archive')
        source.extractall(destination, filter='data')


def assess_report(report_path: Path, returncode: int) -> dict:
    if returncode not in (0, 1):
        raise ScanFailure(f'Semgrep failed with exit code {returncode}; see scan.log')
    try:
        report = json.loads(report_path.read_text())
    except (OSError, ValueError) as error:
        raise ScanFailure('Semgrep JSON report is missing or invalid') from error
    if not isinstance(report, dict):
        raise ScanFailure('Semgrep JSON report must be an object')
    results, errors, paths = report.get('results'), report.get('errors'), report.get('paths')
    if not isinstance(results, list) or not isinstance(errors, list) or not isinstance(paths, dict):
        raise ScanFailure('Semgrep report is missing results, errors or paths')
    scanned = paths.get('scanned')
    if not isinstance(scanned, list) or not scanned or not all(isinstance(path, str) for path in scanned):
        raise ScanFailure('Semgrep did not scan any source files')
    if errors or report.get('skipped_rules'):
        raise ScanFailure('Semgrep reported scan errors or skipped rules; see semgrep.json')
    for result in results:
        if (not isinstance(result, dict) or not isinstance(result.get('check_id'), str)
                or not result['check_id'] or not isinstance(result.get('path'), str) or not result['path']
                or not isinstance(result.get('start'), dict) or not isinstance(result.get('end'), dict)
                or type(result['start'].get('line')) is not int or type(result['end'].get('line')) is not int
                or result['start']['line'] < 1 or result['end']['line'] < result['start']['line']):
            raise ScanFailure('Semgrep returned malformed findings')
    if returncode == 1 and not results:
        raise ScanFailure('Semgrep returned findings status without any findings')
    return {'blocked': bool(results), 'findings': len(results), 'scanned_files': len(scanned)}


def canonical_rule_id(value: str, selected_namespace: str | None = None) -> str:
    # 只剥离调用者明确绑定的本次规则目录前缀，默认不进行任何剥离。
    if (selected_namespace and re.fullmatch(
            r'.*\btuhui-semgrep-[a-z0-9_]{8}\.selected\.', selected_namespace)
            and value.startswith(selected_namespace)):
        suffix = value[len(selected_namespace):]
        if re.fullmatch(r'(?:javascript|typescript|python)\.[A-Za-z0-9_.-]+', suffix):
            return suffix
    return value


def reviewed_findings(report_path: Path, reviews_path: Path, root: Path, rules_commit: str,
                      selected_namespace: str | None = None) -> dict:
    try:
        document = json.loads(reviews_path.read_text())
    except (OSError, ValueError) as error:
        raise ScanFailure('Reviewed finding manifest is missing or invalid') from error
    if (not isinstance(document, dict) or document.get('rules_commit') != rules_commit
            or not isinstance(document.get('findings'), list)):
        raise ScanFailure('Reviewed findings must match the pinned rule commit')
    entries = {}
    sha256_pattern = re.compile(r'^[0-9a-f]{64}$')

    def valid_path(value):
        return (isinstance(value, str) and bool(value) and not PurePosixPath(value).is_absolute()
                and not PureWindowsPath(value).drive and '\\' not in value
                and '..' not in PurePosixPath(value).parts and not any(char in value for char in '*?['))

    def unchanged(name, digest):
        candidate = root / name
        try:
            if not candidate.resolve().is_relative_to(root.resolve()) or candidate.is_symlink():
                return False
            # Git checkouts may use CRLF or LF; bind all source content while
            # treating the two equivalent text line endings consistently.
            return hashlib.sha256(candidate.read_bytes().replace(b'\r\n', b'\n')).hexdigest() == digest
        except OSError:
            return False

    for entry in document['findings']:
        if (not isinstance(entry, dict) or not isinstance(entry.get('rule_id'), str)
                or not re.fullmatch(r'[A-Za-z0-9_.-]+', entry['rule_id'])
                or not valid_path(entry.get('path'))
                or type(entry.get('start_line')) is not int or type(entry.get('end_line')) is not int
                or entry['start_line'] < 1 or entry['end_line'] < entry['start_line']
                or not isinstance(entry.get('reason'), str) or not entry['reason'].strip()
                or not isinstance(entry.get('source_sha256'), str)
                or not sha256_pattern.fullmatch(entry['source_sha256'])
                or not isinstance(entry.get('guards', []), list)):
            raise ScanFailure('Reviewed findings require an exact rule, path, location, reason and source SHA-256')
        for guard in entry.get('guards', []):
            if (not isinstance(guard, dict) or not valid_path(guard.get('path'))
                    or not isinstance(guard.get('sha256'), str) or not sha256_pattern.fullmatch(guard['sha256'])):
                raise ScanFailure('Invalid reviewed finding guard fingerprint')
        key = (entry['rule_id'], entry['path'], entry['start_line'], entry['end_line'])
        if key in entries:
            raise ScanFailure('Duplicate reviewed finding location')
        entries[key] = entry

    report = json.loads(report_path.read_text())
    accepted, unreviewed, seen = [], [], set()
    for finding in report['results']:
        key = (canonical_rule_id(finding['check_id'], selected_namespace), finding['path'],
               finding['start']['line'], finding['end']['line'])
        seen.add(key)
        entry = entries.get(key)
        if (entry and unchanged(entry['path'], entry['source_sha256'])
                and all(unchanged(guard['path'], guard['sha256']) for guard in entry.get('guards', []))):
            accepted.append({'rule_id': key[0], 'path': key[1], 'line': key[2], 'reason': entry['reason']})
        else:
            unreviewed.append({'rule_id': key[0], 'path': key[1], 'line': key[2]})
    # 陈旧记录仅供清理，不能覆盖新的定位或内容，也不单独阻断已修复的 finding。
    stale = [{'rule_id': key[0], 'path': key[1], 'start_line': key[2], 'end_line': key[3],
              'reason': 'source_missing' if not (root / key[1]).is_file() else 'finding_not_reported'}
             for key in entries.keys() - seen]
    assessment = {'blocked': bool(unreviewed), 'findings': len(report['results']),
                  'reviewed_findings': len(accepted), 'unreviewed_findings': len(unreviewed)}
    (report_path.parent / 'review.json').write_text(json.dumps(
        {**assessment, 'reviewed': accepted, 'unreviewed': unreviewed,
         'stale_reviews': sorted(stale, key=lambda item: (item['path'], item['start_line'], item['rule_id']))},
        ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return assessment


class ArchiveRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        # 固定 codeload 归档无需重定向；在发出下一跳请求前拒绝所有跳转。
        raise ScanFailure('Upstream rule archive redirects are not allowed')


def prepare_rules(lock: dict, temporary: Path, archive_path: Path | None) -> Path:
    commit = lock.get('rules_commit')
    if (lock.get('rules_repository') != 'semgrep/semgrep-rules'
            or not isinstance(commit, str) or not re.fullmatch(r'[0-9a-f]{40}', commit)
            or not isinstance(lock.get('archive_sha256'), str)
            or not re.fullmatch(r'[0-9a-f]{64}', lock['archive_sha256'])):
        raise ScanFailure('Invalid pinned upstream rule repository, commit or SHA-256')
    expected_url = f'https://codeload.github.com/semgrep/semgrep-rules/tar.gz/{commit}'
    if lock.get('archive_url') != expected_url:
        raise ScanFailure('Rule archive URL must use the trusted HTTPS host and pinned commit')
    archive = temporary / 'upstream.tar.gz'
    limit = 16 * 1024 * 1024
    if archive_path:
        with archive_path.open('rb') as source:
            data = source.read(limit + 1)
    else:
        request = urllib.request.Request(expected_url, headers={'User-Agent': 'TUHUI-security-check'})
        opener = urllib.request.build_opener(ArchiveRedirectHandler())
        with opener.open(request, timeout=60) as response:
            if response.status != 200 or response.geturl() != expected_url:
                raise ScanFailure('Unexpected upstream rule archive response')
            data = response.read(limit + 1)
    if len(data) > limit:
        raise ScanFailure('Upstream rule archive exceeds download safety limit')
    verified_archive(data, lock['archive_sha256'], archive)
    safe_extract(archive, temporary / 'upstream')
    upstream = temporary / 'upstream' / ('semgrep-rules-' + lock['rules_commit'])
    selected = temporary / 'selected'
    selected.mkdir()
    # Rules are used internally, never vendored into this repository or reports.
    shutil.copy2(upstream / 'LICENSE', selected / 'LICENSE')
    files = []
    for language in lock['languages']:
        for source in (upstream / language).rglob('*'):
            if source.suffix in ('.yaml', '.yml') and 'security' in source.relative_to(upstream).parts:
                files.append(source)
    if len(files) != lock['config_files']:
        raise ScanFailure(f'Expected {lock["config_files"]} upstream configs, found {len(files)}')
    # The parser is a dependency of the pinned scanner, not an additional tool.
    from ruamel.yaml import YAML
    yaml = YAML(typ='safe')
    rule_count = 0
    for source in sorted(files):
        document = yaml.load(source.read_text())
        if not isinstance(document, dict) or not isinstance(document.get('rules'), list):
            raise ScanFailure('Unexpected upstream rule format')
        rule_count += len(document['rules'])
        target = selected / source.relative_to(upstream)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
    if rule_count != lock['rules']:
        raise ScanFailure(f'Expected {lock["rules"]} upstream rules, found {rule_count}')
    return selected


def run_scan(binary: str, rules: Path, cwd: Path, output: Path) -> tuple[int, Path]:
    output.mkdir(parents=True, exist_ok=True)
    report = output / 'semgrep.json'
    # Never allow an old report to stand in for a failed current invocation.
    for name in ('semgrep.json', 'semgrep.sarif', 'scan.log'):
        (output / name).unlink(missing_ok=True)
    command = [binary, 'scan', '--config', str(rules), '--oss-only', '--error', '--strict',
               '--metrics=off', '--disable-version-check', '--disable-nosem', '--no-git-ignore',
               '--project-root', str(cwd), '--timeout=30', '--jobs=2',
               '--json-output', str(report), '--sarif-output', str(output / 'semgrep.sarif'), '.']
    environment = dict(os.environ)
    environment.pop('SEMGREP_APP_TOKEN', None)
    environment['SEMGREP_SEND_METRICS'] = 'off'
    environment['SEMGREP_ENABLE_VERSION_CHECK'] = '0'
    try:
        result = subprocess.run(command, cwd=cwd, env=environment, text=True,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=600)
    except subprocess.TimeoutExpired as error:
        partial = error.stdout or ''
        if isinstance(partial, bytes):
            partial = partial.decode('utf-8', errors='replace')
        (output / 'scan.log').write_text(partial + '\nScan timed out after 600 seconds.\n')
        raise ScanFailure('Semgrep exceeded the 10 minute timeout') from error
    (output / 'scan.log').write_text(result.stdout)
    print(result.stdout, end='')
    return result.returncode, report


def self_test(binary: str, rules: Path, temporary: Path, output: Path) -> dict:
    fixtures = ROOT / 'security' / 'fixtures'
    unsafe, clean, broken = (temporary / name for name in ('unsafe', 'clean', 'broken'))
    for directory in (unsafe, clean, broken):
        directory.mkdir()
    for extension in ('.js', '.py'):
        shutil.copy2(fixtures / ('unsafe' + extension), unsafe / ('fixture' + extension))
        shutil.copy2(fixtures / ('clean' + extension), clean / ('fixture' + extension))
    code, report = run_scan(binary, rules, unsafe, output / 'unsafe')
    result = assess_report(report, code)
    suffixes = {Path(item['path']).suffix for item in json.loads(report.read_text())['results']}
    if code != 1 or not result['blocked'] or not {'.js', '.py'}.issubset(suffixes):
        raise ScanFailure('Gate self-test did not block both JavaScript and Python vulnerabilities')
    code, report = run_scan(binary, rules, clean, output / 'clean')
    if code != 0 or assess_report(report, code)['blocked']:
        raise ScanFailure('Gate self-test rejected the clean fixtures')
    (broken / 'invalid.js').write_text('function broken( {\n')
    code, report = run_scan(binary, rules, broken, output / 'broken')
    try:
        assess_report(report, code)
    except ScanFailure:
        return {'vulnerability_gate': 'passed', 'clean_fixture': 'passed', 'syntax_error_gate': 'passed'}
    raise ScanFailure('Gate self-test did not block invalid source syntax')


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--self-test', action='store_true')
    parser.add_argument('--semgrep', default='semgrep', help='由可信操作者选择的本地扫描器可执行文件')
    parser.add_argument('--rules-archive', type=Path, help='Use an already downloaded archive; SHA-256 is still verified')
    arguments = parser.parse_args()
    output = ROOT / 'security-reports' / ('self-test' if arguments.self_test else 'scan')
    output.mkdir(parents=True, exist_ok=True)
    status = {'success': False}
    try:
        lock = json.loads((ROOT / 'security' / 'semgrep-lock.json').read_text())
        version_environment = dict(os.environ, SEMGREP_ENABLE_VERSION_CHECK='0', SEMGREP_SEND_METRICS='off')
        version = subprocess.run([arguments.semgrep, '--version'], env=version_environment,
                                 text=True, capture_output=True, check=True, timeout=30).stdout.strip()
        if version != lock['engine_version']:
            raise ScanFailure(f'Semgrep version must be {lock["engine_version"]}, got {version}')
        with tempfile.TemporaryDirectory(prefix='tuhui-semgrep-') as directory:
            temporary = Path(directory)
            rules = prepare_rules(lock, temporary, arguments.rules_archive)
            if arguments.self_test:
                assessment = self_test(arguments.semgrep, rules, temporary, output)
            else:
                code, report = run_scan(arguments.semgrep, rules, ROOT, output)
                assessment = assess_report(report, code)
                scanned = set(json.loads(report.read_text())['paths']['scanned'])
                required = {
                    'backend/src/server.ts', 'backend/src/utils/apiKeyCrypto.ts',
                    'backend/python/image_to_image_dual_988665.py', 'frontend/src/App.tsx',
                    'frontend/src/vendor/dafeiyu/widget.ts',
                    'frontend/src/components/mask/ImageMaskEditor.tsx',
                    'frontend/src/services/galleryDownloads.ts',
                    'backend/src/routes/admin.ts', 'backend/src/services/accountDeletion.ts',
                    'backend/tests/accountRegression.test.ts', 'frontend/tests/adminDashboard.test.tsx',
                    'maintenance/image-retention.cjs', 'security/run_semgrep.py',
                    'backend/src/routes/updates.ts', 'backend/src/services/updateStorage.ts',
                    'frontend/src/components/admin/UpdatesTab.tsx',
                    'backend/src/config/applicationEdition.ts', 'backend/src/middleware/auth.ts',
                    'frontend/src/contexts/ApplicationProfile.tsx',
                    'updater/daemon.py', 'updater/security.py', 'scripts/release-metadata.cjs',
                }
                if required - scanned:
                    raise ScanFailure('Scan coverage is missing required source/test/vendor files: ' + ', '.join(sorted(required - scanned)))
                selected_namespace = rules.resolve().as_posix().strip('/').replace('/', '.') + '.'
                assessment.update(reviewed_findings(report, ROOT / 'security' / 'reviewed-findings.json',
                                                    ROOT, lock['rules_commit'], selected_namespace))
                if assessment['blocked']:
                    status.update(assessment)
                    raise ScanFailure(f'{assessment["unreviewed_findings"]} new/changed security findings require review; see review.json')
            status.update(assessment)
        status['success'] = True
        print('PASS:', json.dumps(assessment))
        return 0
    except (ScanFailure, OSError, ValueError, subprocess.SubprocessError) as error:
        status['error'] = str(error)
        print('Security check failed:', error, file=sys.stderr)
        return 1
    finally:
        (output / 'status.json').write_text(json.dumps(status, indent=2) + '\n')


if __name__ == '__main__':
    raise SystemExit(main())
