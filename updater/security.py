"""Root-owned deployment inputs and a sealed, running-instance Compose baseline.

Never include rejected input values in errors: a rendered configuration contains
database credentials and encryption keys. The controller translates fixed codes.
"""
import copy
import os
from pathlib import Path
import stat
import shlex


class SecurityError(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def check(condition, code):
    if not condition:
        raise SecurityError(code)


def protected_path(value, *, directory=False, private=False):
    """Reject writable/unowned ancestors as well as unsafe leaf files.

    Checking only the leaf is insufficient: an unprivileged owner of its parent
    could replace a perfectly root-owned Compose file between invocations.
    """
    check(isinstance(value, (str, Path)), "UNSAFE_DEPLOYMENT_PATH")
    path = Path(value)
    check(path.is_absolute() and str(path) == str(value) == os.path.normpath(str(value)), "UNSAFE_DEPLOYMENT_PATH")
    for index, part in enumerate((path, *path.parents)):
        info = part.lstat()
        check(not stat.S_ISLNK(info.st_mode), "UNSAFE_DEPLOYMENT_PATH")
        check(info.st_uid == 0 and not info.st_mode & 0o022, "UNSAFE_DEPLOYMENT_PERMISSIONS")
        check((stat.S_ISDIR(info.st_mode) if index or directory else stat.S_ISREG(info.st_mode)), "UNSAFE_DEPLOYMENT_PATH")
        if not index and private:
            check(not info.st_mode & 0o027, "UNSAFE_PRIVATE_FILE_PERMISSIONS")
    return path


SERVICES = frozenset(("app", "worker", "migrate", "postgres", "redis"))
CRITICAL_ENVIRONMENT = ("JWT_SECRET", "API_CONFIG_ENCRYPTION_KEY", "DATABASE_URL", "UPLOAD_DIR", "VIDEO_UPLOAD_DIR")
HOST_FEATURES = ("privileged", "pid", "ipc", "network_mode", "volumes_from", "devices", "device_cgroup_rules", "cap_add", "use_api_socket")


def environment(values):
    check(isinstance(values, list), "INVALID_RUNNING_ENVIRONMENT")
    result = {}
    for item in values:
        check(isinstance(item, str) and "=" in item, "INVALID_RUNNING_ENVIRONMENT")
        key, value = item.split("=", 1)
        check(key not in result, "INVALID_RUNNING_ENVIRONMENT")
        result[key] = value
    return result


def network_names(service, snapshot):
    declared = service.get("networks") or {"default": None}
    check(isinstance(declared, dict), "INVALID_COMPOSE_NETWORKS")
    definitions = snapshot.get("networks", {})
    check(isinstance(definitions, dict), "INVALID_COMPOSE_NETWORKS")
    result = set()
    for logical in declared:
        definition = definitions.get(logical)
        check(isinstance(definition, dict) and isinstance(definition.get("name"), str) and definition["name"], "UNRESOLVED_COMPOSE_NETWORK")
        result.add(definition["name"])
    return result


def ports_match(service, container):
    expected = []
    declared = service.get("ports") or []
    check(isinstance(declared, list), "INVALID_COMPOSE_PORTS")
    for entry in declared:
        check(isinstance(entry, dict), "UNRESOLVED_COMPOSE_PORT")
        target, published = entry.get("target"), str(entry.get("published", ""))
        check(type(target) is int and 1 <= target <= 65535 and published.isdecimal() and 1 <= int(published) <= 65535, "UNRESOLVED_COMPOSE_PORT")
        expected.append((str(target) + "/" + entry.get("protocol", "tcp"), entry.get("host_ip", ""), str(int(published))))
    actual = []
    bindings = container.get("HostConfig", {}).get("PortBindings") or {}
    check(isinstance(bindings, dict), "INVALID_RUNNING_PORTS")
    for port, entries in bindings.items():
        for entry in entries or []:
            actual.append((port, entry.get("HostIp", ""), entry.get("HostPort", "")))
    check(sorted(expected) == sorted(actual), "COMPOSE_PORTS_CHANGED")


def mounts_match(service, container, snapshot, required):
    declared = service.get("volumes") or []
    check(isinstance(declared, list), "INVALID_COMPOSE_MOUNTS")
    actual = container.get("Mounts", [])
    check(isinstance(actual, list), "INVALID_RUNNING_MOUNTS")
    targets = set()
    for mount in declared:
        check(isinstance(mount, dict) and mount.get("type") in ("volume", "bind"), "UNSUPPORTED_COMPOSE_MOUNT")
        target = mount.get("target")
        check(isinstance(target, str) and target.startswith("/") and target not in targets, "INVALID_COMPOSE_MOUNT")
        targets.add(target)
        observed = [item for item in actual if item.get("Destination") == target]
        check(len(observed) == 1 and observed[0].get("Type") == mount["type"], "COMPOSE_STORAGE_CHANGED")
        observed = observed[0]
        check(observed.get("RW") is (not mount.get("read_only", False)), "COMPOSE_STORAGE_CHANGED")
        if mount["type"] == "volume":
            definition = snapshot.get("volumes", {}).get(mount.get("source"))
            check(isinstance(definition, dict) and isinstance(definition.get("name"), str), "UNRESOLVED_COMPOSE_VOLUME")
            check(not definition.get("driver_opts") and definition.get("driver", "local") == "local", "UNSUPPORTED_VOLUME_DRIVER")
            check(definition["name"] == observed.get("Name"), "COMPOSE_STORAGE_CHANGED")
        else:
            source = mount.get("source")
            check(isinstance(source, str) and source.startswith("/") and str(Path(source)) == os.path.normpath(source), "UNRESOLVED_COMPOSE_BIND")
            check(source == observed.get("Source"), "COMPOSE_STORAGE_CHANGED")
            check(not source.endswith("/docker.sock") and source != "/", "UNSAFE_COMPOSE_BIND")
        if target in required:
            check(observed.get("RW") is True, "PERSISTENT_STORAGE_READ_ONLY")
    check(set(required).issubset(targets), "PERSISTENT_STORAGE_NOT_DECLARED")


def seal_command(service, key, actual, service_name):
    """Compose null/absent inherits; empty explicitly clears; strings are argv.

    The sealed file always contains the observed argv, so no future Compose
    string parser or image-default change can alter what was validated here.
    """
    try:
        check(actual is None or isinstance(actual, list) and all(isinstance(item, str) for item in actual), "INVALID_RUNNING_COMMAND")
        observed = [] if actual is None else actual
        declared = service.get(key)
        if declared is not None:
            if isinstance(declared, str):
                try:
                    declared = shlex.split(declared, posix=True)
                except ValueError as error:
                    raise SecurityError("COMPOSE_COMMAND_CHANGED") from error
            check(isinstance(declared, list) and all(isinstance(item, str) for item in declared) and declared == observed, "COMPOSE_COMMAND_CHANGED")
        service[key] = copy.deepcopy(observed)
    except SecurityError as error:
        # Only fixed field/service names, never command arguments or secrets.
        error.service, error.field = service_name, key
        raise


def validate_snapshot(snapshot, containers, project_name, project_directory):
    """Validate fully rendered Compose JSON against the actual running instance.

    The returned object is sealed in a root-private file and is the *only* base
    Compose input used by subsequent mutations. Original YAML/includes/env files
    must never be reopened for an unattended operation after this point.
    """
    check(isinstance(snapshot, dict) and snapshot.get("name") == project_name, "COMPOSE_PROJECT_CHANGED")
    check(isinstance(snapshot.get("services"), dict) and set(snapshot["services"]) == SERVICES, "UNSUPPORTED_COMPOSE_SERVICES")
    check(isinstance(containers, dict) and SERVICES.issubset(containers), "MISSING_RUNNING_SERVICE")
    check(not snapshot.get("include") and not snapshot.get("configs") and not snapshot.get("secrets"), "UNSUPPORTED_COMPOSE_DEPENDENCY")
    protected_path(project_directory, directory=True)
    result = copy.deepcopy(snapshot)
    app_image = containers["app"].get("Image")
    check(app_image == containers["worker"].get("Image"), "API_WORKER_IMAGE_MISMATCH")
    for name, service in result["services"].items():
        check(isinstance(service, dict), "INVALID_COMPOSE_SERVICE")
        container = containers[name]
        check(isinstance(container, dict), "INVALID_RUNNING_SERVICE")
        # Once sealed, database/Redis image IDs must not silently drift. Reusing
        # an older sealed database image after a manual infrastructure upgrade
        # could make the next application update downgrade PostgreSQL in place.
        declared_image = service.get("image")
        if name in ("postgres", "redis") and isinstance(declared_image, str) and declared_image.startswith("sha256:"):
            check(declared_image == container.get("Image"), "COMPOSE_INFRASTRUCTURE_IMAGE_CHANGED")
        labels = container.get("Config", {}).get("Labels", {})
        check(labels.get("com.docker.compose.project") == project_name and labels.get("com.docker.compose.service") == name, "COMPOSE_SERVICE_IDENTITY_CHANGED")
        check(not service.get("env_file") and not service.get("extends") and not service.get("configs") and not service.get("secrets") and not service.get("profiles"), "UNRESOLVED_COMPOSE_DEPENDENCY")
        check(not any(service.get(key) for key in HOST_FEATURES), "UNSUPPORTED_HOST_FEATURE")
        check(not container.get("HostConfig", {}).get("Privileged"), "UNSUPPORTED_HOST_FEATURE")
        for key, actual_key in (("command", "Cmd"), ("entrypoint", "Entrypoint")):
            seal_command(service, key, container.get("Config", {}).get(actual_key), name)
        if "user" in service:
            check(service["user"] == container.get("Config", {}).get("User"), "COMPOSE_USER_CHANGED")
        declared = service.get("environment") or {}
        check(isinstance(declared, dict), "UNRESOLVED_COMPOSE_ENVIRONMENT")
        running = environment(container.get("Config", {}).get("Env", []))
        for key, value in declared.items():
            check(isinstance(value, str) and key in running and value == running[key], "COMPOSE_ENVIRONMENT_CHANGED")
        if name in ("app", "worker"):
            for key in CRITICAL_ENVIRONMENT:
                check(key in running and running[key], "MISSING_CRITICAL_ENVIRONMENT")
                declared[key] = running[key]
        service["environment"] = declared
        required = ("/data",) if name in ("app", "worker", "redis") else ("/var/lib/postgresql/data",) if name == "postgres" else ()
        mounts_match(service, container, result, required)
        check(network_names(service, result) == set(container.get("NetworkSettings", {}).get("Networks", {})), "COMPOSE_NETWORKS_CHANGED")
        ports_match(service, container)
        image = app_image if name in ("app", "worker", "migrate") else container.get("Image")
        check(isinstance(image, str) and len(image) == 71 and image.startswith("sha256:") and all(char in "0123456789abcdef" for char in image[7:]), "INVALID_RUNNING_IMAGE")
        service["image"] = image
        service.pop("build", None)
        service.pop("pull_policy", None)
    return result
