"""Real journal/HTTP parser tests and simulated Docker failure/crash boundaries.

These tests deliberately never connect to a real Docker daemon or database.
"""
import copy
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import socket
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.error

import daemon as d

REPOSITORY = "lc020425-lang/ai-drawing-platform"
INVENTORY = [{"name": "20260101000000_baseline", "sha256": "a" * 64}]


def release(version="1.1.0", local=False):
    return {"format": 1, "version": version, "revision": "b" * 40,
            "builtAt": "2026-10-26T00:00:00.000Z", "schemaFingerprint": d.fingerprint(INVENTORY),
            "dataEpoch": "postgres-v1", "buildType": "release", "migrations": copy.deepcopy(INVENTORY),
            "image": ("sha256:" if local else "ghcr.io/" + REPOSITORY + "@sha256:") + ("c" if version == "1.1.0" else "d") * 64}


class FakeDocker:
    def __init__(self):
        self.current = release(local=True)
        self.calls = []
        self.fail = set()
        self.fail_codes = {}
        self.block = None
        self.edition = "team"

    def validate_edition(self, build):
        d.require_edition_build(self.edition, build)

    def call(self, name):
        self.calls.append(name)
        if name in self.fail_codes:
            raise d.UpdateError(self.fail_codes[name])
        if name in self.fail:
            raise d.UpdateError("SIMULATED_" + name.upper())

    def baseline(self):
        self.call("baseline")
        return copy.deepcopy(self.current)

    def verify_current(self, current):
        self.call("verify")
        d.require(d.same_build(self.current, current), "CURRENT_BUILD_CHANGED")

    def prepare(self, target, source):
        self.call("prepare")

    def drain(self, source, recovery=None):
        self.call("drain")
        if self.block:
            self.block.wait(3)

    def stop(self):
        self.call("stop")

    def checkpoint(self, source, target, recovery=None):
        self.call("checkpoint")

    def backup(self, identifier):
        self.call("backup")

    def replace(self, target):
        self.call("replace-" + target["version"])
        self.current = copy.deepcopy(target)

    def healthy(self, target):
        self.call("healthy-" + target["version"])


class FakeReleases:
    def __init__(self):
        self.calls, self.target = [], release("1.2.0")
        self.block = None

    def version(self, version):
        self.calls.append(version)
        if self.block:
            self.block.wait(3)
        d.require(version == self.target["version"], "NO_RELEASE")
        return copy.deepcopy(self.target)


class ValidationTests(unittest.TestCase):
    def test_optional_capabilities_preserve_legacy_team_builds_but_bind_identity(self):
        legacy = release()
        current = {**legacy, "capabilities": [d.PERSONAL_EDITION_CAPABILITY]}
        self.assertEqual(d.manifest(legacy, REPOSITORY), legacy)
        self.assertEqual(d.manifest(current, REPOSITORY), current)
        self.assertTrue(d.same_build(legacy, {**legacy, "capabilities": []}))
        self.assertFalse(d.same_build(legacy, current))
        d.require_edition_build("team", legacy)
        with self.assertRaisesRegex(d.UpdateError, "PERSONAL_EDITION_UNSUPPORTED"):
            d.require_edition_build("personal", legacy)
        d.require_edition_build("personal", current)
        for capabilities in (None, "personal-edition-v1", [1], ["z", "a"], ["x", "x"], ["not valid"], ["a"] * 33):
            with self.subTest(capabilities=capabilities), self.assertRaisesRegex(d.UpdateError, "INVALID_BUILD_CAPABILITIES"):
                d.manifest({**legacy, "capabilities": capabilities}, REPOSITORY)

    def test_sealed_edition_requires_consistent_valid_api_and_worker_policy(self):
        for app, worker, expected in ((None, "", "team"), ("personal", "personal", "personal"), ("team", "team", "team")):
            snapshot = {"services": {"app": {"environment": {"APP_EDITION": app}}, "worker": {"environment": {"APP_EDITION": worker}}}}
            self.assertEqual(d.snapshot_edition(snapshot), expected)
        for app, worker, error in (("personal", "team", "APP_EDITION_MISMATCH"), ("personal", None, "APP_EDITION_MISMATCH"), ("Personal", "personal", "INVALID_APP_EDITION")):
            snapshot = {"services": {"app": {"environment": {"APP_EDITION": app}}, "worker": {"environment": {"APP_EDITION": worker}}}}
            with self.assertRaisesRegex(d.UpdateError, error):
                d.snapshot_edition(snapshot)
        snapshot = {"services": {name: {"environment": {"APP_EDITION": "personal", "ADMIN_USERNAME": name}} for name in ("app", "worker")}}
        with self.assertRaisesRegex(d.UpdateError, "APP_EDITION_MISMATCH"):
            d.snapshot_edition(snapshot)

    def test_sealing_captures_inherited_image_environment_and_rejects_later_drift(self):
        snapshot = {"services": {name: {"environment": {}} for name in ("app", "worker")}}
        containers = {name: {"Config": {"Env": ["APP_EDITION=personal", "ADMIN_USERNAME=owner"]}} for name in ("app", "worker")}
        d.seal_edition_environment(snapshot, containers, True)
        self.assertEqual(d.snapshot_edition(snapshot), "personal")
        self.assertEqual(snapshot["services"]["app"]["environment"], {"APP_EDITION": "personal", "ADMIN_USERNAME": "owner"})
        d.seal_edition_environment(snapshot, containers, False)
        containers["app"]["Config"]["Env"] = ["APP_EDITION=team", "ADMIN_USERNAME=owner"]
        with self.assertRaisesRegex(d.UpdateError, "COMPOSE_ENVIRONMENT_CHANGED"):
            d.seal_edition_environment(snapshot, containers, False)

    def test_old_unsealed_policy_cannot_silently_adopt_personal_runtime(self):
        snapshot = {"services": {name: {"environment": {}} for name in ("app", "worker")}}
        containers = {name: {"Config": {"Env": ["APP_EDITION=personal"]}} for name in ("app", "worker")}
        with self.assertRaisesRegex(d.UpdateError, "COMPOSE_ENVIRONMENT_CHANGED"):
            d.seal_edition_environment(snapshot, containers, False)

    def test_sealing_pins_missing_defaults_so_new_image_env_cannot_change_owner(self):
        snapshot = {"services": {name: {"environment": {}} for name in ("app", "worker")}}
        containers = {name: {"Config": {"Env": []}} for name in ("app", "worker")}
        d.seal_edition_environment(snapshot, containers, True)
        for name in ("app", "worker"):
            self.assertEqual(snapshot["services"][name]["environment"], {"APP_EDITION": "team", "ADMIN_USERNAME": "admin"})
    def test_manifest_digest_not_mutable_tag(self):
        value = release()
        value["image"] = "ghcr.io/" + REPOSITORY + ":latest"
        with self.assertRaisesRegex(d.UpdateError, "INVALID_IMAGE"):
            d.manifest(value, REPOSITORY)

    def test_manifest_cannot_select_another_repository(self):
        value = release()
        value["image"] = value["image"].replace("lc020425-lang", "attacker")
        with self.assertRaises(d.UpdateError):
            d.manifest(value, REPOSITORY)

    def test_local_image_only_for_recorded_baseline(self):
        with self.assertRaises(d.UpdateError):
            d.manifest(release(local=True), REPOSITORY)
        self.assertEqual(d.manifest(release(local=True), REPOSITORY, local=True)["image"], release(local=True)["image"])

    def test_extra_manifest_field_not_accepted(self):
        value = release()
        value["command"] = "erase-data"
        with self.assertRaisesRegex(d.UpdateError, "INVALID_MANIFEST"):
            d.manifest(value, REPOSITORY)

    def test_source_build_not_installable_release(self):
        value = release()
        value["buildType"] = "source"
        with self.assertRaisesRegex(d.UpdateError, "UNPUBLISHED_SOURCE_BUILD"):
            d.manifest(value, REPOSITORY)

    def test_migration_content_is_bound(self):
        value = release()
        value["migrations"][0]["sha256"] = "0" * 64
        with self.assertRaisesRegex(d.UpdateError, "BUILD_MIGRATIONS_MISMATCH"):
            d.manifest(value, REPOSITORY)

    def test_migration_order_and_duplicates_rejected(self):
        with self.assertRaises(d.UpdateError):
            d.migration_inventory(INVENTORY * 2)
        with self.assertRaises(d.UpdateError):
            d.migration_inventory([{"name": "z", "sha256": "a" * 64}, {"name": "a", "sha256": "a" * 64}])

    def test_fingerprint_uses_exact_compact_json(self):
        expected = hashlib.sha256(b'[{"name":"20260101000000_baseline","sha256":"' + b"a" * 64 + b'"}]').hexdigest()
        self.assertEqual(d.fingerprint(INVENTORY), expected)

    def test_versions_numeric_and_strict(self):
        self.assertEqual(d.compare_version("1.10.0", "1.2.0"), 1)
        for value in ("v1.2.0", "1.2.0-beta", "01.2.0", "1.2.3;id", None):
            self.assertFalse(d.valid_version(value))

    def test_bad_timestamp_and_epoch_rejected(self):
        for key, value in (("builtAt", "2026-99-99T00:00:00Z"), ("dataEpoch", "sqlite-v1")):
            item = release()
            item[key] = value
            with self.assertRaises(d.UpdateError):
                d.manifest(item, REPOSITORY)


class ControllerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        (self.root / "state").mkdir(mode=0o700)
        (self.root / "run").mkdir(mode=0o750)
        self.journal = d.Journal(self.root / "state", self.root / "run")
        self.docker, self.releases = FakeDocker(), FakeReleases()
        self.controller = d.Controller(self.journal, self.docker, self.releases, REPOSITORY)

    def tearDown(self):
        if self.docker.block:
            self.docker.block.set()
        if self.controller.task:
            self.controller.task.join(5)
        self.temporary.cleanup()

    def start(self, kind="upgrade", version="1.2.0", expected="1.1.0"):
        self.controller.status()
        result = self.controller.start({"kind": kind, "version": version, "expectedCurrentVersion": expected})
        if self.controller.task:
            self.controller.task.join(5)
            self.assertFalse(self.controller.task.is_alive())
        return result

    def test_adoption_pins_actual_local_image_and_no_mutation(self):
        status = self.controller.status()
        self.assertTrue(status["available"])
        self.assertFalse(status["rollback"]["available"])
        self.assertEqual(self.docker.calls, ["baseline"])
        override = d.read_json(self.journal.image_file)
        self.assertEqual(set(override["services"]), {"app", "worker", "migrate"})

    def test_personal_old_target_is_refused_before_pull_or_maintenance(self):
        self.docker.edition = "personal"
        self.docker.current["capabilities"] = [d.PERSONAL_EDITION_CAPABILITY]
        self.start()
        status = self.controller.status()
        self.assertEqual(status["capabilities"], [d.PERSONAL_EDITION_CAPABILITY])
        self.assertEqual(status["operation"]["errorCode"], "PERSONAL_EDITION_UNSUPPORTED")
        self.assertEqual(self.docker.calls, ["baseline"])
        self.assertFalse(self.journal.hold_file.exists())

    def test_personal_history_rollback_cannot_reopen_access_even_when_schema_matches(self):
        self.docker.edition = "personal"
        self.docker.current["capabilities"] = [d.PERSONAL_EDITION_CAPABILITY]
        self.controller.status()
        self.controller.state["previous"] = release("1.0.0", local=True)
        self.controller.save()
        self.assertEqual(self.controller.status()["rollback"], {"available": False, "version": "1.0.0", "reason": "PERSONAL_EDITION_UNSUPPORTED"})
        with self.assertRaisesRegex(d.UpdateError, "PERSONAL_EDITION_UNSUPPORTED"):
            self.start("rollback", "1.0.0")
        self.assertNotIn("operation", self.journal.read())
        self.assertEqual(self.docker.calls, ["baseline"])

    def test_personal_supported_forward_and_history_rollback_preserve_capability(self):
        self.docker.edition = "personal"
        self.docker.current["capabilities"] = [d.PERSONAL_EDITION_CAPABILITY]
        self.releases.target["capabilities"] = [d.PERSONAL_EDITION_CAPABILITY]
        self.start()
        self.assertTrue(self.controller.status()["rollback"]["available"])
        self.start("rollback", "1.1.0", "1.2.0")
        self.assertEqual(self.controller.status()["current"]["version"], "1.1.0")
        self.assertEqual(self.controller.status()["operation"]["phase"], "completed")

    def test_success_orders_quiescence_backup_gate_and_health(self):
        self.start()
        result = self.controller.status()
        self.assertEqual(result["current"]["version"], "1.2.0")
        self.assertTrue(result["rollback"]["available"])
        self.assertFalse(self.journal.hold_file.exists())
        self.assertEqual(self.docker.calls, ["baseline", "verify", "prepare", "drain", "checkpoint", "stop", "backup", "replace-1.2.0", "healthy-1.2.0"])
        self.assertEqual(self.journal.read()["operation"]["phase"], "completed")

    def test_stale_version_does_not_read_release_or_mutate(self):
        with self.assertRaisesRegex(d.UpdateError, "CURRENT_VERSION_CHANGED"):
            self.start(expected="1.0.0")
        self.assertEqual(self.releases.calls, [])
        self.assertEqual(self.docker.calls, ["baseline"])

    def test_arbitrary_request_fields_rejected(self):
        for extra in ("image", "manifest", "command", "projectDirectory"):
            with self.assertRaises(d.UpdateError):
                self.controller.start({"kind": "upgrade", "version": "1.2.0", "expectedCurrentVersion": "1.1.0", extra: "arbitrary"})
        self.assertEqual(self.docker.calls, [])

    def test_personal_request_binds_required_host_capability(self):
        self.controller.status()
        body = {"kind": "upgrade", "version": "1.2.0", "expectedCurrentVersion": "1.1.0", "requiredCapability": d.PERSONAL_EDITION_CAPABILITY}
        for value in (None, "unknown", [d.PERSONAL_EDITION_CAPABILITY]):
            with self.assertRaisesRegex(d.UpdateError, "UNSUPPORTED_REQUIRED_CAPABILITY"):
                self.controller.start({**body, "requiredCapability": value})
        self.controller.start(body)
        self.controller.task.join(5)
        self.assertEqual(self.controller.status()["operation"]["phase"], "completed")

    def test_schema_change_blocked_before_docker_mutation(self):
        self.releases.target["migrations"][0]["sha256"] = "e" * 64
        self.releases.target["schemaFingerprint"] = d.fingerprint(self.releases.target["migrations"])
        self.start()
        self.assertEqual(self.controller.status()["operation"]["errorCode"], "SCHEMA_CHANGE_REQUIRES_MANUAL_UPDATE")
        self.assertEqual(self.docker.calls, ["baseline"])

    def test_prepare_failure_keeps_old_app_running(self):
        self.docker.fail.add("prepare")
        self.start()
        status = self.controller.status()
        self.assertEqual(status["operation"]["errorCode"], "SIMULATED_PREPARE")
        self.assertFalse(status["recoveryRequired"])
        self.assertNotIn("stop", self.docker.calls)
        self.assertFalse(self.journal.hold_file.exists())

    def test_drain_uncertainty_aborts_untouched_healthy_runtime(self):
        self.docker.fail.add("drain")
        self.start()
        self.assertFalse(self.controller.status()["recoveryRequired"])
        self.assertTrue(self.controller.status()["operation"]["recovered"])
        self.assertFalse(self.journal.hold_file.exists())
        self.assertNotIn("stop", self.docker.calls)
        self.assertNotIn("backup", self.docker.calls)

    def test_failed_backup_restores_source_image_without_database_restore(self):
        self.docker.fail.add("backup")
        self.start()
        status = self.controller.status()
        self.assertTrue(status["operation"]["recovered"])
        self.assertFalse(status["recoveryRequired"])
        self.assertEqual(status["current"]["version"], "1.1.0")
        self.assertEqual(self.docker.calls[-2:], ["replace-1.1.0", "healthy-1.1.0"])
        self.assertFalse(self.journal.hold_file.exists())

    def test_failed_new_health_recovers_source(self):
        self.docker.fail.add("healthy-1.2.0")
        self.start()
        self.assertEqual(self.controller.status()["operation"]["errorCode"], "SIMULATED_HEALTHY-1.2.0")
        self.assertEqual(self.docker.current["version"], "1.1.0")
        self.assertFalse(self.journal.hold_file.exists())

    def test_failed_recovery_keeps_hold_and_recorded_original(self):
        self.docker.fail.update(("healthy-1.2.0", "replace-1.1.0"))
        self.start()
        status = self.controller.status()
        self.assertTrue(status["recoveryRequired"])
        self.assertTrue(status["rollback"]["available"])
        self.assertEqual(status["rollback"]["version"], "1.1.0")
        self.assertTrue(self.journal.hold_file.exists())

    def test_uncertain_docker_timeout_does_not_release_hold_or_race_recovery(self):
        self.docker.fail_codes["stop"] = "DOCKER_COMMAND_TIMEOUT"
        self.start()
        result = self.controller.status()
        self.assertTrue(result["recoveryRequired"])
        self.assertTrue(self.journal.hold_file.exists())
        self.assertNotIn("replace-1.1.0", self.docker.calls)
        self.assertFalse(result["operation"]["recovered"])

    def test_explicit_history_rollback_recovers_failed_replacement(self):
        self.docker.fail.update(("healthy-1.2.0", "replace-1.1.0"))
        self.start()
        self.docker.fail.clear()
        self.start("rollback", "1.1.0", "1.1.0")
        self.assertFalse(self.controller.status()["recoveryRequired"])
        self.assertEqual(self.docker.current["version"], "1.1.0")
        self.assertFalse(self.journal.hold_file.exists())

    def test_foreign_hold_is_never_cleared_on_failed_start(self):
        self.controller.status()
        self.journal.hold("a" * 32)
        self.start()
        self.assertEqual(d.read_json(self.journal.hold_file)["operationId"], "a" * 32)
        self.assertEqual(self.controller.status()["operation"]["errorCode"], "MAINTENANCE_OWNED")
        self.assertNotIn("stop", self.docker.calls)

    def test_rollback_uses_local_history_without_github(self):
        self.start()
        self.releases.calls.clear()
        self.start("rollback", "1.1.0", "1.2.0")
        self.assertEqual(self.controller.status()["current"]["version"], "1.1.0")
        self.assertEqual(self.releases.calls, [])

    def test_arbitrary_old_version_not_a_rollback(self):
        self.start()
        with self.assertRaisesRegex(d.UpdateError, "NO_RECORDED_ROLLBACK"):
            self.start("rollback", "1.0.0", "1.2.0")

    def test_busy_operation_rejected_without_overwriting_journal(self):
        self.controller.status()
        self.docker.block = threading.Event()
        self.controller.start({"kind": "upgrade", "version": "1.2.0", "expectedCurrentVersion": "1.1.0"})
        first = self.controller.status()["operation"]["id"]
        with self.assertRaisesRegex(d.UpdateError, "UPDATE_BUSY"):
            self.controller.start({"kind": "upgrade", "version": "1.2.0", "expectedCurrentVersion": "1.1.0"})
        self.assertEqual(self.controller.status()["operation"]["id"], first)

    def test_slow_private_release_fetch_is_claimed_before_network(self):
        self.controller.status()
        self.releases.block = threading.Event()
        try:
            result = self.controller.start({"kind": "upgrade", "version": "1.2.0", "expectedCurrentVersion": "1.1.0"})
            self.assertTrue(result["operation"]["active"])
            state = self.journal.read()
            self.assertTrue(state["operation"]["active"])
            self.assertIsNone(state["operation"]["target"])
            self.assertNotIn("stop", self.docker.calls)
        finally:
            self.releases.block.set()

    def test_crash_during_release_fetch_does_not_invent_maintenance(self):
        self.controller.adopt()
        state = self.journal.read()
        state["operation"] = {"id": "e" * 32, "kind": "upgrade", "version": "1.2.0", "phase": "validating", "active": True, "source": release(local=True), "target": None, "logs": []}
        self.journal.write(state)
        restarted = d.Controller(self.journal, self.docker, self.releases, REPOSITORY)
        self.assertFalse(restarted.status()["recoveryRequired"])
        self.assertFalse(self.journal.hold_file.exists())

    def test_unadopted_start_never_runs_slow_baseline(self):
        with self.assertRaisesRegex(d.UpdateError, "UNMANAGED_BASELINE"):
            self.controller.start({"kind": "upgrade", "version": "1.2.0", "expectedCurrentVersion": "1.1.0"})
        self.assertEqual(self.docker.calls, [])

    def test_interrupted_operation_never_replays_docker_commands(self):
        self.controller.adopt()
        state = self.journal.read()
        identifier = "e" * 32
        state["operation"] = {"id": identifier, "kind": "upgrade", "version": "1.2.0", "phase": "replacing", "active": True, "source": release(local=True), "target": release("1.2.0"), "logs": []}
        state["recoveryContext"] = {"builds": [release(local=True), release("1.2.0")], "drained": True}
        self.journal.write(state)
        self.docker.calls.clear()
        restarted = d.Controller(self.journal, self.docker, self.releases, REPOSITORY)
        status = restarted.status()
        self.assertEqual(status["operation"]["phase"], "interrupted")
        self.assertFalse(status["operation"]["active"])
        self.assertTrue(status["recoveryRequired"])
        self.assertEqual(self.docker.calls, [])
        self.assertEqual(d.read_json(self.journal.hold_file)["operationId"], identifier)

    def test_recovery_hold_transfer_survives_prior_owner(self):
        self.controller.adopt()
        previous, current = "e" * 32, "f" * 32
        self.journal.hold(previous)
        state = self.journal.read()
        state.update(holdOwner=current, pendingHoldFrom=previous, operation={"id": current, "active": True, "source": release(local=True), "target": release("1.2.0"), "logs": []})
        self.journal.write(state)
        d.Controller(self.journal, self.docker, self.releases, REPOSITORY)
        self.assertEqual(d.read_json(self.journal.hold_file)["operationId"], current)

    def test_unmanaged_baseline_returns_disabled_reason(self):
        self.docker.fail.add("baseline")
        status = self.controller.status()
        self.assertFalse(status["available"])
        self.assertEqual(status["reason"], "SIMULATED_BASELINE")

    def test_journal_rejects_symlink_and_foreign_hold(self):
        self.controller.adopt()
        other = self.root / "outside.json"
        other.write_text('{}')
        self.journal.file.unlink()
        self.journal.file.symlink_to(other)
        with self.assertRaises(d.UpdateError):
            self.journal.write({})
        self.journal.hold("e" * 32)
        with self.assertRaisesRegex(d.UpdateError, "MAINTENANCE_OWNED"):
            self.journal.hold("f" * 32)
        with self.assertRaises(d.UpdateError):
            self.journal.release("f" * 32)


class Response(io.BytesIO):
    status = 200

    def __init__(self, value):
        super().__init__(value if isinstance(value, bytes) else d.encoded(value))


class ReleaseTests(unittest.TestCase):
    def client(self, responses):
        class Opener:
            def __init__(self):
                self.requests = []

            def open(self, request, timeout):
                self.requests.append(request)
                value = responses.pop(0)
                if isinstance(value, Exception):
                    raise value
                return Response(value)
        opener = Opener()
        return d.Releases(REPOSITORY, "private-test-token", opener), opener

    def test_stable_release_asset_is_independently_read(self):
        client, opener = self.client([{"draft": False, "prerelease": False, "tag_name": "v1.2.0", "assets": [{"id": 123, "name": "tuhui-release.json"}]}, release("1.2.0")])
        self.assertEqual(client.version("1.2.0"), release("1.2.0"))
        self.assertEqual(opener.requests[1].full_url, "https://api.github.com/repos/" + REPOSITORY + "/releases/assets/123")

    def test_asset_redirect_strips_private_authorization(self):
        redirect = urllib.error.HTTPError("https://api.github.com/test", 302, "redirect", {"Location": "https://release-assets.githubusercontent.com/example?signature=example"}, None)
        client, opener = self.client([redirect, {}])
        client.request("https://api.github.com/test", asset=True)
        self.assertEqual(opener.requests[0].get_header("Authorization"), "Bearer private-test-token")
        self.assertIsNone(opener.requests[1].get_header("Authorization"))

    def test_redirect_to_credential_thief_rejected(self):
        redirect = urllib.error.HTTPError("https://api.github.com/test", 302, "redirect", {"Location": "https://attacker.example/"}, None)
        client, opener = self.client([redirect])
        with self.assertRaisesRegex(d.UpdateError, "UNTRUSTED_RELEASE_REDIRECT"):
            client.request("https://api.github.com/test", asset=True)
        self.assertEqual(len(opener.requests), 1)

    def test_second_asset_redirect_not_followed(self):
        redirect = urllib.error.HTTPError("https://api.github.com/test", 302, "redirect", {"Location": "https://release-assets.githubusercontent.com/example"}, None)
        client, opener = self.client([redirect, redirect])
        with self.assertRaisesRegex(d.UpdateError, "RELEASE_UNAVAILABLE"):
            client.request("https://api.github.com/test", asset=True)
        self.assertEqual(len(opener.requests), 2)

    def test_prerelease_and_duplicate_assets_rejected(self):
        for value in ({"draft": False, "prerelease": True, "tag_name": "v1.2.0"}, {"draft": False, "prerelease": False, "tag_name": "v1.2.0", "assets": [{"name": "tuhui-release.json", "id": 1}] * 2}):
            client, _ = self.client([value])
            with self.assertRaises(d.UpdateError):
                client.version("1.2.0")

    def test_large_and_non_json_replies_fail_closed(self):
        for value in (b"x" * 262145, b"not JSON"):
            client, _ = self.client([value])
            with self.assertRaises(d.UpdateError):
                client.request("https://api.github.com/test")

    def test_expired_total_budget_never_opens_a_connection(self):
        client, opener = self.client([])
        with self.assertRaisesRegex(d.UpdateError, "RELEASE_TIMEOUT"):
            client.request("https://api.github.com/test", deadline=0)
        self.assertEqual(opener.requests, [])

    def test_timed_out_fetch_cannot_spawn_unbounded_network_threads(self):
        client, _ = self.client([])
        client.fetch_lock.acquire()
        with self.assertRaisesRegex(d.UpdateError, "RELEASE_FETCH_BUSY"):
            client.version("1.2.0")
        client.fetch_lock.release()


class DockerBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        root = Path(self.temporary.name)
        (root / "state").mkdir()
        (root / "run").mkdir()
        self.journal = d.Journal(root / "state", root / "run")
        self.config = {"projectName": "existing-project", "projectDirectory": str(root), "composeFiles": [str(root / "compose.yaml")], "registryDirectory": str(root / "registry"), "drainTimeoutSeconds": 10}
        self.calls = []

        def runner(args, **kwargs):
            self.calls.append((args, kwargs))
            return type("Result", (), {"returncode": 0, "stdout": b""})()
        self.docker = d.Docker(self.config, self.journal, runner)
        self.docker.validate_edition = lambda build: d.require_edition_build("team", build)

    def tearDown(self):
        self.temporary.cleanup()

    def test_fixed_project_compose_order_and_three_service_override(self):
        self.journal.image(release()["image"])
        with patch.object(d, "protected_path"):
            self.docker.compose(["config", "--quiet"])
        args, kwargs = self.calls[0]
        self.assertIn("existing-project", args)
        self.assertEqual(args[-4:], ["--file", str(self.journal.image_file), "config", "--quiet"])
        self.assertEqual(kwargs["env"]["DOCKER_CONFIG"], self.config["registryDirectory"])
        self.assertNotIn("shell", kwargs)

    def test_database_incomplete_history_refuses(self):
        self.docker.container = lambda _service: "a" * 12
        self.docker.json = lambda _args: [{"migration_name": INVENTORY[0]["name"], "checksum": "a" * 64, "finished": False, "rolled_back": False}]
        with self.assertRaisesRegex(d.UpdateError, "DATABASE_MIGRATION_INCOMPLETE"):
            self.docker.database_matches(INVENTORY)

    def test_database_unknown_migration_or_changed_checksum_refuses(self):
        self.docker.container = lambda _service: "a" * 12
        for rows in ([], [{"migration_name": INVENTORY[0]["name"], "checksum": "b" * 64, "finished": True, "rolled_back": False}]):
            self.docker.json = lambda _args, rows=rows: rows
            with self.assertRaisesRegex(d.UpdateError, "DATABASE_MIGRATIONS_MISMATCH"):
                self.docker.database_matches(INVENTORY)

    def test_drain_refuses_unavailable_or_boolean_counts(self):
        self.docker.internal_status = lambda: {"current": release(), "storageSafe": True, "blockingJobs": False, "queuedJobs": 0}
        with self.assertRaisesRegex(d.UpdateError, "INVALID_DRAIN_STATUS"):
            self.docker.drain(release())

    def test_drain_waits_until_all_work_and_uncertainty_end(self):
        states = [{"current": release(), "storageSafe": True, "blockingJobs": 1, "queuedJobs": 0, "maintenance": {"enabled": True, "drained": True, "uncertain": False}}, {"current": release(), "storageSafe": True, "blockingJobs": 0, "queuedJobs": 0, "maintenance": {"enabled": True, "drained": True, "uncertain": False}}]
        self.docker.internal_status = lambda: states.pop(0)
        with patch.object(d.time, "sleep") as wait:
            self.docker.drain(release())
        wait.assert_called_once_with(1)

    def test_recovery_stopped_runtime_needs_durable_drained_evidence(self):
        self.docker.inspect = lambda _service: {"State": {"Status": "exited"}}
        self.docker.internal_status = lambda: (_ for _ in ()).throw(d.UpdateError("NO_APP"))
        self.docker.drain(release(), {"drained": True, "builds": [release()]})
        with self.assertRaisesRegex(d.UpdateError, "NO_APP"):
            self.docker.drain(release(), {"drained": False, "builds": [release()]})

    def test_health_failure_never_sends_raw_command_output(self):
        self.docker.runner = lambda *_args, **_kwargs: type("Result", (), {"returncode": 1, "stdout": b"PRIVATE_PASSWORD"})()
        with self.assertRaisesRegex(d.UpdateError, "DOCKER_COMMAND_FAILED") as result:
            self.docker.run(["inspect", "anything"])
        self.assertNotIn("PRIVATE_PASSWORD", str(result.exception))

    def test_replacement_keeps_migration_gate_and_updates_both_services(self):
        commands = []
        self.docker.compose = lambda args: commands.append(args)
        self.docker.inspect = lambda _service: {"State": {"Status": "exited", "ExitCode": 0}}
        self.docker.image_build = lambda _image: d.build_info(release("1.2.0"))
        self.docker.replace(release("1.2.0"))
        self.assertEqual(commands[0][-1], "migrate")
        self.assertEqual(commands[1][-2:], ["app", "worker"])
        self.assertTrue(all("--no-deps" not in command for command in commands))
        self.assertTrue(all("--no-build" in command for command in commands))

    def test_failed_migration_never_starts_app_or_worker(self):
        commands = []
        self.docker.compose = lambda args: commands.append(args)
        self.docker.inspect = lambda _service: {"State": {"Status": "exited", "ExitCode": 1}}
        self.docker.image_build = lambda _image: d.build_info(release("1.2.0"))
        with self.assertRaisesRegex(d.UpdateError, "MIGRATION_GATE_FAILED"):
            self.docker.replace(release("1.2.0"))
        self.assertEqual(len(commands), 1)

    def test_mutating_compose_never_uses_original_yaml_without_seal(self):
        with self.assertRaisesRegex(d.UpdateError, "SEALED_COMPOSE_REQUIRED"):
            self.docker.compose(["up", "-d", "app"])
        self.assertEqual(self.calls, [])

    def test_sealed_compose_omits_original_yaml_and_env_file(self):
        self.config["envFile"] = "/private/original.env"
        d.atomic_json(self.journal.compose_file, {"services": {}})
        with patch.object(d, "protected_path"):
            self.docker.compose(["stop", "app", "worker"])
        args = self.calls[0][0]
        self.assertNotIn("/private/original.env", args)
        self.assertNotIn(self.config["composeFiles"][0], args)
        self.assertIn(str(self.journal.compose_file), args)


class EditionImageBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        root = Path(self.temporary.name)
        (root / "state").mkdir()
        (root / "run").mkdir()
        self.journal = d.Journal(root / "state", root / "run")
        self.snapshot = {"services": {name: {"environment": {"APP_EDITION": "personal"}} for name in ("app", "worker")}}
        d.atomic_json(self.journal.compose_file, self.snapshot)
        self.docker = d.Docker({}, self.journal)
        self.target = {**release("1.2.0", local=True), "capabilities": [d.PERSONAL_EDITION_CAPABILITY]}
        self.commands = []
        self.docker.compose = lambda args: self.commands.append(args)
        self.docker.inspect = lambda _service: {"State": {"Status": "exited", "ExitCode": 0}}
        self.protected = patch.object(d, "protected_path")
        self.protected.start()

    def tearDown(self):
        self.protected.stop()
        self.temporary.cleanup()

    def test_target_cannot_advertise_capability_absent_from_actual_image(self):
        self.docker.image_build = lambda _image: d.build_info(release("1.2.0", local=True))
        for method in (lambda: self.docker.prepare(self.target, release(local=True)), lambda: self.docker.replace(self.target)):
            with self.assertRaisesRegex(d.UpdateError, "TARGET_IMAGE_BUILD_MISMATCH"):
                method()
        self.assertEqual(self.commands, [])
        self.assertFalse(self.journal.image_file.exists())

    def test_recovery_or_direct_replace_cannot_skip_personal_edition_check(self):
        for target in (release("1.2.0", local=True), release("1.1.0", local=True)):
            with self.assertRaisesRegex(d.UpdateError, "PERSONAL_EDITION_UNSUPPORTED"):
                self.docker.replace(target)
        self.assertFalse(self.journal.image_file.exists())
        self.assertEqual(self.commands, [])

    def test_last_checkpoint_rechecks_mode_before_stopping(self):
        self.snapshot["services"]["worker"]["environment"]["APP_EDITION"] = "team"
        d.atomic_json(self.journal.compose_file, self.snapshot)
        with self.assertRaisesRegex(d.UpdateError, "APP_EDITION_MISMATCH"):
            self.docker.checkpoint(release(local=True), self.target)
        self.assertEqual(self.commands, [])

    def test_personal_supported_image_is_rechecked_before_replacing_both_services(self):
        self.docker.image_build = lambda _image: d.build_info(self.target)
        self.docker.replace(self.target)
        self.assertEqual(self.commands[0][-1], "migrate")
        self.assertEqual(self.commands[1][-2:], ["app", "worker"])

    def test_legacy_seal_gains_explicit_defaults_and_still_matches_running_implicit_defaults(self):
        from test_permissions import fixture
        protected = patch("security.protected_path")
        protected.start()
        self.addCleanup(protected.stop)
        snapshot, containers = fixture()
        self.docker.config.update(projectName="drawing-existing", projectDirectory="/safe/project")
        d.atomic_json(self.journal.compose_file, snapshot)
        self.docker.compose = lambda _args, **_kwargs: d.encoded(d.read_json(self.journal.compose_file))
        self.docker.seal(containers)
        sealed = d.read_json(self.journal.compose_file)
        for name in ("app", "worker"):
            self.assertEqual(sealed["services"][name]["environment"]["APP_EDITION"], "team")
            self.assertEqual(sealed["services"][name]["environment"]["ADMIN_USERNAME"], "admin")
        # Existing running containers legitimately omit both fields. Repeated
        # verification must remain possible after the explicit pin is saved.
        self.docker.seal(containers)
        self.assertEqual(d.read_json(self.journal.compose_file), sealed)


class HTTPParserTests(unittest.TestCase):
    def setUp(self):
        self.body = None
        case = self

        class Controller:
            def status(self):
                return {"protocol": 1, "available": True}

            def start(self, value):
                case.body = value
                return {"protocol": 1, "available": True, "operation": {"active": True}}
        self.handler = d.handler(Controller(), "f" * 64)

    def request(self, method="GET", path="/status", payload=None, headers=None):
        payload = payload.encode() if isinstance(payload, str) else payload or b""
        headers = headers or {"Authorization": "Bearer " + "f" * 64}
        if payload and "Content-Length" not in headers:
            headers["Content-Length"] = str(len(payload))
        raw = (method + " " + path + " HTTP/1.0\r\n" + "\r\n".join(key + ": " + value for key, value in headers.items()) + "\r\n\r\n").encode() + payload
        # The restricted local runtime forbids creating Unix sockets. Exercise
        # BaseHTTPRequestHandler's actual parser without pretending this is a
        # production kernel socket/Docker integration test.
        class StreamSocket:
            def __init__(self):
                self.source, self.output = io.BytesIO(raw), bytearray()

            def makefile(self, *_args):
                return self.source

            def sendall(self, value):
                self.output.extend(value)

            def settimeout(self, _timeout):
                pass
        stream = StreamSocket()
        self.handler(stream, ("localhost", 0), object())
        response_headers, body = bytes(stream.output).split(b"\r\n\r\n", 1)
        status = int(response_headers.split(b" ", 2)[1])
        return status, json.loads(body)

    def test_unauthenticated_socket_client_cannot_operate(self):
        status, body = self.request(headers={"Authorization": "Bearer wrong"})
        self.assertEqual((status, body["code"]), (401, "UNAUTHORIZED"))

    def test_status_and_async_operation_http(self):
        self.assertEqual(self.request()[0], 200)
        value = {"kind": "upgrade", "version": "1.2.0", "expectedCurrentVersion": "1.1.0"}
        status, body = self.request("POST", "/operations", d.encoded(value), {"Authorization": "Bearer " + "f" * 64, "Content-Type": "application/json"})
        self.assertEqual(status, 202)
        self.assertEqual(self.body, value)

    def test_query_string_and_wrong_method_not_routes(self):
        self.assertEqual(self.request(path="/status?token=secret")[0], 404)
        self.assertEqual(self.request("DELETE")[0], 405)

    def test_oversized_request_rejected_before_json(self):
        status, body = self.request("POST", "/operations", "x" * 4097, {"Authorization": "Bearer " + "f" * 64, "Content-Type": "application/json"})
        self.assertEqual((status, body["code"]), (413, "BODY_TOO_LARGE"))

    def test_compressed_or_chunked_body_rejected(self):
        status, _ = self.request("POST", "/operations", "{}", {"Authorization": "Bearer " + "f" * 64, "Content-Type": "application/json", "Transfer-Encoding": "chunked"})
        self.assertEqual(status, 400)


if __name__ == "__main__":
    unittest.main()
