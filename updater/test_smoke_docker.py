"""Fixture/cleanup guards only; the workflow separately runs real Docker smoke."""
from pathlib import Path
import stat
import tempfile
import io
import os
import subprocess
from types import SimpleNamespace
from contextlib import redirect_stdout
import unittest
from unittest.mock import patch

import smoke_docker as smoke
from daemon import UpdateError


class SmokeBoundaryTests(unittest.TestCase):
    def test_restored_media_is_readable_only_by_root_and_application_group(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "restored"
            nested = root / "uploads" / "thumbs"
            nested.mkdir(parents=True)
            nested.chmod(0o700)
            image = nested / "sentinel.png"
            image.write_bytes(b"fixture")
            with patch.object(smoke.os, "chown") as chown:
                smoke.prepare_restored_media(root)
            self.assertEqual(stat.S_IMODE(root.stat().st_mode), 0o750)
            self.assertEqual(stat.S_IMODE(nested.parent.stat().st_mode), 0o750)
            self.assertEqual(stat.S_IMODE(nested.stat().st_mode), 0o750)
            self.assertEqual(stat.S_IMODE(image.stat().st_mode), 0o640)
            self.assertEqual(chown.call_count, 4)
            self.assertTrue(all(call.args[1:] == (0, 1000) for call in chown.call_args_list))

    @unittest.skipUnless(os.name == "posix" and hasattr(os, "geteuid") and os.geteuid() == 0, "requires Linux root")
    def test_restored_nested_media_is_readable_by_app_group_only(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "restored"
            nested = root / "uploads" / "thumbs"
            nested.mkdir(parents=True)
            image = nested / "sentinel.png"
            image.write_bytes(b"fixture")
            Path(directory).chmod(0o711)
            smoke.prepare_restored_media(root)

            def read_status(uid, gid):
                child = os.fork()
                if child == 0:
                    try:
                        os.setgroups([gid])
                        os.setgid(gid)
                        os.setuid(uid)
                        image.read_bytes()
                    except PermissionError:
                        os._exit(77)
                    except BaseException:
                        os._exit(78)
                    os._exit(0)
                _, status = os.waitpid(child, 0)
                return os.waitstatus_to_exitcode(status)

            self.assertEqual(read_status(1000, 1000), 0)
            self.assertEqual(read_status(1001, 1001), 77)

    def test_independent_restore_gives_prisma_a_private_writable_tmpfs(self):
        args = smoke.restore_verification_args("fixture_default", Path("/fixture/restore.env"), Path("/fixture/media"), "fixture-image")
        self.assertEqual(args[args.index("--tmpfs") + 1], "/tmp:rw,noexec,nosuid,size=64m")
        self.assertEqual(args[args.index("--env") + 1], "HOME=/tmp")
        self.assertIn("--read-only", args)
        self.assertIn("/fixture/media:/data:ro", args)

    def test_restored_media_rejects_links_without_changing_their_target(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "restored"
            root.mkdir()
            target = Path(directory) / "private"
            target.touch(mode=0o600)
            (root / "link").symlink_to(target)
            with patch.object(smoke.os, "chown") as chown, self.assertRaisesRegex(UpdateError, "SMOKE_UNSAFE_MEDIA_FILE"):
                smoke.prepare_restored_media(root)
            chown.assert_not_called()
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o600)

    def test_control_directory_restores_group_access_after_private_umask(self):
        with tempfile.TemporaryDirectory() as directory:
            run = Path(directory) / "run"
            state = Path(directory) / "state"
            previous = os.umask(0o077)
            try:
                run.mkdir(mode=0o750)
                state.mkdir(mode=0o700)
            finally:
                os.umask(previous)
            self.assertEqual(stat.S_IMODE(run.stat().st_mode), 0o700)
            with patch.object(smoke.os, "chown") as chown:
                smoke.configure_control_directory(run)
            chown.assert_called_once_with(run, 0, 1000)
            self.assertEqual(stat.S_IMODE(run.stat().st_mode), 0o750)
            self.assertEqual(stat.S_IMODE(state.stat().st_mode), 0o700)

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

    def test_real_runner_preserves_execution_and_prints_only_safe_node_error_fields(self):
        fixture = self.fixture()
        fixture.phase = "seed-sentinels"
        args = ["/usr/bin/docker", "exec", "private-container-id", "node", "-e", smoke.SETUP_SCRIPT]
        result = SimpleNamespace(returncode=1, stdout=b"PRIVATE_STDOUT", stderr=b'PRIVATE_STDERR\nSMOKE_NODE_SETUP {"name":"PrismaClientKnownRequestError","code":"P2002"}\n')
        output = io.StringIO()
        with patch.object(smoke.subprocess, "run", return_value=result) as runner, redirect_stdout(output):
            actual = fixture.diagnostic_runner(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30, env={"PRIVATE_ENV": "secret"})
        self.assertIs(actual, result)
        self.assertEqual(runner.call_args.args[0], args)
        self.assertEqual(runner.call_args.kwargs["stderr"], subprocess.PIPE)
        self.assertEqual(fixture.last_failure, {"step": "seed-sentinels", "command": "exec-setup", "exitCode": 1, "nodeName": "PrismaClientKnownRequestError", "nodeCode": "P2002"})
        self.assertNotIn("PRIVATE", output.getvalue())
        self.assertNotIn("secret", output.getvalue())
        self.assertNotIn("private-container-id", output.getvalue())

    def test_fixed_docker_command_keeps_metacharacters_as_one_argument(self):
        fixture = self.fixture()
        fixture.docker_binary = "/usr/bin/docker"
        fixture.environment = {"DOCKER_HOST": "unix:///var/run/docker.sock", "DOCKER_CONFIG": "/srv/fixture/registry"}
        marker = "$(touch injected); --config /private"
        args = ["inspect", marker]
        result = SimpleNamespace(returncode=0, stdout=b"{}", stderr=b"")
        with patch.object(smoke.subprocess, "run", return_value=result) as runner:
            self.assertEqual(smoke.Fixture.command(fixture, args, timeout=19), b"{}")
        self.assertEqual(runner.call_args.args[0], ["/usr/bin/docker", "inspect", marker])
        self.assertFalse(runner.call_args.kwargs.get("shell", False))
        self.assertEqual(runner.call_args.kwargs["env"], fixture.environment)
        self.assertEqual(runner.call_args.kwargs["timeout"], 19)

    def test_invalid_revision_is_rejected_before_platform_or_docker_operations(self):
        for revision in ("--help", "a" * 40 + ";touch injected", "$(id)", "a" * 39):
            with self.subTest(revision=revision), patch.object(smoke.shutil, "which") as which, patch.object(Path, "mkdir") as mkdir:
                with self.assertRaisesRegex(UpdateError, "INVALID_SMOKE_REVISION"):
                    smoke.Fixture("unused", revision)
                which.assert_not_called()
                mkdir.assert_not_called()

    def test_diagnostic_does_not_forward_malformed_or_secret_error_fields(self):
        fixture = self.fixture()
        fixture.phase = "verify-base-sentinels"
        result = SimpleNamespace(returncode=1, stdout=b"", stderr=b'SMOKE_NODE_VERIFY {"name":"PRIVATE_NAME","code":"PRIVATE_TOKEN"}\nSMOKE_NODE_VERIFY []\n')
        output = io.StringIO()
        with patch.object(smoke.subprocess, "run", return_value=result), redirect_stdout(output):
            fixture.diagnostic_runner(["/usr/bin/docker", "exec", "id", "node", "-e", smoke.VERIFY_SCRIPT])
        self.assertEqual(fixture.last_failure["command"], "exec-verify")
        self.assertNotIn("nodeName", fixture.last_failure)
        self.assertNotIn("PRIVATE", output.getvalue())

    def test_successful_real_runner_is_silent(self):
        fixture = self.fixture()
        fixture.phase = "verify-base-sentinels"
        result = SimpleNamespace(returncode=0, stdout=b"private data", stderr=b"private data")
        output = io.StringIO()
        with patch.object(smoke.subprocess, "run", return_value=result), redirect_stdout(output):
            fixture.diagnostic_runner(["/usr/bin/docker", "inspect", "id"])
        self.assertEqual(output.getvalue(), "")

    def test_diagnostic_distinguishes_fixed_readiness_and_migration_programs(self):
        fixture = self.fixture()
        fixture.phase = "adopt-baseline"
        result = SimpleNamespace(returncode=1, stdout=b"", stderr=b"suppressed")
        for script, label in ((smoke.BUILD_SCRIPT, "build-info"), (smoke.INVENTORY_SCRIPT, "migration-inventory"), (smoke.STATUS_SCRIPT, "readiness")):
            with patch.object(smoke.subprocess, "run", return_value=result), redirect_stdout(io.StringIO()):
                fixture.diagnostic_runner(["/usr/bin/docker", "exec", "id", "node", "-e", script])
            self.assertEqual(fixture.last_failure["command"], "exec-" + label)


if __name__ == "__main__":
    unittest.main()
