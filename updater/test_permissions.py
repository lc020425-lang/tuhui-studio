"""Security boundaries for root deployment inputs and the sealed Compose baseline.

No Docker daemon, root filesystem mutation, or production credentials are used.
"""
import copy
import os
from pathlib import Path
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import security as s

if os.name == "posix":
    import install as installer


class ProtectedPathTests(unittest.TestCase):
    path = "/safe/project/compose.yaml"

    def metadata(self, changes=None):
        changes = changes or {}

        def lookup(path):
            value = {"st_uid": 0, "st_mode": (stat.S_IFREG | 0o640) if str(path) == self.path else stat.S_IFDIR | 0o755}
            value.update(changes.get(str(path), {}))
            return SimpleNamespace(**value)
        return lookup

    def test_accepts_root_protected_file_and_parents(self):
        with patch.object(Path, "lstat", self.metadata()):
            self.assertEqual(s.protected_path(self.path, private=True), Path(self.path))

    def test_rejects_writable_leaf_or_any_parent(self):
        for path in (self.path, "/safe/project", "/safe", "/"):
            with self.subTest(path=path):
                mode = (stat.S_IFREG if path == self.path else stat.S_IFDIR) | 0o777
                with patch.object(Path, "lstat", self.metadata({path: {"st_mode": mode}})):
                    with self.assertRaisesRegex(s.SecurityError, "UNSAFE_DEPLOYMENT_PERMISSIONS"):
                        s.protected_path(self.path)

    def test_rejects_non_root_leaf_or_replaceable_parent(self):
        for path in (self.path, "/safe/project"):
            with patch.object(Path, "lstat", self.metadata({path: {"st_uid": 1000}})):
                with self.assertRaisesRegex(s.SecurityError, "UNSAFE_DEPLOYMENT_PERMISSIONS"):
                    s.protected_path(self.path)

    def test_rejects_symlink_leaf_or_parent(self):
        for path in (self.path, "/safe/project"):
            with patch.object(Path, "lstat", self.metadata({path: {"st_mode": stat.S_IFLNK | 0o777}})):
                with self.assertRaisesRegex(s.SecurityError, "UNSAFE_DEPLOYMENT_PATH"):
                    s.protected_path(self.path)

    def test_private_file_cannot_be_world_readable(self):
        with patch.object(Path, "lstat", self.metadata({self.path: {"st_mode": stat.S_IFREG | 0o644}})):
            with self.assertRaisesRegex(s.SecurityError, "UNSAFE_PRIVATE_FILE_PERMISSIONS"):
                s.protected_path(self.path, private=True)

    def test_rejects_noncanonical_or_relative_paths(self):
        for path in ("relative.yaml", "/safe/../project/compose.yaml", "/safe//project/compose.yaml"):
            with self.assertRaisesRegex(s.SecurityError, "UNSAFE_DEPLOYMENT_PATH"):
                s.protected_path(path)


@unittest.skipUnless(os.name == "posix", "安装目录权限仅适用于 POSIX，须在 Linux 运行")
class InstallDirectoryTests(unittest.TestCase):
    def test_rejects_replaceable_parent_before_any_install_mutation(self):
        directory = Path("/opt/tuhui-updater")
        for changed_path, attributes in (("/opt", {"st_mode": stat.S_IFDIR | 0o777}),
                                         ("/opt", {"st_uid": 1000}),
                                         ("/", {"st_mode": stat.S_IFLNK | 0o777})):
            def metadata(path):
                values = {"st_uid": 0, "st_mode": stat.S_IFDIR | 0o755}
                if str(path) == changed_path:
                    values.update(attributes)
                return SimpleNamespace(**values)
            with self.subTest(path=changed_path, attributes=attributes), patch.object(Path, "lstat", metadata), patch.object(Path, "mkdir") as mkdir, patch.object(installer.os, "chmod") as chmod, patch.object(installer.os, "chown") as chown:
                with self.assertRaises(s.SecurityError):
                    installer.prepare_install_directory(directory, 0o755, 0)
                mkdir.assert_not_called()
                chmod.assert_not_called()
                chown.assert_not_called()

    def test_rejects_unsafe_existing_install_directory_instead_of_repairing_blindly(self):
        directory = Path("/opt/tuhui-updater")
        for mode in (stat.S_IFDIR | 0o777, stat.S_IFLNK | 0o777):
            def metadata(path):
                return SimpleNamespace(st_uid=0, st_mode=mode if path == directory else stat.S_IFDIR | 0o755)
            with self.subTest(mode=mode), patch.object(Path, "lstat", metadata), patch.object(Path, "exists", return_value=True), patch.object(installer.os, "chmod") as chmod, patch.object(installer.os, "chown") as chown:
                with self.assertRaises(s.SecurityError):
                    installer.prepare_install_directory(directory, 0o755, 0)
                chmod.assert_not_called()
                chown.assert_not_called()

    def test_safe_parent_allows_fixed_directory_mode_and_owner(self):
        directory = Path("/opt/tuhui-updater")
        with patch.object(installer, "protected_path") as protect, patch.object(Path, "exists", return_value=False), patch.object(Path, "is_symlink", return_value=False), patch.object(Path, "mkdir") as mkdir, patch.object(installer.os, "chmod") as chmod, patch.object(installer.os, "chown") as chown:
            installer.prepare_install_directory(directory, 0o755, 0)
        protect.assert_called_once_with(directory.parent, directory=True)
        mkdir.assert_called_once_with(mode=0o755, parents=False)
        chmod.assert_called_once_with(directory, 0o755)
        chown.assert_called_once_with(directory, 0, 0)


def fixture():
    project = "drawing-existing"
    snapshot = {"name": project, "services": {}, "volumes": {}, "networks": {"default": {"name": project + "_default"}}}
    containers = {}
    shared = {key: "runtime-" + key for key in s.CRITICAL_ENVIRONMENT}
    for name in sorted(s.SERVICES):
        service = {"image": "original:tag", "environment": copy.deepcopy(shared) if name in ("app", "worker", "migrate") else {}, "networks": {"default": None}}
        image = "sha256:" + ("a" if name in ("app", "worker") else "b") * 64
        container = {"Image": image, "Config": {"Env": [key + "=" + value for key, value in service["environment"].items()], "Labels": {"com.docker.compose.project": project, "com.docker.compose.service": name}, "User": "node" if name in ("app", "worker", "migrate") else "", "Cmd": ["node", "dist/server.js"], "Entrypoint": ["tini", "--"]}, "Mounts": [], "HostConfig": {"PortBindings": {}, "Privileged": False}, "NetworkSettings": {"Networks": {project + "_default": {}}}}
        if name != "migrate":
            source = "media" if name in ("app", "worker") else name
            target = "/var/lib/postgresql/data" if name == "postgres" else "/data"
            volume_name = project + "_" + source
            snapshot["volumes"][source] = {"name": volume_name}
            service["volumes"] = [{"type": "volume", "source": source, "target": target}]
            container["Mounts"] = [{"Type": "volume", "Name": volume_name, "Source": "/var/lib/docker/volumes/" + volume_name + "/_data", "Destination": target, "RW": True}]
        if name == "app":
            service["build"] = {"context": "/safe/project"}
            service["ports"] = [{"target": 3001, "published": "3001", "host_ip": "127.0.0.1", "protocol": "tcp", "mode": "ingress"}]
            container["HostConfig"]["PortBindings"] = {"3001/tcp": [{"HostIp": "127.0.0.1", "HostPort": "3001"}]}
        snapshot["services"][name], containers[name] = service, container
    return snapshot, containers


class SealedComposeTests(unittest.TestCase):
    def setUp(self):
        self.snapshot, self.containers = fixture()
        self.protected = patch.object(s, "protected_path", lambda value, **_kwargs: Path(value))
        self.protected.start()
        self.addCleanup(self.protected.stop)

    def validate(self):
        return s.validate_snapshot(self.snapshot, self.containers, "drawing-existing", "/safe/project")

    def test_original_running_instance_seals_images_and_removes_build(self):
        value = self.validate()
        self.assertNotIn("build", value["services"]["app"])
        for name in s.SERVICES:
            expected = self.containers["app"]["Image"] if name == "migrate" else self.containers[name]["Image"]
            self.assertEqual(value["services"][name]["image"], expected)
            self.assertEqual(value["services"][name]["command"], self.containers[name]["Config"]["Cmd"])
            self.assertEqual(value["services"][name]["entrypoint"], self.containers[name]["Config"]["Entrypoint"])
        self.assertEqual(self.snapshot["services"]["app"]["image"], "original:tag")

    def test_compose_null_command_and_entrypoint_inherit_and_pin_observed_argv(self):
        for service in self.snapshot["services"].values():
            service.update(command=None, entrypoint=None)
        value = self.validate()
        for name in s.SERVICES:
            self.assertEqual(value["services"][name]["command"], self.containers[name]["Config"]["Cmd"])
            self.assertEqual(value["services"][name]["entrypoint"], self.containers[name]["Config"]["Entrypoint"])

    def test_compose_quoted_string_equivalent_to_observed_argv_is_sealed_as_array(self):
        service = self.snapshot["services"]["worker"]
        service["command"] = "node 'dist/worker.js'"
        self.containers["worker"]["Config"]["Cmd"] = ["node", "dist/worker.js"]
        value = self.validate()
        self.assertEqual(value["services"]["worker"]["command"], ["node", "dist/worker.js"])

    def test_explicit_empty_cannot_erase_nonempty_running_command(self):
        for declared in ([], ""):
            self.snapshot["services"]["app"]["command"] = declared
            with self.assertRaisesRegex(s.SecurityError, "COMPOSE_COMMAND_CHANGED"):
                self.validate()

    def test_empty_command_matches_null_or_empty_observed_cmd(self):
        self.snapshot["services"]["app"]["command"] = []
        self.snapshot["services"]["app"]["entrypoint"] = ""
        self.containers["app"]["Config"].update(Cmd=None, Entrypoint=[])
        value = self.validate()
        self.assertEqual(value["services"]["app"]["command"], [])
        self.assertEqual(value["services"]["app"]["entrypoint"], [])

    def test_command_mismatch_diagnostic_has_only_service_and_field(self):
        self.snapshot["services"]["redis"]["command"] = ["wrong-command-with-private-value"]
        with self.assertRaisesRegex(s.SecurityError, "COMPOSE_COMMAND_CHANGED") as raised:
            self.validate()
        self.assertEqual((raised.exception.service, raised.exception.field), ("redis", "command"))
        self.assertNotIn("private-value", str(raised.exception))

    def test_sealed_inherited_commands_cannot_drift_on_later_validation(self):
        value = self.validate()
        self.containers["worker"]["Config"]["Cmd"] = ["sh", "-c", "changed"]
        with self.assertRaisesRegex(s.SecurityError, "COMPOSE_COMMAND_CHANGED"):
            s.validate_snapshot(value, self.containers, "drawing-existing", "/safe/project")

    def test_different_project_or_extra_service_refuses(self):
        self.snapshot["name"] = "another-project"
        with self.assertRaisesRegex(s.SecurityError, "COMPOSE_PROJECT_CHANGED"):
            self.validate()
        self.snapshot["name"] = "drawing-existing"
        self.snapshot["services"]["unrelated"] = {}
        with self.assertRaisesRegex(s.SecurityError, "UNSUPPORTED_COMPOSE_SERVICES"):
            self.validate()

    def test_changed_database_or_media_volume_refuses_before_mutation(self):
        for volume in ("postgres", "media", "redis"):
            snapshot, containers = fixture()
            snapshot["volumes"][volume]["name"] = "fresh-empty-volume"
            with self.assertRaisesRegex(s.SecurityError, "COMPOSE_STORAGE_CHANGED"):
                s.validate_snapshot(snapshot, containers, "drawing-existing", "/safe/project")

    def test_manual_database_or_redis_image_change_requires_manual_reseal(self):
        sealed = self.validate()
        for name in ("postgres", "redis"):
            containers = copy.deepcopy(self.containers)
            containers[name]["Image"] = "sha256:" + "f" * 64
            with self.assertRaisesRegex(s.SecurityError, "COMPOSE_INFRASTRUCTURE_IMAGE_CHANGED"):
                s.validate_snapshot(sealed, containers, "drawing-existing", "/safe/project")

    def test_changed_bind_directory_or_writability_refuses(self):
        app = self.snapshot["services"]["app"]
        app["volumes"] = [{"type": "bind", "source": "/srv/old-media", "target": "/data"}]
        self.containers["app"]["Mounts"] = [{"Type": "bind", "Source": "/srv/old-media", "Destination": "/data", "RW": True}]
        self.validate()
        app["volumes"][0]["source"] = "/srv/new-empty-media"
        with self.assertRaisesRegex(s.SecurityError, "COMPOSE_STORAGE_CHANGED"):
            self.validate()
        app["volumes"][0]["source"] = "/srv/old-media"
        app["volumes"][0]["read_only"] = True
        with self.assertRaisesRegex(s.SecurityError, "COMPOSE_STORAGE_CHANGED"):
            self.validate()

    def test_missing_persistent_mount_refuses(self):
        self.snapshot["services"]["postgres"]["volumes"] = []
        with self.assertRaisesRegex(s.SecurityError, "PERSISTENT_STORAGE_NOT_DECLARED"):
            self.validate()

    def test_changed_secret_storage_or_database_environment_refuses(self):
        for key in s.CRITICAL_ENVIRONMENT:
            snapshot, containers = fixture()
            snapshot["services"]["worker"]["environment"][key] = "changed-runtime-value"
            with self.assertRaisesRegex(s.SecurityError, "COMPOSE_ENVIRONMENT_CHANGED") as result:
                s.validate_snapshot(snapshot, containers, "drawing-existing", "/safe/project")
            self.assertNotIn("changed-runtime-value", str(result.exception))

    def test_image_default_environment_is_preserved_explicitly(self):
        for name in ("app", "worker"):
            self.snapshot["services"][name].pop("environment")
        result = self.validate()
        for name in ("app", "worker"):
            self.assertEqual(set(result["services"][name]["environment"]), set(s.CRITICAL_ENVIRONMENT))

    def test_changed_network_or_public_port_refuses(self):
        self.snapshot["networks"]["default"]["name"] = "another-network"
        with self.assertRaisesRegex(s.SecurityError, "COMPOSE_NETWORKS_CHANGED"):
            self.validate()
        self.snapshot["networks"]["default"]["name"] = "drawing-existing_default"
        self.snapshot["services"]["app"]["ports"][0]["host_ip"] = "0.0.0.0"
        with self.assertRaisesRegex(s.SecurityError, "COMPOSE_PORTS_CHANGED"):
            self.validate()

    def test_unresolved_file_dependencies_are_not_sealed(self):
        for field in ("env_file", "extends", "configs", "secrets"):
            snapshot, containers = fixture()
            snapshot["services"]["app"][field] = ["unresolved-private-file"]
            with self.assertRaisesRegex(s.SecurityError, "UNRESOLVED_COMPOSE_DEPENDENCY"):
                s.validate_snapshot(snapshot, containers, "drawing-existing", "/safe/project")

    def test_host_features_new_binds_and_commands_refuse(self):
        for field, value in (("privileged", True), ("pid", "host"), ("devices", ["/dev/sda"]), ("cap_add", ["SYS_ADMIN"])):
            snapshot, containers = fixture()
            snapshot["services"]["app"][field] = value
            with self.assertRaisesRegex(s.SecurityError, "UNSUPPORTED_HOST_FEATURE"):
                s.validate_snapshot(snapshot, containers, "drawing-existing", "/safe/project")
        self.snapshot["services"]["app"]["volumes"].append({"type": "bind", "source": "/", "target": "/host"})
        with self.assertRaisesRegex(s.SecurityError, "COMPOSE_STORAGE_CHANGED"):
            self.validate()
        self.snapshot["services"]["app"]["volumes"].pop()
        self.snapshot["services"]["app"]["command"] = ["sh", "-c", "different-command"]
        with self.assertRaisesRegex(s.SecurityError, "COMPOSE_COMMAND_CHANGED"):
            self.validate()


if __name__ == "__main__":
    unittest.main()
