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
    'frontend/src/infinite-canvas/pages/canvas/project.tsx',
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
            'archive_url': 'https://example.invalid/rules.tar.gz',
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

    def test_downloaded_archive_with_wrong_hash_never_reaches_extraction(self) -> None:
        with mock.patch.object(scanner.urllib.request, 'urlopen', return_value=io.BytesIO(self.data)) as download:
            with mock.patch.object(scanner, 'safe_extract') as extract:
                with self.assertRaises(scanner.ScanFailure):
                    scanner.prepare_rules(self.lock, self.directory, None)
        download.assert_called_once()
        extract.assert_not_called()
        self.assertFalse((self.directory / 'upstream.tar.gz').exists())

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
            'source_sha256': hashlib.sha256(self.source.read_bytes()).hexdigest(),
            'reason': 'The input is a fixed local fixture and the guard enforces the trust boundary.',
            'guards': [{'path': 'src/guard.js', 'sha256': hashlib.sha256(self.guard.read_bytes()).hexdigest()}],
        }
        self.write_report([self.finding])
        self.write_reviews([self.entry])

    def write_report(self, findings: list) -> None:
        self.report_path.write_text(json.dumps({'results': findings, 'errors': [], 'paths': {'scanned': ['src/a.js']}}), encoding='utf-8')

    def write_reviews(self, entries: list) -> None:
        self.reviews_path.write_text(json.dumps({'rules_commit': self.commit, 'findings': entries}), encoding='utf-8')

    def assess(self) -> dict:
        return scanner.reviewed_findings(self.report_path, self.reviews_path, self.root, self.commit)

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
        source_crlf = self.source.read_bytes().replace(b'\n', b'\r\n')
        guard_crlf = self.guard.read_bytes().replace(b'\n', b'\r\n')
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
        self.source.symlink_to(outside)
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
            ('path', '/src/a.js'), ('start_line', True), ('start_line', 0),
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

    def test_only_temporary_selected_namespaces_are_normalized(self) -> None:
        for language in ('javascript', 'typescript', 'python'):
            rule = f'{language}.lang.security.rule'
            with self.subTest(language=language):
                self.assertEqual(scanner.canonical_rule_id(f'tmp.scan-id.selected.{rule}'), rule)
        for value in (f'other.{self.rule}', f'selected.{self.rule}',
                      'tmp.selected.ruby.lang.security.rule', 'tmp.selection.javascript.lang.security.rule'):
            with self.subTest(value=value):
                self.assertEqual(scanner.canonical_rule_id(value), value)

    def test_normalized_exact_rule_matches_but_an_arbitrary_suffix_does_not(self) -> None:
        self.write_report([{**self.finding, 'check_id': f'tmp.scan-id.selected.{self.rule}'}])
        self.assertFalse(self.assess()['blocked'])
        self.write_report([{**self.finding, 'check_id': f'unrelated.namespace.{self.rule}'}])
        self.assert_unreviewed()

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
