"""Fail-closed scanner boundary tests; all inputs live in temporary directories."""
from __future__ import annotations

from contextlib import redirect_stderr, redirect_stdout
import copy
import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

import run_semgrep as scanner


COVERED_PROJECT_PATHS = [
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
]


class TemporaryInputs(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory(prefix='tuhui-semgrep-tests-')
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)


class ReportAssessmentTests(TemporaryInputs):
    def setUp(self) -> None:
        super().setUp()
        self.report_path = self.directory / 'report.json'

    def report(self, *, findings: bool = False) -> dict:
        return {
            'results': [{'check_id': 'test.security.rule', 'path': 'a.py',
                         'start': {'line': 1}, 'end': {'line': 1}}] if findings else [],
            'errors': [],
            'paths': {'scanned': ['a.py']},
        }

    def write_report(self, report: object) -> None:
        self.report_path.write_text(json.dumps(report), encoding='utf-8')

    def test_clean_complete_report_with_zero_exit_passes(self) -> None:
        report = self.report()
        report['paths']['scanned'].append('b.js')
        self.write_report(report)
        self.assertEqual(scanner.assess_report(self.report_path, 0), {
            'blocked': False, 'findings': 0, 'scanned_files': 2,
        })

    def test_findings_with_findings_exit_code_are_blocked(self) -> None:
        self.write_report(self.report(findings=True))
        self.assertEqual(scanner.assess_report(self.report_path, 1), {
            'blocked': True, 'findings': 1, 'scanned_files': 1,
        })

    def test_findings_with_zero_exit_code_remain_blocked(self) -> None:
        self.write_report(self.report(findings=True))
        self.assertEqual(scanner.assess_report(self.report_path, 0), {
            'blocked': True, 'findings': 1, 'scanned_files': 1,
        })

    def test_findings_exit_code_without_findings_is_failure(self) -> None:
        self.write_report(self.report())
        with self.assertRaises(scanner.ScanFailure):
            scanner.assess_report(self.report_path, 1)

    def test_scanner_failure_exit_codes_never_accept_a_clean_report(self) -> None:
        self.write_report(self.report())
        for returncode in (-9, 2, 7, 64):
            with self.subTest(returncode=returncode), self.assertRaises(scanner.ScanFailure):
                scanner.assess_report(self.report_path, returncode)

    def test_missing_report_is_failure(self) -> None:
        with self.assertRaises(scanner.ScanFailure):
            scanner.assess_report(self.report_path, 0)

    def test_invalid_json_is_failure(self) -> None:
        self.report_path.write_text('{"results":', encoding='utf-8')
        with self.assertRaises(scanner.ScanFailure):
            scanner.assess_report(self.report_path, 0)

    def test_non_object_reports_are_failure(self) -> None:
        for report in (None, [], 'report', 42):
            with self.subTest(report=report):
                self.write_report(report)
                with self.assertRaises(scanner.ScanFailure):
                    scanner.assess_report(self.report_path, 0)

    def test_required_report_fields_cannot_be_omitted(self) -> None:
        for field in ('results', 'errors', 'paths', 'scanned'):
            with self.subTest(field=field):
                report = self.report()
                if field == 'scanned':
                    del report['paths']['scanned']
                else:
                    del report[field]
                self.write_report(report)
                with self.assertRaises(scanner.ScanFailure):
                    scanner.assess_report(self.report_path, 0)

    def test_report_containers_must_have_the_expected_types(self) -> None:
        for field, value in (('results', {}), ('errors', None), ('paths', [])):
            with self.subTest(field=field):
                report = self.report()
                report[field] = value
                self.write_report(report)
                with self.assertRaises(scanner.ScanFailure):
                    scanner.assess_report(self.report_path, 0)

    def test_scan_errors_block_even_with_zero_exit_and_no_findings(self) -> None:
        report = self.report()
        report['errors'] = [{'type': 'ParseError', 'message': 'unparsed source'}]
        self.write_report(report)
        with self.assertRaises(scanner.ScanFailure):
            scanner.assess_report(self.report_path, 0)

    def test_empty_or_malformed_scanned_paths_never_count_as_a_clean_scan(self) -> None:
        for scanned in ([], None, 'a.py', [None], ['a.py', 7]):
            with self.subTest(scanned=scanned):
                report = self.report()
                report['paths']['scanned'] = scanned
                self.write_report(report)
                with self.assertRaises(scanner.ScanFailure):
                    scanner.assess_report(self.report_path, 0)

    def test_malformed_findings_are_scan_failures(self) -> None:
        for finding in (None, [], {}, {'check_id': 'id'}, {'path': 'a.py'},
                        {'check_id': '', 'path': 'a.py'}, {'check_id': 'id', 'path': ''}):
            with self.subTest(finding=finding):
                report = self.report()
                report['results'] = [finding]
                self.write_report(report)
                with self.assertRaises(scanner.ScanFailure):
                    scanner.assess_report(self.report_path, 1)

    def test_skipped_rules_prevent_a_clean_assessment(self) -> None:
        report = self.report()
        report['skipped_rules'] = [{'rule_id': 'unavailable-rule'}]
        self.write_report(report)
        with self.assertRaises(scanner.ScanFailure):
            scanner.assess_report(self.report_path, 0)

    def test_missing_or_invalid_finding_locations_are_scan_failures(self) -> None:
        for field, value in (('start', None), ('end', None), ('start', {}),
                             ('start', {'line': 0}), ('start', {'line': True}),
                             ('start', {'line': '1'}), ('end', {'line': 0})):
            with self.subTest(field=field, value=value):
                report = self.report(findings=True)
                report['results'][0][field] = value
                self.write_report(report)
                with self.assertRaises(scanner.ScanFailure):
                    scanner.assess_report(self.report_path, 1)


class ArchiveExtractionTests(TemporaryInputs):
    def setUp(self) -> None:
        super().setUp()
        self.archive = self.directory / 'rules.tar.gz'
        self.destination = self.directory / 'extracted'
        self.outside = self.directory / 'outside.txt'
        self.outside.write_bytes(b'outside sentinel')

    def write_archive(self, members: list[tuple[tarfile.TarInfo, bytes | None]]) -> None:
        with tarfile.open(self.archive, 'w:gz') as archive:
            for member, contents in members:
                archive.addfile(member, io.BytesIO(contents) if contents is not None else None)

    @staticmethod
    def regular_file(name: str, contents: bytes = b'rule contents') -> tuple[tarfile.TarInfo, bytes]:
        member = tarfile.TarInfo(name)
        member.size = len(contents)
        return member, contents

    def assert_rejected(self, member: tarfile.TarInfo, contents: bytes | None = None) -> None:
        # A harmless earlier entry must not make malicious archives partially accepted.
        self.write_archive([self.regular_file('harmless.txt'), (member, contents)])
        with self.assertRaises(scanner.ScanFailure):
            scanner.safe_extract(self.archive, self.destination)
        self.assertEqual(self.outside.read_bytes(), b'outside sentinel')
        self.assertFalse(self.destination.exists())

    def test_regular_nested_files_and_directories_extract(self) -> None:
        directory = tarfile.TarInfo('rules/security')
        directory.type = tarfile.DIRTYPE
        self.write_archive([(directory, None), self.regular_file('rules/security/check.yaml')])
        scanner.safe_extract(self.archive, self.destination)
        self.assertEqual((self.destination / 'rules/security/check.yaml').read_bytes(), b'rule contents')
        self.assertEqual(self.outside.read_bytes(), b'outside sentinel')

    def test_absolute_path_is_rejected_without_overwriting_external_file(self) -> None:
        member, contents = self.regular_file(self.outside.as_posix(), b'overwrite attempt')
        self.assert_rejected(member, contents)

    def test_parent_traversal_is_rejected_without_overwriting_external_file(self) -> None:
        member, contents = self.regular_file('../outside.txt', b'overwrite attempt')
        self.assert_rejected(member, contents)

    def test_windows_drive_and_backslash_paths_are_rejected_before_extraction(self) -> None:
        for name in ('C:/outside.txt', 'C:outside.txt', 'rules\\..\\outside.txt', '\\\\server\\share\\outside.txt'):
            with self.subTest(name=name):
                member, contents = self.regular_file(name, b'overwrite attempt')
                self.assert_rejected(member, contents)

    def test_symbolic_links_are_rejected(self) -> None:
        member = tarfile.TarInfo('linked-file')
        member.type = tarfile.SYMTYPE
        member.linkname = self.outside.as_posix()
        self.assert_rejected(member)

    def test_hard_links_are_rejected(self) -> None:
        member = tarfile.TarInfo('linked-file')
        member.type = tarfile.LNKTYPE
        member.linkname = 'harmless.txt'
        self.assert_rejected(member)

    def test_special_device_entries_are_rejected(self) -> None:
        member = tarfile.TarInfo('pipe')
        member.type = tarfile.FIFOTYPE
        self.assert_rejected(member)


class RuleIntegrityTests(TemporaryInputs):
    def setUp(self) -> None:
        super().setUp()
        self.data = b'downloaded untrusted archive bytes'
        self.lock = {
            'rules_repository': 'semgrep/semgrep-rules',
            'archive_url': 'https://codeload.github.com/semgrep/semgrep-rules/tar.gz/' + 'a' * 40,
            'archive_sha256': hashlib.sha256(b'different trusted bytes').hexdigest(),
            'rules_commit': 'a' * 40,
            'languages': ['python'],
            'config_files': 1,
            'rules': 1,
        }

    def test_matching_hash_writes_exact_downloaded_bytes(self) -> None:
        destination = self.directory / 'verified.tar.gz'
        scanner.verified_archive(self.data, hashlib.sha256(self.data).hexdigest(), destination)
        self.assertEqual(destination.read_bytes(), self.data)

    def test_hash_mismatch_does_not_create_an_archive(self) -> None:
        destination = self.directory / 'verified.tar.gz'
        with self.assertRaises(scanner.ScanFailure):
            scanner.verified_archive(self.data, self.lock['archive_sha256'], destination)
        self.assertFalse(destination.exists())

    def test_hash_mismatch_does_not_overwrite_an_existing_file(self) -> None:
        destination = self.directory / 'verified.tar.gz'
        destination.write_bytes(b'previous trusted archive')
        with self.assertRaises(scanner.ScanFailure):
            scanner.verified_archive(self.data, self.lock['archive_sha256'], destination)
        self.assertEqual(destination.read_bytes(), b'previous trusted archive')

    def test_local_archive_with_wrong_hash_never_reaches_extraction(self) -> None:
        local_archive = self.directory / 'local.tar.gz'
        local_archive.write_bytes(self.data)
        with mock.patch.object(scanner, 'safe_extract') as extract:
            with self.assertRaises(scanner.ScanFailure):
                scanner.prepare_rules(self.lock, self.directory, local_archive)
        extract.assert_not_called()
        self.assertFalse((self.directory / 'upstream.tar.gz').exists())

    def mock_download(self, data: bytes, *, status: int = 200, url: str | None = None):
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.status = status
        response.geturl.return_value = self.lock['archive_url'] if url is None else url
        response.read.return_value = data
        opener = mock.Mock()
        opener.open.return_value = response
        return mock.patch.object(scanner.urllib.request, 'build_opener', return_value=opener), opener, response

    def test_downloaded_archive_with_wrong_hash_never_reaches_extraction(self) -> None:
        download, opener, response = self.mock_download(self.data)
        with download, mock.patch.object(scanner, 'safe_extract') as extract:
            with self.assertRaisesRegex(scanner.ScanFailure, 'SHA-256 mismatch'):
                scanner.prepare_rules(self.lock, self.directory, None)
        opener.open.assert_called_once()
        response.read.assert_called_once_with(16 * 1024 * 1024 + 1)
        extract.assert_not_called()
        self.assertFalse((self.directory / 'upstream.tar.gz').exists())

    def test_untrusted_schemes_hosts_and_commits_are_rejected_before_download(self) -> None:
        urls = [
            'file:///etc/passwd', 'ftp://codeload.github.com/archive',
            self.lock['archive_url'].replace('https:', 'http:'),
            self.lock['archive_url'].replace('codeload.github.com', 'evil.invalid'),
            self.lock['archive_url'].replace('codeload.github.com', 'codeload.github.com.evil.invalid'),
            self.lock['archive_url'].replace('codeload.github.com', 'codeload.github.com@evil.invalid'),
            self.lock['archive_url'].replace('codeload.github.com', 'user@codeload.github.com'),
            self.lock['archive_url'].replace('codeload.github.com', 'codeload.github.com:8443'),
            self.lock['archive_url'] + '?redirect=evil', self.lock['archive_url'] + '#fragment',
            self.lock['archive_url'].replace('a' * 40, 'b' * 40),
        ]
        for url in urls:
            with self.subTest(url=url), mock.patch.object(scanner.urllib.request, 'build_opener') as download:
                with self.assertRaises(scanner.ScanFailure):
                    scanner.prepare_rules({**self.lock, 'archive_url': url}, self.directory, None)
                download.assert_not_called()
        for field, value in (('rules_commit', '../main'), ('rules_commit', 'main'),
                             ('rules_repository', 'attacker/rules'), ('archive_sha256', 'bad')):
            with self.subTest(field=field), mock.patch.object(scanner.urllib.request, 'build_opener') as download:
                with self.assertRaises(scanner.ScanFailure):
                    scanner.prepare_rules({**self.lock, field: value}, self.directory, None)
                download.assert_not_called()

    def test_redirect_handler_rejects_every_target_before_following(self) -> None:
        handler = scanner.ArchiveRedirectHandler()
        request = scanner.urllib.request.Request(self.lock['archive_url'])
        for target in ('file:///etc/passwd', 'http://codeload.github.com/archive',
                       'https://evil.invalid/archive', self.lock['archive_url']):
            with self.subTest(target=target), self.assertRaises(scanner.ScanFailure):
                handler.redirect_request(request, None, 302, 'Found', {}, target)

    def test_download_uses_redirect_guard_and_explicit_timeout(self) -> None:
        download, opener, _response = self.mock_download(self.data)
        with download as build:
            with self.assertRaisesRegex(scanner.ScanFailure, 'SHA-256 mismatch'):
                scanner.prepare_rules(self.lock, self.directory, None)
        self.assertIsInstance(build.call_args.args[0], scanner.ArchiveRedirectHandler)
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, self.lock['archive_url'])
        self.assertEqual(opener.open.call_args.kwargs, {'timeout': 60})

    def test_unexpected_response_status_or_final_url_never_reads_archive(self) -> None:
        for status, url in ((206, None), (302, None), (200, 'https://evil.invalid/archive')):
            with self.subTest(status=status, url=url):
                download, _opener, response = self.mock_download(self.data, status=status, url=url)
                with download, mock.patch.object(scanner, 'safe_extract') as extract:
                    with self.assertRaises(scanner.ScanFailure):
                        scanner.prepare_rules(self.lock, self.directory, None)
                response.read.assert_not_called()
                extract.assert_not_called()

    def test_oversized_download_or_local_archive_never_reaches_hash_or_extraction(self) -> None:
        oversized = b'x' * (16 * 1024 * 1024 + 1)
        download, _opener, response = self.mock_download(oversized)
        with download, mock.patch.object(scanner, 'verified_archive') as verify:
            with self.assertRaises(scanner.ScanFailure):
                scanner.prepare_rules(self.lock, self.directory, None)
        verify.assert_not_called()
        response.read.assert_called_once_with(len(oversized))
        local_archive = self.directory / 'oversized.tar.gz'
        local_archive.write_bytes(oversized)
        with mock.patch.object(scanner, 'verified_archive') as verify:
            with self.assertRaises(scanner.ScanFailure):
                scanner.prepare_rules(self.lock, self.directory, local_archive)
        verify.assert_not_called()

    def test_valid_download_is_verified_before_extraction(self) -> None:
        self.lock['archive_sha256'] = hashlib.sha256(self.data).hexdigest()
        download, _opener, _response = self.mock_download(self.data)

        def inspect_archive(archive: Path, _destination: Path) -> None:
            self.assertEqual(archive.read_bytes(), self.data)
            raise scanner.ScanFailure('verified archive reached extraction')

        with download, mock.patch.object(scanner, 'safe_extract', side_effect=inspect_archive) as extract:
            with self.assertRaisesRegex(scanner.ScanFailure, 'verified archive reached extraction'):
                scanner.prepare_rules(self.lock, self.directory, None)
        extract.assert_called_once()

    def test_main_blocks_findings_even_if_the_scanner_returns_zero(self) -> None:
        security = self.directory / 'security'
        security.mkdir()
        (security / 'semgrep-lock.json').write_text(json.dumps({'engine_version': 'test-version', 'rules_commit': 'a' * 40}))
        (security / 'reviewed-findings.json').write_text(json.dumps({'rules_commit': 'a' * 40, 'findings': []}))

        def scan(_binary: str, _rules: Path, _cwd: Path, output: Path) -> tuple[int, Path]:
            output.mkdir(parents=True, exist_ok=True)
            report = output / 'semgrep.json'
            report.write_text(json.dumps({
                'results': [{'check_id': 'test.security.rule', 'path': 'a.py',
                             'start': {'line': 1}, 'end': {'line': 1}}],
                'errors': [], 'paths': {'scanned': ['a.py', *COVERED_PROJECT_PATHS]},
            }))
            return 0, report

        with mock.patch.object(scanner, 'ROOT', self.directory), \
                mock.patch.object(scanner.sys, 'argv', ['run_semgrep.py']), \
                mock.patch.object(scanner.subprocess, 'run', return_value=SimpleNamespace(stdout='test-version')), \
                mock.patch.object(scanner, 'prepare_rules', return_value=self.directory / 'rules'), \
                mock.patch.object(scanner, 'run_scan', side_effect=scan), \
                redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(scanner.main(), 1)
        status = json.loads((self.directory / 'security-reports/scan/status.json').read_text())
        self.assertFalse(status['success'])
        self.assertTrue(status['blocked'])
        self.assertEqual(status['findings'], 1)


class ReviewedFindingTests(TemporaryInputs):
    def setUp(self) -> None:
        super().setUp()
        self.root = self.directory / 'project'
        (self.root / 'src').mkdir(parents=True)
        self.source = self.root / 'src/a.js'
        self.source.write_text('const input = "example";\nconsume(input);\n// supporting code\n', encoding='utf-8')
        self.guard = self.root / 'src/guard.js'
        self.guard.write_text('export const trusted = true;\n', encoding='utf-8')
        self.report_path = self.directory / 'semgrep.json'
        self.reviews_path = self.directory / 'reviewed-findings.json'
        self.commit = 'a' * 40
        self.rule = 'javascript.lang.security.test.rule'
        self.finding = {'check_id': self.rule, 'path': 'src/a.js', 'start': {'line': 2}, 'end': {'line': 2}}
        self.entry = {
            'rule_id': self.rule, 'path': 'src/a.js', 'start_line': 2, 'end_line': 2,
            'source_sha256': hashlib.sha256(self.source.read_bytes().replace(b'\r\n', b'\n')).hexdigest(),
            'reason': 'The input is a fixed local fixture and the guard enforces the trust boundary.',
            'guards': [{'path': 'src/guard.js', 'sha256': hashlib.sha256(self.guard.read_bytes().replace(b'\r\n', b'\n')).hexdigest()}],
        }
        self.write_report([self.finding])
        self.write_reviews([self.entry])

    def write_report(self, findings: list) -> None:
        self.report_path.write_text(json.dumps({'results': findings, 'errors': [], 'paths': {'scanned': ['src/a.js']}}), encoding='utf-8')

    def write_reviews(self, entries: list) -> None:
        self.reviews_path.write_text(json.dumps({'rules_commit': self.commit, 'findings': entries}), encoding='utf-8')

    def assess(self, selected_namespace: str | None = None) -> dict:
        return scanner.reviewed_findings(self.report_path, self.reviews_path, self.root,
                                         self.commit, selected_namespace)

    def assert_unreviewed(self) -> None:
        self.assertEqual(self.assess(), {
            'blocked': True, 'findings': 1, 'reviewed_findings': 0, 'unreviewed_findings': 1,
        })

    def test_exact_review_preserves_raw_reports_and_records_the_evidence(self) -> None:
        raw = self.report_path.read_bytes()
        sarif = self.report_path.with_suffix('.sarif')
        sarif.write_bytes(b'{"version":"2.1.0","runs":[]}')
        original_sarif = sarif.read_bytes()
        self.assertEqual(self.assess(), {
            'blocked': False, 'findings': 1, 'reviewed_findings': 1, 'unreviewed_findings': 0,
        })
        self.assertEqual(self.report_path.read_bytes(), raw)
        self.assertEqual(sarif.read_bytes(), original_sarif)
        details = json.loads((self.report_path.parent / 'review.json').read_text())
        self.assertEqual(details['reviewed'][0]['reason'], self.entry['reason'])
        self.assertEqual(details['reviewed'][0]['path'], 'src/a.js')
        self.assertEqual(details['unreviewed'], [])

    def test_optional_guards_can_be_omitted_for_an_exact_source_review(self) -> None:
        entry = copy.deepcopy(self.entry)
        del entry['guards']
        self.write_reviews([entry])
        self.assertFalse(self.assess()['blocked'])

    def test_unknown_finding_is_blocked_alongside_an_exact_review(self) -> None:
        unknown = {**self.finding, 'check_id': 'javascript.lang.security.new.rule'}
        self.write_report([self.finding, unknown])
        self.assertEqual(self.assess(), {
            'blocked': True, 'findings': 2, 'reviewed_findings': 1, 'unreviewed_findings': 1,
        })
        details = json.loads((self.report_path.parent / 'review.json').read_text())
        self.assertEqual(details['unreviewed'][0]['rule_id'], unknown['check_id'])

    def test_same_rule_at_another_path_is_not_covered(self) -> None:
        (self.root / 'src/b.js').write_bytes(self.source.read_bytes())
        self.write_report([{**self.finding, 'path': 'src/b.js'}])
        self.assert_unreviewed()

    def test_start_or_end_location_change_is_not_covered(self) -> None:
        for field, location in (('start', 1), ('end', 3)):
            with self.subTest(field=field):
                finding = copy.deepcopy(self.finding)
                finding[field]['line'] = location
                self.write_report([finding])
                self.assert_unreviewed()

    def test_changes_outside_the_finding_lines_invalidate_the_whole_file_review(self) -> None:
        self.source.write_bytes(self.source.read_bytes() + b'// changed after review\n')
        self.assert_unreviewed()

    def test_crlf_checkout_matches_lf_review_but_source_or_guard_code_changes_do_not(self) -> None:
        source_crlf = self.source.read_bytes().replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
        guard_crlf = self.guard.read_bytes().replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
        self.source.write_bytes(source_crlf)
        self.guard.write_bytes(guard_crlf)
        self.assertEqual(self.assess(), {
            'blocked': False, 'findings': 1, 'reviewed_findings': 1, 'unreviewed_findings': 0,
        })
        self.source.write_bytes(source_crlf.replace(b'example', b'changed'))
        self.assert_unreviewed()
        self.source.write_bytes(source_crlf)
        self.guard.write_bytes(guard_crlf.replace(b'true', b'false'))
        self.assert_unreviewed()

    def test_missing_source_file_does_not_receive_a_review(self) -> None:
        self.source.unlink()
        self.assert_unreviewed()

    def test_source_symlink_to_an_external_file_does_not_receive_a_review(self) -> None:
        outside = self.directory / 'outside.js'
        outside.write_bytes(self.source.read_bytes())
        self.source.unlink()
        try:
            self.source.symlink_to(outside)
        except OSError as error:
            # Windows file symlinks require Developer Mode or elevated privileges; CI/Linux covers this boundary.
            if getattr(error, 'winerror', None) == 1314:
                self.skipTest('file symlinks are unavailable without Windows symlink privileges')
            raise
        self.assert_unreviewed()

    def test_guard_change_or_removal_invalidates_a_review(self) -> None:
        original = self.guard.read_bytes()
        self.guard.write_bytes(original + b'// guard changed\n')
        self.assert_unreviewed()
        self.guard.unlink()
        self.assert_unreviewed()

    def test_empty_review_list_does_not_ignore_a_finding(self) -> None:
        self.write_reviews([])
        self.assert_unreviewed()

    def test_empty_review_list_accepts_a_clean_report(self) -> None:
        self.write_reviews([])
        self.write_report([])
        self.assertEqual(self.assess(), {
            'blocked': False, 'findings': 0, 'reviewed_findings': 0, 'unreviewed_findings': 0,
        })

    def test_missing_or_invalid_review_document_is_a_scan_failure(self) -> None:
        self.reviews_path.unlink()
        with self.assertRaises(scanner.ScanFailure):
            self.assess()
        self.reviews_path.write_text('{"findings":')
        with self.assertRaises(scanner.ScanFailure):
            self.assess()

    def test_rule_commit_mismatch_or_invalid_manifest_shape_is_a_scan_failure(self) -> None:
        for document in ([], None, {}, {'rules_commit': 'b' * 40, 'findings': []},
                         {'rules_commit': self.commit, 'findings': {}}):
            with self.subTest(document=document):
                self.reviews_path.write_text(json.dumps(document))
                with self.assertRaises(scanner.ScanFailure):
                    self.assess()

    def test_review_requires_precise_location_fingerprint_and_nonempty_reason(self) -> None:
        mutations = [
            ('rule_id', '*'), ('rule_id', ''), ('path', 'src/*'), ('path', '../src/a.js'),
            ('path', '/src/a.js'), ('path', 'C:/src/a.js'), ('path', 'C:src/a.js'),
            ('path', 'src\\a.js'), ('path', '\\\\server\\share\\a.js'),
            ('start_line', True), ('start_line', 0),
            ('end_line', 1), ('source_sha256', 'not-a-sha256'), ('reason', ''),
            ('reason', '  \n'), ('guards', {}),
        ]
        for field, value in mutations:
            with self.subTest(field=field, value=value):
                entry = copy.deepcopy(self.entry)
                entry[field] = value
                self.write_reviews([entry])
                with self.assertRaises(scanner.ScanFailure):
                    self.assess()

    def test_guard_entries_require_exact_paths_and_sha256(self) -> None:
        for guard in ({}, {'path': 'src/*', 'sha256': 'a' * 64},
                      {'path': '../guard.js', 'sha256': 'a' * 64},
                      {'path': 'C:/guard.js', 'sha256': 'a' * 64},
                      {'path': 'src\\guard.js', 'sha256': 'a' * 64},
                      {'path': '\\\\server\\share\\guard.js', 'sha256': 'a' * 64},
                      {'path': 'src/guard.js', 'sha256': 'bad'}):
            with self.subTest(guard=guard):
                entry = copy.deepcopy(self.entry)
                entry['guards'] = [guard]
                self.write_reviews([entry])
                with self.assertRaises(scanner.ScanFailure):
                    self.assess()

    def test_duplicate_review_locations_fail_instead_of_overriding_evidence(self) -> None:
        self.write_reviews([self.entry, copy.deepcopy(self.entry)])
        with self.assertRaises(scanner.ScanFailure):
            self.assess()

    def test_only_bound_temporary_selected_namespace_is_normalized(self) -> None:
        temporary_root = Path(tempfile.gettempdir()).as_posix().strip('/').replace('/', '.')
        namespace = 'tmp.tuhui-semgrep-o5bc37ol.selected.'
        for language in ('javascript', 'typescript', 'python'):
            rule = f'{language}.lang.security.rule'
            for root in ('tmp', temporary_root):
                prefix = f'{root}.tuhui-semgrep-o5bc37ol.selected.'
                with self.subTest(language=language, root=root):
                    self.assertEqual(scanner.canonical_rule_id(prefix + rule, prefix), rule)
                    self.assertEqual(scanner.canonical_rule_id(prefix + rule), prefix + rule)
        for value in (f'other.{self.rule}', f'selected.{self.rule}',
                      f'attacker.selected.{self.rule}', f'evil.{namespace}{self.rule}',
                      f'tmp.scan-id.selected.{self.rule}', f'tmp.tuhui-semgrep-short.selected.{self.rule}',
                      f'tmp.tuhui-semgrep-abcdefgh.selected.{self.rule}',
                      f'{namespace}selected.{self.rule}',
                      'tmp.tuhui-semgrep-o5bc37ol.selected.ruby.lang.security.rule',
                      'tmp.selected.ruby.lang.security.rule', 'tmp.selection.javascript.lang.security.rule'):
            with self.subTest(value=value):
                self.assertEqual(scanner.canonical_rule_id(value, namespace), value)
        forged = 'attacker.selected.'
        self.assertEqual(scanner.canonical_rule_id(forged + self.rule, forged), forged + self.rule)

    def test_normalized_exact_rule_matches_but_an_arbitrary_suffix_does_not(self) -> None:
        namespace = 'tmp.tuhui-semgrep-o5bc37ol.selected.'
        self.write_report([{**self.finding, 'check_id': namespace + self.rule}])
        self.assertTrue(self.assess()['blocked'])
        self.assertFalse(self.assess(namespace)['blocked'])
        for value in (f'unrelated.namespace.{self.rule}', f'attacker.selected.{self.rule}',
                      f'evil.{namespace}{self.rule}', f'tmp.tuhui-semgrep-abcdefgh.selected.{self.rule}'):
            with self.subTest(value=value):
                self.write_report([{**self.finding, 'check_id': value}])
                self.assertTrue(self.assess(namespace)['blocked'])

    def test_stale_review_is_reported_without_waiving_or_blocking_clean_results(self) -> None:
        self.write_report([])
        self.assertFalse(self.assess()['blocked'])
        stale = json.loads((self.report_path.parent / 'review.json').read_text())['stale_reviews']
        self.assertEqual(stale, [{'rule_id': self.rule, 'path': 'src/a.js', 'start_line': 2,
                                 'end_line': 2, 'reason': 'finding_not_reported'}])
        self.source.unlink()
        self.assertFalse(self.assess()['blocked'])
        stale = json.loads((self.report_path.parent / 'review.json').read_text())['stale_reviews']
        self.assertEqual(stale[0]['reason'], 'source_missing')
        self.write_report([{**self.finding, 'start': {'line': 1}}])
        self.assert_unreviewed()
        details = json.loads((self.report_path.parent / 'review.json').read_text())
        self.assertEqual(len(details['stale_reviews']), 1)
        self.assertEqual(len(details['unreviewed']), 1)

    def test_main_applies_reviews_only_after_strict_report_and_coverage_validation(self) -> None:
        security = self.root / 'security'
        security.mkdir()
        (security / 'semgrep-lock.json').write_text(json.dumps({'engine_version': 'test-version', 'rules_commit': self.commit}))
        (security / 'reviewed-findings.json').write_bytes(self.reviews_path.read_bytes())

        include_coverage = True

        def scan(_binary: str, _rules: Path, _cwd: Path, output: Path) -> tuple[int, Path]:
            output.mkdir(parents=True, exist_ok=True)
            report = output / 'semgrep.json'
            document = json.loads(self.report_path.read_text())
            if include_coverage:
                document['paths']['scanned'] += COVERED_PROJECT_PATHS
            report.write_text(json.dumps(document))
            return 1, report

        with mock.patch.object(scanner, 'ROOT', self.root), \
                mock.patch.object(scanner.sys, 'argv', ['run_semgrep.py']), \
                mock.patch.object(scanner.subprocess, 'run', return_value=SimpleNamespace(stdout='test-version')), \
                mock.patch.object(scanner, 'prepare_rules', return_value=self.directory / 'rules'), \
                mock.patch.object(scanner, 'run_scan', side_effect=scan), \
                redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(scanner.main(), 0)
            malformed = json.loads(self.report_path.read_text())
            malformed['errors'] = [{'type': 'ParseError'}]
            self.report_path.write_text(json.dumps(malformed))
            with mock.patch.object(scanner, 'reviewed_findings') as review:
                self.assertEqual(scanner.main(), 1)
                review.assert_not_called()
            self.write_report([self.finding])
            include_coverage = False
            with mock.patch.object(scanner, 'reviewed_findings') as review:
                self.assertEqual(scanner.main(), 1)
                review.assert_not_called()
            status = json.loads((self.root / 'security-reports/scan/status.json').read_text())
            self.assertIn('coverage', status['error'].lower())

    def test_new_required_sources_cannot_be_omitted_individually(self) -> None:
        security = self.root / 'security'
        security.mkdir()
        (security / 'semgrep-lock.json').write_text(json.dumps({'engine_version': 'test-version', 'rules_commit': self.commit}))
        (security / 'reviewed-findings.json').write_bytes(self.reviews_path.read_bytes())
        omitted = None

        def scan(_binary: str, _rules: Path, _cwd: Path, output: Path) -> tuple[int, Path]:
            output.mkdir(parents=True, exist_ok=True)
            report = output / 'semgrep.json'
            report.write_text(json.dumps({'results': [], 'errors': [], 'paths': {
                'scanned': [path for path in COVERED_PROJECT_PATHS if path != omitted],
            }}))
            return 0, report

        with mock.patch.object(scanner, 'ROOT', self.root), \
                mock.patch.object(scanner.sys, 'argv', ['run_semgrep.py']), \
                mock.patch.object(scanner.subprocess, 'run', return_value=SimpleNamespace(stdout='test-version')), \
                mock.patch.object(scanner, 'prepare_rules', return_value=self.directory / 'rules'), \
                mock.patch.object(scanner, 'run_scan', side_effect=scan), \
                redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(scanner.main(), 0)
            for omitted in ('frontend/src/components/mask/ImageMaskEditor.tsx',
                            'frontend/src/services/galleryDownloads.ts',
                            'backend/src/routes/admin.ts', 'backend/src/services/accountDeletion.ts'):
                with self.subTest(omitted=omitted), mock.patch.object(scanner, 'reviewed_findings') as review:
                    self.assertEqual(scanner.main(), 1)
                    review.assert_not_called()
                    status = json.loads((self.root / 'security-reports/scan/status.json').read_text())
                    self.assertIn(omitted, status['error'])


class ScannerProcessTests(TemporaryInputs):
    def test_scan_uses_argv_no_shell_and_removes_application_token(self) -> None:
        binary = str(self.directory / 'trusted scanner;not-a-shell.exe')
        rules = self.directory / 'rules with spaces'
        output = self.directory / 'scan'
        output.mkdir()
        (output / 'semgrep.json').write_text('{"results": ["old"]}')
        (output / 'semgrep.sarif').write_text('old sarif')
        (output / 'scan.log').write_text('old log')

        def invoke(command, **kwargs):
            self.assertIsInstance(command, list)
            self.assertEqual(command[0], binary)
            self.assertEqual(command[command.index('--config') + 1], str(rules))
            self.assertFalse(kwargs.get('shell', False))
            self.assertEqual(kwargs['cwd'], self.directory)
            self.assertNotIn('SEMGREP_APP_TOKEN', kwargs['env'])
            self.assertEqual(kwargs['env']['SEMGREP_SEND_METRICS'], 'off')
            self.assertEqual(kwargs['timeout'], 600)
            self.assertFalse((output / 'semgrep.json').exists())
            self.assertFalse((output / 'semgrep.sarif').exists())
            self.assertFalse((output / 'scan.log').exists())
            return SimpleNamespace(returncode=2, stdout='scanner failed')

        with mock.patch.dict(scanner.os.environ, {'SEMGREP_APP_TOKEN': 'test-only-placeholder'}), \
                mock.patch.object(scanner.subprocess, 'run', side_effect=invoke), redirect_stdout(io.StringIO()):
            code, report = scanner.run_scan(binary, rules, self.directory, output)
        self.assertEqual(code, 2)
        self.assertFalse(report.exists())
        self.assertEqual((output / 'scan.log').read_text(), 'scanner failed')

    def test_timeout_preserves_partial_log_without_accepting_an_old_report(self) -> None:
        output = self.directory / 'timeout-scan'
        with mock.patch.object(scanner.subprocess, 'run', side_effect=scanner.subprocess.TimeoutExpired('semgrep', 600, output=b'partial diagnostic')):
            with self.assertRaisesRegex(scanner.ScanFailure, 'timeout'):
                scanner.run_scan('semgrep', self.directory / 'rules', self.directory, output)
        self.assertIn('partial diagnostic', (output / 'scan.log').read_text())
        self.assertFalse((output / 'semgrep.json').exists())

    def test_version_command_uses_trusted_operator_binary_as_single_argv(self) -> None:
        security = self.directory / 'security'
        security.mkdir()
        (security / 'semgrep-lock.json').write_text(json.dumps({'engine_version': 'test-version'}))
        binary = str(self.directory / 'trusted scanner;not-a-shell.exe')
        with mock.patch.object(scanner, 'ROOT', self.directory), \
                mock.patch.object(scanner.sys, 'argv', ['run_semgrep.py', '--self-test', '--semgrep', binary]), \
                mock.patch.object(scanner.subprocess, 'run', return_value=SimpleNamespace(stdout='test-version')) as invoke, \
                mock.patch.object(scanner, 'prepare_rules', return_value=self.directory / 'rules'), \
                mock.patch.object(scanner, 'self_test', return_value={'fixture': 'passed'}), \
                redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(scanner.main(), 0)
        self.assertEqual(invoke.call_args.args[0], [binary, '--version'])
        self.assertFalse(invoke.call_args.kwargs.get('shell', False))
        self.assertEqual(invoke.call_args.kwargs['timeout'], 30)


class SelfTestIsolationTests(TemporaryInputs):
    def setUp(self) -> None:
        super().setUp()
        self.root = self.directory / 'project'
        self.fixtures = self.root / 'security/fixtures'
        self.fixtures.mkdir(parents=True)
        for language in ('js', 'py'):
            for kind in ('unsafe', 'clean'):
                (self.fixtures / f'{kind}.{language}').write_text('isolated scanner fixture\n')

    def fake_scan(self, _binary: str, _rules: Path, cwd: Path, output: Path) -> tuple[int, Path]:
        output.mkdir(parents=True, exist_ok=True)
        results, errors, code = [], [], 0
        if cwd.name == 'unsafe':
            results = [{'check_id': 'fixture.security.rule', 'path': f'fixture.{extension}',
                        'start': {'line': 1}, 'end': {'line': 1}} for extension in ('js', 'py')]
            code = 1
        elif cwd.name == 'broken':
            errors = [{'type': 'ParseError', 'message': 'invalid source syntax'}]
        report = output / 'semgrep.json'
        report.write_text(json.dumps({'results': results, 'errors': errors, 'paths': {'scanned': ['fixture.js', 'fixture.py']}}))
        return code, report

    def test_self_test_enforces_all_three_gates_without_applying_reviews(self) -> None:
        temporary = self.directory / 'self-test-work'
        temporary.mkdir()
        with mock.patch.object(scanner, 'ROOT', self.root), \
                mock.patch.object(scanner, 'run_scan', side_effect=self.fake_scan) as scan, \
                mock.patch.object(scanner, 'reviewed_findings', side_effect=AssertionError('self-test must not waive findings')) as review:
            result = scanner.self_test('semgrep', self.directory / 'rules', temporary, self.directory / 'reports')
        self.assertEqual(result, {'vulnerability_gate': 'passed', 'clean_fixture': 'passed', 'syntax_error_gate': 'passed'})
        self.assertEqual(scan.call_count, 3)
        review.assert_not_called()

    def test_self_test_rejects_missing_python_detection_without_consulting_reviews(self) -> None:
        temporary = self.directory / 'self-test-work'
        temporary.mkdir()

        def incomplete_scan(binary: str, rules: Path, cwd: Path, output: Path) -> tuple[int, Path]:
            code, report = self.fake_scan(binary, rules, cwd, output)
            data = json.loads(report.read_text())
            data['results'] = data['results'][:1]
            report.write_text(json.dumps(data))
            return code, report

        with mock.patch.object(scanner, 'ROOT', self.root), \
                mock.patch.object(scanner, 'run_scan', side_effect=incomplete_scan), \
                mock.patch.object(scanner, 'reviewed_findings') as review:
            with self.assertRaises(scanner.ScanFailure):
                scanner.self_test('semgrep', self.directory / 'rules', temporary, self.directory / 'reports')
        review.assert_not_called()

    def test_main_self_test_branch_never_applies_review_manifest(self) -> None:
        (self.root / 'security/semgrep-lock.json').write_text(json.dumps({'engine_version': 'test-version'}))
        # There is deliberately no review manifest in this isolated project.
        with mock.patch.object(scanner, 'ROOT', self.root), \
                mock.patch.object(scanner.sys, 'argv', ['run_semgrep.py', '--self-test']), \
                mock.patch.object(scanner.subprocess, 'run', return_value=SimpleNamespace(stdout='test-version')), \
                mock.patch.object(scanner, 'prepare_rules', return_value=self.directory / 'rules'), \
                mock.patch.object(scanner, 'run_scan', side_effect=self.fake_scan), \
                mock.patch.object(scanner, 'reviewed_findings') as review, \
                redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(scanner.main(), 0)
        review.assert_not_called()


if __name__ == '__main__':
    unittest.main()
