"""Fixture/cleanup guards only; the workflow separately runs real Docker smoke."""
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch

import smoke_docker as smoke
from daemon import UpdateError


class SmokeBoundaryTests(unittest.TestCase):
    def fixture(self):
        fixture = object.__new__(smoke.Fixture)
        fixture.project = "tuhui-updater-smoke-abcdef123456"
        fixture.root = Path("/srv") / fixture.project
        fixture.server, fixture.started = None, True
        fixture.images = ["tuhui-updater-smoke:abcdef123456-base", "tuhui-updater-smoke:abcdef123456-next"]
        fixture.calls = []
        fixture.command = lambda args, **_kwargs: fixture.calls.append(args) or b""
        return fixture

    def test_cleanup_rejects_production_project_before_any_docker_command(self):
        fixture = self.fixture()
        fixture.project = "ai-drawing-platform"
        with self.assertRaisesRegex(UpdateError, "SMOKE_UNSAFE_CLEANUP"):
            fixture.cleanup()
        self.assertEqual(fixture.calls, [])

    def test_cleanup_rejects_arbitrary_host_directory(self):
        fixture = self.fixture()
        fixture.root = Path("/root/production")
        with self.assertRaisesRegex(UpdateError, "SMOKE_UNSAFE_CLEANUP"):
            fixture.cleanup()
        self.assertEqual(fixture.calls, [])

    def test_cleanup_cannot_remove_another_smoke_instances_images(self):
        fixture = self.fixture()
        fixture.images[0] = "tuhui-updater-smoke:111111111111-base"
        with self.assertRaisesRegex(UpdateError, "SMOKE_UNSAFE_CLEANUP"):
            fixture.cleanup()
        self.assertEqual(fixture.calls, [])

    def test_cleanup_scope_is_own_project_volumes_and_two_local_tags(self):
        fixture = self.fixture()
        with patch.object(smoke.shutil, "rmtree") as remove:
            fixture.cleanup()
        down = fixture.calls[0]
        self.assertIn("--project-name", down)
        self.assertIn(fixture.project, down)
        self.assertIn("--volumes", down)
        self.assertTrue(all("prune" not in command for command in fixture.calls))
        self.assertEqual([command[-1] for command in fixture.calls if command[:2] == ["image", "rm"]], list(reversed(fixture.images)))
        remove.assert_called_once_with(fixture.root)

    def test_failed_container_cleanup_retains_fixture_evidence(self):
        fixture = self.fixture()
        fixture.command = lambda args, **_kwargs: b"unexpected-container" if args[:1] == ["ps"] else b""
        with patch.object(smoke.shutil, "rmtree") as remove:
            with self.assertRaisesRegex(UpdateError, "SMOKE_CLEANUP_CONTAINERS_REMAIN"):
                fixture.cleanup()
        remove.assert_not_called()

    def test_fixture_identities_are_valid_and_distinct(self):
        self.assertNotEqual(smoke.USER_ID, smoke.IMAGE_ID)
        self.assertTrue(smoke.PROJECT_PATTERN.fullmatch("tuhui-updater-smoke-abcdef123456"))
        self.assertFalse(smoke.PROJECT_PATTERN.fullmatch("tuhui-updater-smoke-../../root"))

    def test_no_release_network_catalogue_or_production_models_in_fixture(self):
        self.assertIn("isActive:false", smoke.SETUP_SCRIPT)
        self.assertIn("fixture-value-no-upstream-access", smoke.SETUP_SCRIPT)
        self.assertIn("status:'completed'", smoke.SETUP_SCRIPT)
        self.assertIn("decryptApiKey", smoke.VERIFY_SCRIPT)
        self.assertIn("socketPath:process.env.UPDATE_SOCKET_PATH", smoke.UNIX_REQUEST_SCRIPT)

    def test_safe_report_is_readable_without_changing_private_fixture_permissions(self):
        with tempfile.TemporaryDirectory() as directory:
            private = Path(directory) / "private.env"
            private.write_text("synthetic private fixture")
            private.chmod(0o600)
            report = Path(directory) / "report.json"
            smoke.write_report(report, {"status": "passed", "machineAuthorization": True})
            self.assertEqual(stat.S_IMODE(report.stat().st_mode), 0o644)
            self.assertEqual(stat.S_IMODE(private.stat().st_mode), 0o600)
            self.assertNotIn("private fixture", report.read_text())


if __name__ == "__main__":
    unittest.main()
