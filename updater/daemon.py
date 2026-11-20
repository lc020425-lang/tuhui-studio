#!/usr/bin/env python3
"""Independent, deliberately narrow Docker Compose release controller.

The web application receives a Unix socket, never the Docker socket. This daemon
keeps its journal outside the containers it replaces. No shell/user command API
exists; schema-changing releases require a separately reviewed manual upgrade.
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import http.server
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socketserver
import stat
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from security import SecurityError, protected_path, validate_snapshot, environment as container_environment

VERSION = re.compile(r"^(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})$")
HEX40 = re.compile(r"^[a-f0-9]{40}$")
HEX64 = re.compile(r"^[a-f0-9]{64}$")
LOCAL_IMAGE = re.compile(r"^sha256:[a-f0-9]{64}$")
PROJECT = re.compile(r"^[a-z0-9][a-z0-9_-]{0,62}$")
REPOSITORY = re.compile(r"^[a-z0-9][a-z0-9-]{0,38}/[a-z0-9][a-z0-9._-]{0,99}$")
BUILD_KEYS = ("version", "revision", "builtAt", "schemaFingerprint", "dataEpoch", "buildType", "migrations")
MANIFEST_KEYS = frozenset(("format", "image", *BUILD_KEYS))
PERSONAL_EDITION_CAPABILITY = "personal-edition-v1"
PHASE_MESSAGES = {
    "queued": "操作已登记", "pulling": "正在拉取固定摘要镜像",
    "validating": "正在核对发布、镜像与数据库迁移记录",
    "draining": "正在等待现有任务结束，新增业务已暂停",
    "backup": "正在创建 PostgreSQL 备份并保存部署配置",
    "replacing": "正在切换同版本 API 与 Worker",
    "health": "正在核对 API、Worker、数据库和版本",
    "completed": "操作完成，业务已恢复", "recovering": "正在恢复原镜像，保留当前数据",
    "failed": "操作未完成，请查看安全错误代码", "interrupted": "更新器中断，维护保持，需执行恢复",
}


class UpdateError(Exception):
    def __init__(self, code: str, status: int = 409):
        super().__init__(code)
        self.code, self.status = code, status


def require(ok, code="INVALID_REQUEST", status=409):
    if not ok:
        raise UpdateError(code, status)


def encoded(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def fingerprint(inventory):
    return hashlib.sha256(encoded(inventory)).hexdigest()


def migration_inventory(items):
    require(isinstance(items, list) and 0 < len(items) <= 1000, "INVALID_MIGRATION_INVENTORY")
    names = []
    for item in items:
        require(isinstance(item, dict) and set(item) == {"name", "sha256"} and isinstance(item["name"], str) and re.fullmatch(r"[0-9A-Za-z_-]{1,128}", item["name"]) and isinstance(item["sha256"], str) and HEX64.fullmatch(item["sha256"]), "INVALID_MIGRATION_INVENTORY")
        names.append(item["name"])
    require(names == sorted(names) and len(names) == len(set(names)), "INVALID_MIGRATION_INVENTORY")
    return items


def valid_version(value):
    return isinstance(value, str) and VERSION.fullmatch(value) is not None


def compare_version(a, b):
    require(valid_version(a) and valid_version(b), "INVALID_VERSION", 400)
    left, right = tuple(map(int, a.split("."))), tuple(map(int, b.split(".")))
    return (left > right) - (left < right)


def build_info(value):
    require(isinstance(value, dict), "INVALID_BUILD")
    require(type(value.get("format")) is int and value["format"] == 1, "INVALID_BUILD")
    require(valid_version(value.get("version")), "INVALID_BUILD")
    require(isinstance(value.get("revision"), str) and HEX40.fullmatch(value["revision"]), "INVALID_BUILD")
    require(isinstance(value.get("schemaFingerprint"), str) and HEX64.fullmatch(value["schemaFingerprint"]), "INVALID_BUILD")
    require(value.get("dataEpoch") == "postgres-v1", "UNSUPPORTED_DATA_EPOCH")
    require(value.get("buildType") in ("release", "source"), "INVALID_BUILD")
    require(fingerprint(migration_inventory(value.get("migrations"))) == value["schemaFingerprint"], "BUILD_MIGRATIONS_MISMATCH")
    stamp = value.get("builtAt")
    require(isinstance(stamp, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z", stamp), "INVALID_BUILD")
    try:
        time.strptime(stamp.split(".")[0].removesuffix("Z"), "%Y-%m-%dT%H:%M:%S")
    except ValueError as error:
        raise UpdateError("INVALID_BUILD") from error
    capabilities = value.get("capabilities", [])
    require(isinstance(capabilities, list) and len(capabilities) <= 32 and all(isinstance(item, str) and re.fullmatch(r"[a-z][a-z0-9-]{0,63}", item) for item in capabilities), "INVALID_BUILD_CAPABILITIES")
    require(capabilities == sorted(set(capabilities)), "INVALID_BUILD_CAPABILITIES")
    return {**{key: value[key] for key in BUILD_KEYS}, **({"capabilities": list(capabilities)} if "capabilities" in value else {})}


def manifest(value, repository, *, local=False):
    require(isinstance(value, dict) and set(value) in (MANIFEST_KEYS, MANIFEST_KEYS | {"capabilities"}) and type(value.get("format")) is int and value["format"] == 1, "INVALID_MANIFEST")
    build = build_info(value)
    require(local or build["buildType"] == "release", "UNPUBLISHED_SOURCE_BUILD")
    image = value.get("image")
    require(isinstance(image, str), "INVALID_IMAGE")
    prefix = "ghcr.io/" + repository + "@sha256:"
    require((image.startswith(prefix) and HEX64.fullmatch(image[len(prefix):])) or (local and LOCAL_IMAGE.fullmatch(image)), "INVALID_IMAGE")
    return {"format": 1, **build, "image": image}


def same_build(a, b):
    return isinstance(a, dict) and isinstance(b, dict) and all(a.get(key) == b.get(key) for key in BUILD_KEYS) and a.get("capabilities", []) == b.get("capabilities", [])


def snapshot_edition(snapshot):
    """Only the sealed runtime policy determines whether an older image is safe."""
    require(isinstance(snapshot, dict) and isinstance(snapshot.get("services"), dict), "INVALID_COMPOSE_CONFIGURATION")
    editions, owners = [], []
    for name in ("app", "worker"):
        service = snapshot["services"].get(name)
        require(isinstance(service, dict) and isinstance(service.get("environment"), dict), "INVALID_COMPOSE_CONFIGURATION")
        raw = service["environment"].get("APP_EDITION")
        edition = "team" if raw is None or raw == "" else raw
        require(edition in ("team", "personal"), "INVALID_APP_EDITION")
        editions.append(edition)
        owners.append(service["environment"].get("ADMIN_USERNAME") or "admin")
    require(editions[0] == editions[1], "APP_EDITION_MISMATCH")
    if editions[0] == "personal":
        require(all(isinstance(owner, str) and 1 <= len(owner) <= 64 and owner == owner.strip() and not re.search(r"[\x00-\x1f\x7f]", owner) for owner in owners), "INVALID_APP_EDITION")
        require(owners[0] == owners[1], "APP_EDITION_MISMATCH")
    return editions[0]


def seal_edition_environment(snapshot, containers, adopting):
    """Pin inherited image ENV too; a future image cannot change policy defaults."""
    for name in ("app", "worker"):
        declared = snapshot["services"][name]["environment"]
        running = container_environment(containers[name].get("Config", {}).get("Env", []))
        for key, default in (("APP_EDITION", "team"), ("ADMIN_USERNAME", "admin")):
            if not adopting:
                require((declared.get(key) or default) == (running.get(key) or default), "COMPOSE_ENVIRONMENT_CHANGED")
            # Explicit defaults also prevent a future image ENV from selecting
            # a new mode/owner when the old image had no such variable at all.
            declared[key] = running.get(key) or default
    snapshot_edition(snapshot)


def require_edition_build(edition, build):
    require(edition in ("team", "personal"), "INVALID_APP_EDITION")
    require(edition != "personal" or PERSONAL_EDITION_CAPABILITY in build.get("capabilities", []), "PERSONAL_EDITION_UNSUPPORTED")


def regular(path, *, private=False):
    path = Path(path)
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and not path.is_symlink(), "UNSAFE_FILE")
    if private:
        require(info.st_uid == 0 and not info.st_mode & 0o027, "UNSAFE_FILE_PERMISSIONS")
    return path


def read_json(path, maximum=262144):
    regular(path)
    require(Path(path).stat().st_size <= maximum, "STATE_TOO_LARGE")
    try:
        return json.loads(Path(path).read_text("utf-8"))
    except (ValueError, UnicodeError) as error:
        raise UpdateError("INVALID_STATE") from error


def atomic_json(path, value, mode=0o600):
    path = Path(path)
    if path.exists() or path.is_symlink():
        regular(path)
    temporary = path.parent / ("." + path.name + "." + secrets.token_hex(8))
    descriptor = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, mode)
    try:
        with os.fdopen(descriptor, "wb") as output:
            output.write(encoded(value) + b"\n")
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
        os.chmod(path, mode)
        descriptor = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
    finally:
        temporary.unlink(missing_ok=True)


class Journal:
    def __init__(self, directory, run_directory):
        self.directory, self.run_directory = Path(directory), Path(run_directory)
        for directory in (self.directory, self.run_directory):
            require(directory.is_dir() and not directory.is_symlink(), "UNSAFE_DIRECTORY")
        self.file = self.directory / "state.json"
        self.hold_file = self.run_directory / "maintenance.lock"
        self.image_file = self.directory / "image.override.json"
        self.compose_file = self.directory / "compose.lock.json"

    def read(self):
        return read_json(self.file) if self.file.exists() else None

    def write(self, state):
        atomic_json(self.file, state)

    def hold(self, identifier, previous=None):
        require(isinstance(identifier, str) and re.fullmatch(r"[a-f0-9]{32}", identifier), "INVALID_OPERATION")
        if self.hold_file.exists():
            existing = read_json(self.hold_file)
            require(existing.get("operationId") in (identifier, previous), "MAINTENANCE_OWNED")
        atomic_json(self.hold_file, {"operationId": identifier}, 0o644)

    def release(self, identifier):
        require(read_json(self.hold_file).get("operationId") == identifier, "MAINTENANCE_OWNED")
        self.hold_file.unlink()
        descriptor = os.open(self.run_directory, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)

    def image(self, image):
        atomic_json(self.image_file, {"services": {name: {"image": image} for name in ("app", "worker", "migrate")}})


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Releases:
    def __init__(self, repository, token="", opener=None):
        require(isinstance(repository, str) and REPOSITORY.fullmatch(repository), "INVALID_REPOSITORY")
        self.repository, self.token = repository, token
        self.opener = opener or urllib.request.build_opener(NoRedirect())
        self.fetch_lock = threading.Lock()

    def request(self, url, *, asset=False, credentials=True, deadline=None):
        deadline = deadline if deadline is not None else time.monotonic() + 45
        remaining = deadline - time.monotonic()
        require(remaining > 0, "RELEASE_TIMEOUT", 503)
        headers = {"User-Agent": "tuhui-host-updater", "Accept": "application/octet-stream" if asset else "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}
        if credentials and self.token:
            headers["Authorization"] = "Bearer " + self.token
        request = urllib.request.Request(url, headers=headers)
        try:
            response = self.opener.open(request, timeout=min(20, remaining))
        except urllib.error.HTTPError as error:
            if asset and credentials and error.code == 302:
                destination = urllib.parse.urlsplit(error.headers.get("Location", ""))
                require(destination.scheme == "https" and destination.hostname == "release-assets.githubusercontent.com" and not destination.port and not destination.username and not destination.password, "UNTRUSTED_RELEASE_REDIRECT", 503)
                return self.request(destination.geturl(), asset=True, credentials=False, deadline=deadline)
            raise UpdateError("RELEASE_UNAVAILABLE", 503) from error
        except (OSError, ValueError) as error:
            raise UpdateError("RELEASE_UNAVAILABLE", 503) from error
        with response:
            require(response.status == 200, "RELEASE_UNAVAILABLE", 503)
            parts, size = [], 0
            while True:
                require(time.monotonic() < deadline, "RELEASE_TIMEOUT", 503)
                chunk = response.read1(min(65536, 262145 - size))
                if not chunk:
                    break
                size += len(chunk)
                require(size <= 262144, "RELEASE_TOO_LARGE", 503)
                parts.append(chunk)
            payload = b"".join(parts)
        try:
            return json.loads(payload)
        except (ValueError, UnicodeError) as error:
            raise UpdateError("INVALID_RELEASE", 503) from error

    def version(self, version):
        # A single bounded worker also covers DNS/read implementations whose
        # socket timeout is only an idle timeout. A late result has no effects.
        # Keep the lock until a timed-out worker actually exits, preventing an
        # unbounded accumulation of stuck network threads on repeated requests.
        require(self.fetch_lock.acquire(blocking=False), "RELEASE_FETCH_BUSY", 503)
        complete, outcome = threading.Event(), []
        def fetch_release():
            try:
                outcome.append((True, self._version(version)))
            except Exception as error:
                outcome.append((False, error))
            finally:
                self.fetch_lock.release()
                complete.set()
        threading.Thread(target=fetch_release, daemon=True, name="tuhui-release-fetch").start()
        require(complete.wait(45), "RELEASE_TIMEOUT", 503)
        success, result = outcome[0]
        if not success:
            if isinstance(result, UpdateError):
                raise result
            raise UpdateError("RELEASE_UNAVAILABLE", 503)
        return result

    def _version(self, version):
        require(valid_version(version), "INVALID_VERSION", 400)
        base = "https://api.github.com/repos/" + self.repository
        deadline = time.monotonic() + 45
        release = self.request(base + "/releases/tags/v" + version, deadline=deadline)
        require(isinstance(release, dict) and release.get("draft") is False and release.get("prerelease") is False and release.get("tag_name") == "v" + version, "UNPUBLISHED_RELEASE")
        assets = release.get("assets")
        require(isinstance(assets, list), "INVALID_RELEASE")
        assets = [item for item in assets if isinstance(item, dict) and item.get("name") == "tuhui-release.json"]
        require(len(assets) == 1 and type(assets[0].get("id")) is int and assets[0]["id"] > 0, "MISSING_RELEASE_MANIFEST")
        result = manifest(self.request(base + "/releases/assets/" + str(assets[0]["id"]), asset=True, deadline=deadline), self.repository)
        require(result["version"] == version, "RELEASE_VERSION_MISMATCH")
        return result


INVENTORY_SCRIPT = """const fs=require('fs'),path=require('path'),crypto=require('crypto');const root='/app/backend/prisma/migrations';const entries=fs.readdirSync(root,{withFileTypes:true});if(entries.some(e=>e.isSymbolicLink()))throw Error('unsafe');const rows=entries.filter(e=>e.isDirectory()).map(e=>{const p=path.join(root,e.name,'migration.sql');const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink())throw Error('unsafe');return {name:e.name,sha256:crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')}}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);process.stdout.write(JSON.stringify(rows));"""
BUILD_SCRIPT = "const fs=require('fs');process.stdout.write(fs.readFileSync(process.env.APP_BUILD_INFO_FILE||'/app/release.json','utf8'));"
STATUS_SCRIPT = """const fs=require('fs');const t=fs.readFileSync(process.env.UPDATE_TOKEN_FILE||'/run/tuhui-update/token','utf8').trim();fetch('http://127.0.0.1:3001/api/internal/update/status',{headers:{Authorization:'Bearer '+t},redirect:'error',signal:AbortSignal.timeout(10000)}).then(async r=>{if(!r.ok)process.exit(1);process.stdout.write(await r.text())}).catch(()=>process.exit(1));"""
MIGRATIONS_SQL = 'SELECT coalesce(json_agg(row_to_json(m)),\'[]\'::json) FROM (SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS rolled_back FROM "_prisma_migrations" ORDER BY migration_name) m'


class Docker:
    def __init__(self, config, journal, runner=subprocess.run):
        self.config, self.journal, self.runner = config, journal, runner
        self.binary = config.get("dockerBinary", "/usr/bin/docker")

    def run(self, args, *, timeout=300, output=None, input_file=None):
        environment = {"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "DOCKER_HOST": "unix:///var/run/docker.sock", "COMPOSE_INTERACTIVE_NO_CLI": "1", "DOCKER_CONFIG": self.config["registryDirectory"]}
        try:
            result = self.runner([self.binary, *args], stdin=input_file, stdout=output if output else subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout, check=False, env=environment)
        except subprocess.TimeoutExpired as error:
            raise UpdateError("DOCKER_COMMAND_TIMEOUT", 503) from error
        except OSError as error:
            raise UpdateError("DOCKER_COMMAND_FAILED", 503) from error
        require(result.returncode == 0, "DOCKER_COMMAND_FAILED", 503)
        if output:
            return b""
        require(len(result.stdout) <= 1048576, "DOCKER_OUTPUT_TOO_LARGE", 503)
        return result.stdout

    def json(self, args):
        try:
            return json.loads(self.run(args))
        except (ValueError, UnicodeError) as error:
            raise UpdateError("INVALID_DOCKER_RESPONSE", 503) from error

    def compose(self, args, *, original=False):
        command = ["compose", "--project-name", self.config["projectName"], "--project-directory", self.config["projectDirectory"]]
        if self.journal.compose_file.exists() and not original:
            try:
                protected_path(self.journal.compose_file, private=True)
            except SecurityError as error:
                raise UpdateError(error.code) from error
            command += ["--file", str(self.journal.compose_file)]
        else:
            # Original files are used only for read-only rendering/adoption.
            require(args[:1] == ["config"], "SEALED_COMPOSE_REQUIRED")
            if self.config.get("envFile"):
                command += ["--env-file", self.config["envFile"]]
            for file in self.config["composeFiles"]:
                command += ["--file", file]
        if self.journal.image_file.exists():
            try:
                protected_path(self.journal.image_file, private=True)
            except SecurityError as error:
                raise UpdateError(error.code) from error
            command += ["--file", str(self.journal.image_file)]
        return self.run([*command, *args], timeout=600)

    def seal(self, containers, *, refresh=False):
        try:
            output = self.compose(["config", "--format", "json"], original=refresh)
            snapshot = json.loads(output)
            policy_defaults_missing = any(key not in snapshot.get("services", {}).get(name, {}).get("environment", {})
                                          for name in ("app", "worker") for key in ("APP_EDITION", "ADMIN_USERNAME"))
            # An older running binary may use the exact built-in default
            # without an explicit environment entry. Treat those two forms as
            # equivalent during verification; the sealed result pins the value.
            for name in ("app", "worker"):
                declared = snapshot.get("services", {}).get(name, {}).get("environment", {})
                running = container_environment(containers.get(name, {}).get("Config", {}).get("Env", []))
                for key, default in (("APP_EDITION", "team"), ("ADMIN_USERNAME", "admin")):
                    if isinstance(declared, dict) and declared.get(key) == default and not running.get(key):
                        declared.pop(key)
            result = validate_snapshot(snapshot, containers, self.config["projectName"], self.config["projectDirectory"])
            seal_edition_environment(result, containers, not self.journal.compose_file.exists() or refresh)
            if not self.journal.compose_file.exists() or refresh or policy_defaults_missing:
                atomic_json(self.journal.compose_file, result)
        except SecurityError as error:
            raise UpdateError(error.code) from error
        except (ValueError, UnicodeError) as error:
            raise UpdateError("INVALID_COMPOSE_CONFIGURATION") from error

    def validate_edition(self, build):
        require(self.journal.compose_file.exists(), "SEALED_COMPOSE_REQUIRED")
        try:
            protected_path(self.journal.compose_file, private=True)
        except SecurityError as error:
            raise UpdateError(error.code) from error
        require_edition_build(snapshot_edition(read_json(self.journal.compose_file, 1048576)), build)

    def image_build(self, image):
        args = ["run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--entrypoint", "node", image, "-e", BUILD_SCRIPT]
        return build_info(self.json(args))

    def container(self, service):
        output = self.run(["ps", "-a", "--filter", "label=com.docker.compose.project=" + self.config["projectName"], "--filter", "label=com.docker.compose.service=" + service, "--format", "{{.ID}}"])
        identifiers = output.decode("ascii").split()
        require(len(identifiers) == 1 and re.fullmatch(r"[a-f0-9]{12,64}", identifiers[0]), "EXPECTED_SINGLE_" + service.upper())
        return identifiers[0]

    def inspect(self, service):
        result = self.json(["inspect", self.container(service)])
        require(isinstance(result, list) and len(result) == 1, "INVALID_DOCKER_RESPONSE")
        return result[0]

    def inventory(self, image=None):
        args = ["run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--entrypoint", "node", image, "-e", INVENTORY_SCRIPT] if image else ["exec", self.container("app"), "node", "-e", INVENTORY_SCRIPT]
        return migration_inventory(self.json(args))

    def database_matches(self, inventory):
        # A fixed SQL program; neither credentials nor SQL originate in a request.
        result = self.json(["exec", self.container("postgres"), "sh", "-c", 'exec psql -X -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"', "sh", MIGRATIONS_SQL])
        require(isinstance(result, list) and len(result) == len(inventory), "DATABASE_MIGRATIONS_MISMATCH")
        observed = []
        for item in result:
            require(isinstance(item, dict) and item.get("finished") is True and item.get("rolled_back") is False, "DATABASE_MIGRATION_INCOMPLETE")
            observed.append({"name": item.get("migration_name"), "sha256": item.get("checksum")})
        require(observed == inventory, "DATABASE_MIGRATIONS_MISMATCH")

    def baseline(self):
        app, worker = self.inspect("app"), self.inspect("worker")
        require(app.get("Image") == worker.get("Image") and LOCAL_IMAGE.fullmatch(str(app.get("Image", ""))), "API_WORKER_IMAGE_MISMATCH")
        value = build_info(self.json(["exec", self.container("app"), "node", "-e", BUILD_SCRIPT]))
        items = self.inventory()
        require(fingerprint(items) == value["schemaFingerprint"], "IMAGE_MIGRATIONS_MISMATCH")
        self.database_matches(items)
        self.persistent_storage(app, worker)
        self.seal({"app": app, "worker": worker, "postgres": self.inspect("postgres"), "redis": self.inspect("redis"), "migrate": self.inspect("migrate")})
        self.validate_edition(value)
        return {"format": 1, **value, "image": app["Image"]}

    def persistent_storage(self, app=None, worker=None):
        app, worker = app or self.inspect("app"), worker or self.inspect("worker")
        def media(container):
            entries = [item for item in container.get("Mounts", []) if item.get("Destination") == "/data" and item.get("Type") in ("volume", "bind") and item.get("RW") is True]
            require(len(entries) == 1, "PERSISTENT_MEDIA_REQUIRED")
            return entries[0].get("Source")
        require(media(app) == media(worker), "API_WORKER_STORAGE_MISMATCH")
        postgres = self.inspect("postgres")
        require(any(item.get("Destination") == "/var/lib/postgresql/data" and item.get("Type") in ("volume", "bind") for item in postgres.get("Mounts", [])), "PERSISTENT_DATABASE_REQUIRED")
        redis = self.inspect("redis")
        require(any(item.get("Destination") == "/data" and item.get("Type") in ("volume", "bind") for item in redis.get("Mounts", [])), "PERSISTENT_REDIS_REQUIRED")

    def verify_current(self, current):
        actual = self.baseline()
        require(same_build(actual, current), "CURRENT_BUILD_CHANGED")
        if LOCAL_IMAGE.fullmatch(current["image"]):
            require(actual["image"] == current["image"], "CURRENT_IMAGE_CHANGED")
        else:
            image = self.json(["image", "inspect", current["image"]])
            require(len(image) == 1 and image[0].get("Id") == actual["image"], "CURRENT_IMAGE_CHANGED")

    def prepare(self, target, source):
        self.validate_edition(target)
        if not LOCAL_IMAGE.fullmatch(target["image"]):
            self.run(["pull", target["image"]], timeout=600)
        actual = self.image_build(target["image"])
        require(same_build(actual, target), "TARGET_IMAGE_BUILD_MISMATCH")
        self.validate_edition(actual)
        items = self.inventory(target["image"])
        require(fingerprint(items) == target["schemaFingerprint"] == source["schemaFingerprint"] and target["dataEpoch"] == source["dataEpoch"], "SCHEMA_CHANGE_REQUIRES_MANUAL_UPDATE")
        self.database_matches(items)
        self.persistent_storage()
        self.compose(["config", "--quiet"])

    def internal_status(self):
        return self.json(["exec", self.container("app"), "node", "-e", STATUS_SCRIPT])

    def checkpoint(self, source, target, recovery=None):
        # Recheck immediately before stopping services, after any long pull or
        # drain. A second operator must not silently change the deployment.
        self.validate_edition(target)
        self.database_matches(migration_inventory(target["migrations"]))
        if recovery:
            app, worker = self.inspect("app"), self.inspect("worker")
            if app.get("State", {}).get("Status") in ("exited", "created", "dead") and worker.get("State", {}).get("Status") in ("exited", "created", "dead"):
                require(recovery.get("drained") is True, "UNKNOWN_STOPPED_WORK")
                self.persistent_storage(app, worker)
                self.seal({"app": app, "worker": worker, "postgres": self.inspect("postgres"), "redis": self.inspect("redis"), "migrate": self.inspect("migrate")})
                return
            for candidate in recovery.get("builds", []):
                try:
                    self.verify_current(candidate)
                    return
                except UpdateError as error:
                    if error.code not in ("CURRENT_BUILD_CHANGED", "CURRENT_IMAGE_CHANGED"):
                        raise
            raise UpdateError("CURRENT_BUILD_CHANGED")
        self.verify_current(source)

    def drain(self, source, recovery=None):
        deadline = time.monotonic() + self.config.get("drainTimeoutSeconds", 900)
        while time.monotonic() < deadline:
            if recovery and recovery.get("drained"):
                app, worker = self.inspect("app"), self.inspect("worker")
                if app.get("State", {}).get("Status") in ("exited", "created", "dead") and worker.get("State", {}).get("Status") in ("exited", "created", "dead"):
                    return
            value = self.internal_status()
            allowed = recovery.get("builds", []) if recovery else [source]
            require(isinstance(value, dict) and any(same_build(value.get("current"), candidate) for candidate in allowed), "CURRENT_BUILD_CHANGED")
            require(value.get("storageSafe") is True, "UNMANAGED_STORAGE")
            local = value.get("maintenance", {})
            require(type(value.get("blockingJobs")) is int and value["blockingJobs"] >= 0 and type(value.get("queuedJobs")) is int and value["queuedJobs"] >= 0, "INVALID_DRAIN_STATUS")
            if local.get("enabled") is True and local.get("drained") is True and local.get("uncertain") is False and value["blockingJobs"] == value["queuedJobs"] == 0:
                return
            time.sleep(1)
        raise UpdateError("DRAIN_TIMEOUT")

    def backup(self, identifier):
        root = self.journal.directory / "backups"
        root.mkdir(mode=0o700, exist_ok=True)
        require(not root.is_symlink(), "UNSAFE_BACKUP_DIRECTORY")
        destination = root / identifier
        destination.mkdir(mode=0o700)
        require(shutil.disk_usage(root).free >= 64 * 1024 * 1024, "INSUFFICIENT_BACKUP_SPACE")
        dump = destination / "postgres.dump"
        with dump.open("xb") as output:
            os.chmod(dump, 0o600)
            self.run(["exec", self.container("postgres"), "sh", "-c", 'exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], timeout=600, output=output)
            output.flush()
            os.fsync(output.fileno())
        require(dump.stat().st_size > 32, "DATABASE_BACKUP_EMPTY")
        with dump.open("rb") as source:
            self.run(["exec", "-i", self.container("postgres"), "pg_restore", "--list"], input_file=source)
        files = [*self.config["composeFiles"], *self.config.get("privateFiles", []), str(self.journal.compose_file), str(self.journal.image_file)]
        if self.config.get("envFile"):
            files.append(self.config["envFile"])
        for index, file in enumerate(dict.fromkeys(files)):
            source = regular(file)
            target = destination / (str(index) + "-" + source.name)
            with source.open("rb") as src, target.open("xb") as dst:
                os.chmod(target, 0o600)
                shutil.copyfileobj(src, dst)
        # app and worker have been drained and stopped; no live media writers remain.
        media = destination / "media.tar"
        with media.open("xb") as output:
            os.chmod(media, 0o600)
            self.run(["cp", self.container("app") + ":/data/.", "-"], timeout=1800, output=output)
            output.flush()
            os.fsync(output.fileno())
        require(media.stat().st_size >= 1024, "MEDIA_BACKUP_EMPTY")
        media_checksum = hashlib.sha256()
        with media.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                media_checksum.update(block)
        checksum = hashlib.sha256()
        with dump.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                checksum.update(chunk)
        atomic_json(destination / "snapshot.json", {"format": 2, "operationId": identifier, "databaseSha256": checksum.hexdigest(), "media": "media.tar", "mediaSha256": media_checksum.hexdigest(), "restore": "manual-only"})

    def stop(self):
        self.compose(["stop", "app", "worker"])

    def replace(self, target):
        # Also runs for failure recovery: never restore a binary that would
        # silently reopen member access under a personal deployment policy.
        self.validate_edition(target)
        actual = self.image_build(target["image"])
        require(same_build(actual, target), "TARGET_IMAGE_BUILD_MISMATCH")
        self.validate_edition(actual)
        self.journal.image(target["image"])
        self.compose(["up", "-d", "--no-build", "--pull", "never", "migrate"])
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline:
            status = self.inspect("migrate").get("State", {})
            if status.get("Status") == "exited":
                require(status.get("ExitCode") == 0, "MIGRATION_GATE_FAILED")
                break
            require(status.get("Status") not in ("dead", "removing"), "MIGRATION_GATE_FAILED")
            time.sleep(1)
        else:
            raise UpdateError("MIGRATION_GATE_TIMEOUT")
        self.compose(["up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "240", "app", "worker"])

    def healthy(self, target):
        self.verify_current(target)
        value = self.internal_status()
        require(same_build(value.get("current"), target) and value.get("ready") is True and value.get("storageSafe") is True, "NEW_APP_NOT_READY")
        for service in ("app", "worker"):
            info = self.inspect(service)
            require(info.get("State", {}).get("Health", {}).get("Status") == "healthy", "NEW_" + service.upper() + "_UNHEALTHY")
        self.run(["exec", self.container("worker"), "node", "dist/scripts/worker-health.js"])


class Controller:
    def __init__(self, journal, docker, releases, repository):
        self.journal, self.docker, self.releases, self.repository = journal, docker, releases, repository
        self.lock, self.task = threading.RLock(), None
        self.state = journal.read()
        if self.state:
            require(isinstance(self.state, dict) and self.state.get("format") == 1, "INVALID_STATE")
            self.state["current"] = manifest(self.state.get("current"), repository, local=True)
            if self.state.get("previous"):
                self.state["previous"] = manifest(self.state["previous"], repository, local=True)
            if self.state.get("recoveryTarget"):
                self.state["recoveryTarget"] = manifest(self.state["recoveryTarget"], repository, local=True)
            operation = self.state.get("operation")
            if operation and operation.get("active"):
                mutation_possible = self.state.get("recoveryRequired") or self.state.get("runtimeStopped") or self.state.get("holdOwner") or operation.get("phase") in ("draining", "backup", "replacing", "health", "recovering")
                if mutation_possible:
                    self.state["recoveryRequired"] = True
                    self.state.setdefault("recoveryTarget", operation["source"])
                    self.state.setdefault("recoveryContext", {"drained": False, "builds": [item for item in (operation["source"], operation.get("target")) if item]})
                    self.journal.hold(operation["id"], self.state.get("pendingHoldFrom") or self.state.get("holdOwner"))
                    self.state["holdOwner"] = operation["id"]
                operation.update(active=False, phase="interrupted", errorCode="UPDATER_INTERRUPTED", updatedAt=self.now())
                self.save()
            elif self.state.get("recoveryRequired"):
                self.journal.hold(self.state["holdOwner"])

    @staticmethod
    def now():
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

    def save(self):
        self.journal.write(self.state)

    def adopt(self):
        if self.state is None:
            baseline = manifest(self.docker.baseline(), self.repository, local=True)
            initial = {"format": 1, "current": baseline, "previous": None, "recoveryRequired": False, "holdOwner": None}
            self.journal.image(baseline["image"])
            self.journal.write(initial)
            self.state = initial

    def status(self):
        with self.lock:
            try:
                self.adopt()
                self.docker.validate_edition(self.state["current"])
            except UpdateError as error:
                return {"protocol": 1, "capabilities": [PERSONAL_EDITION_CAPABILITY], "available": False, "reason": error.code, "recoveryRequired": bool(self.state and self.state.get("recoveryRequired")), "rollback": {"available": False, "reason": error.code}}
            operation = self.state.get("operation")
            busy = bool(operation and operation.get("active"))
            previous = self.state.get("recoveryTarget") if self.state.get("recoveryRequired") else self.state.get("previous")
            compatible = bool(previous and previous["schemaFingerprint"] == self.state["current"]["schemaFingerprint"] and previous["dataEpoch"] == self.state["current"]["dataEpoch"])
            edition_error = None
            if previous:
                try:
                    self.docker.validate_edition(previous)
                except UpdateError as error:
                    edition_error = error.code
            value = {"protocol": 1, "capabilities": [PERSONAL_EDITION_CAPABILITY], "available": True, "current": self.state["current"], "recoveryRequired": bool(self.state.get("recoveryRequired")), "rollback": {"available": compatible and not busy and not edition_error, **({"version": previous["version"]} if previous else {}), "reason": "BUSY" if busy else "NO_PREVIOUS_RELEASE" if not previous else edition_error or ("INCOMPATIBLE_SCHEMA" if not compatible else "PRESERVES_CURRENT_DATA")}}
            if self.state.get("previous"):
                value["previous"] = self.state["previous"]
            if operation:
                value["operation"] = {key: item for key, item in operation.items() if key not in ("source", "target")}
            return json.loads(encoded(value))

    def start(self, body):
        fields = {"kind", "version", "expectedCurrentVersion"}
        require(isinstance(body, dict) and set(body) in (fields, fields | {"requiredCapability"}), "INVALID_REQUEST", 400)
        # Old controllers reject this extra field, protecting a personal client
        # if the daemon is replaced between GET /status and POST /operations.
        require("requiredCapability" not in body or body["requiredCapability"] == PERSONAL_EDITION_CAPABILITY, "UNSUPPORTED_REQUIRED_CAPABILITY", 400)
        require(body["kind"] in ("upgrade", "rollback") and valid_version(body["version"]) and valid_version(body["expectedCurrentVersion"]), "INVALID_REQUEST", 400)
        with self.lock:
            # Admission is cache-only and bounded. Never discover a baseline or
            # fetch GitHub while a caller may time out without an operation ID.
            require(self.state is not None, "UNMANAGED_BASELINE", 503)
            require(not self.state.get("operation", {}).get("active"), "UPDATE_BUSY")
            source = self.state["current"]
            self.docker.validate_edition(source)
            require(body["expectedCurrentVersion"] == source["version"], "CURRENT_VERSION_CHANGED")
            if body["kind"] == "upgrade":
                require(not self.state.get("recoveryRequired"), "RECOVERY_REQUIRED")
                require(compare_version(body["version"], source["version"]) > 0, "VERSION_ORDER")
                target = None
            else:
                target = self.state.get("recoveryTarget") if self.state.get("recoveryRequired") else self.state.get("previous")
                require(target and target["version"] == body["version"], "NO_RECORDED_ROLLBACK")
            if target:
                target = manifest(target, self.repository, local=True)
                require(target["schemaFingerprint"] == source["schemaFingerprint"] and target["dataEpoch"] == source["dataEpoch"], "SCHEMA_CHANGE_REQUIRES_MANUAL_UPDATE")
                self.docker.validate_edition(target)
            identifier = secrets.token_hex(16)
            old_hold = self.state.get("holdOwner")
            self.state["operation"] = {"id": identifier, "kind": body["kind"], "version": body["version"], "phase": "queued", "active": True, "startedAt": self.now(), "updatedAt": self.now(), "logs": [], "source": source, "target": target}
            self.state["pendingHoldFrom"] = old_hold
            self.save()  # Durable before a background thread can mutate Docker.
            self.task = threading.Thread(target=self.execute, daemon=True, name="tuhui-update-" + identifier)
            self.task.start()
            return self.status()

    def stage(self, phase):
        with self.lock:
            operation = self.state["operation"]
            operation.update(phase=phase, updatedAt=self.now())
            operation["logs"] = [*operation["logs"], {"at": self.now(), "phase": phase, "message": PHASE_MESSAGES[phase]}][-100:]
            self.save()

    def execute(self):
        operation = self.state["operation"]
        identifier, source, target = operation["id"], operation["source"], operation["target"]
        stopped = False
        recovery = self.state.get("recoveryContext") if self.state.get("recoveryRequired") else None
        try:
            if operation["kind"] == "upgrade":
                # The queued operation already exists durably before any I/O.
                # Re-fetch privately; browser/backend digests are never trusted.
                self.stage("validating")
                target = manifest(self.releases.version(operation["version"]), self.repository)
                require(target["schemaFingerprint"] == source["schemaFingerprint"] and target["dataEpoch"] == source["dataEpoch"], "SCHEMA_CHANGE_REQUIRES_MANUAL_UPDATE")
                self.docker.validate_edition(target)
                with self.lock:
                    operation["target"] = target
                    self.save()
            self.stage("pulling")
            # A recovery operation may start with a broken/stopped replacement.
            if not self.state.get("recoveryRequired"):
                self.docker.verify_current(source)
            self.docker.prepare(target, source)
            self.stage("validating")
            with self.lock:
                self.state.setdefault("recoveryTarget", source)
                self.state.setdefault("recoveryContext", {"drained": False, "builds": [source, target]})
                self.state["recoveryRequired"] = True
                self.state["holdOwner"] = identifier
                self.save()
                self.journal.hold(identifier, self.state.get("pendingHoldFrom"))
            self.stage("draining")
            self.docker.drain(source, recovery)
            self.docker.checkpoint(source, target, recovery)
            # The stop intent is durable first. A crash never silently releases maintenance.
            with self.lock:
                self.state["runtimeStopped"] = True
                self.state["recoveryContext"]["drained"] = True
                self.save()
            stopped = True
            self.docker.stop()
            self.stage("backup")
            self.docker.backup(identifier)
            self.stage("replacing")
            self.docker.replace(target)
            self.stage("health")
            self.docker.healthy(target)
            with self.lock:
                self.state["current"] = target
                self.state["previous"] = source if source["image"] != target["image"] else self.state.get("previous")
                self.save()
                self.journal.release(identifier)
                self.state.update(recoveryRequired=False, holdOwner=None, runtimeStopped=False)
                self.state.pop("recoveryTarget", None)
                self.state.pop("recoveryContext", None)
                self.state.pop("pendingHoldFrom", None)
                self.stage("completed")
                self.state["operation"]["active"] = False
                self.save()
        except Exception as error:
            code = error.code if isinstance(error, UpdateError) else "UPDATE_INTERNAL_FAILURE"
            recovered = False
            if stopped and code != "DOCKER_COMMAND_TIMEOUT":
                try:
                    self.stage("recovering")
                    self.docker.replace(source)
                    self.docker.healthy(source)
                    with self.lock:
                        self.state["current"] = source
                        self.save()
                        self.journal.release(identifier)
                        self.state.update(recoveryRequired=False, holdOwner=None, runtimeStopped=False)
                        self.state.pop("recoveryTarget", None)
                        self.state.pop("recoveryContext", None)
                    recovered = True
                except Exception:
                    pass  # Fail closed. No database restoration or automatic command replay.
            elif not stopped and self.state.get("holdOwner") == identifier:
                # Aborting a quiescence attempt never requires killing valid work.
                # Release only our own marker after proving the untouched runtime
                # is still the original healthy build; an operator's marker stays.
                try:
                    require(read_json(self.journal.hold_file).get("operationId") == identifier, "MAINTENANCE_OWNED")
                    self.docker.verify_current(source)
                    self.docker.healthy(source)
                    with self.lock:
                        self.journal.release(identifier)
                        self.state.update(recoveryRequired=False, holdOwner=None, runtimeStopped=False)
                        self.state.pop("recoveryTarget", None)
                        self.state.pop("recoveryContext", None)
                    recovered = True
                except Exception:
                    pass
            with self.lock:
                self.stage("failed")
                self.state["operation"].update(active=False, errorCode=code, recovered=recovered)
                self.save()


class UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    allow_reuse_address = False
    slots = threading.BoundedSemaphore(16)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


def handler(controller, token):
    class Handler(http.server.BaseHTTPRequestHandler):
        server_version = "TUHUI-Updater/1"
        sys_version = ""

        def setup(self):
            self.request.settimeout(10)
            super().setup()

        def log_message(self, *_args):
            pass  # Avoid URLs, headers or underlying Docker output in logs.

        def send_json(self, status, value):
            payload = encoded(value)
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "private, no-store")
            self.end_headers()
            self.wfile.write(payload)

        def dispatch(self):
            try:
                require(hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + token), "UNAUTHORIZED", 401)
                require(self.path in ("/status", "/operations"), "NOT_FOUND", 404)
                require(self.headers.get("Transfer-Encoding") is None, "INVALID_REQUEST", 400)
                require(self.headers.get("Content-Encoding") in (None, "identity"), "INVALID_REQUEST", 400)
                if self.command == "GET" and self.path == "/status":
                    require(self.headers.get("Content-Length") in (None, "0"), "INVALID_REQUEST", 400)
                    return self.send_json(200, controller.status())
                require(self.command == "POST" and self.path == "/operations", "METHOD_NOT_ALLOWED", 405)
                require(self.headers.get("Content-Type", "").split(";")[0].strip() == "application/json", "INVALID_REQUEST", 400)
                length = self.headers.get("Content-Length", "")
                require(re.fullmatch(r"[1-9][0-9]{0,4}", length) and int(length) <= 4096, "BODY_TOO_LARGE", 413)
                self.connection.settimeout(10)
                body = self.rfile.read(int(length))
                require(len(body) == int(length), "INVALID_REQUEST", 400)
                try:
                    value = json.loads(body)
                except (ValueError, UnicodeError) as error:
                    raise UpdateError("INVALID_REQUEST", 400) from error
                return self.send_json(202, controller.start(value))
            except UpdateError as error:
                self.send_json(error.status, {"error": error.code, "code": error.code})
            except Exception:
                self.send_json(503, {"error": "UPDATER_UNAVAILABLE", "code": "UPDATER_UNAVAILABLE"})

        do_GET = dispatch
        do_POST = dispatch
        do_PUT = dispatch
        do_DELETE = dispatch
        do_PATCH = dispatch
    return Handler


def configuration(path):
    try:
        protected_path(path, private=True)
    except SecurityError as error:
        raise UpdateError(error.code) from error
    regular(path, private=True)
    value = read_json(path, 16384)
    require(isinstance(value, dict) and value.get("format") == 1, "INVALID_CONFIG")
    require(REPOSITORY.fullmatch(value.get("repository", "")) and PROJECT.fullmatch(value.get("projectName", "")), "INVALID_CONFIG")
    for key in ("projectDirectory", "stateDirectory", "runDirectory", "registryDirectory"):
        directory = Path(value.get(key, ""))
        require(directory.is_absolute() and directory.is_dir() and not directory.is_symlink() and str(directory.resolve()) == str(directory), "INVALID_CONFIG_DIRECTORY")
        if key != "projectDirectory":
            info = directory.stat()
            require(info.st_uid == 0 and not info.st_mode & 0o022, "UNSAFE_DIRECTORY_PERMISSIONS")
        try:
            protected_path(directory, directory=True)
        except SecurityError as error:
            raise UpdateError(error.code) from error
    require(isinstance(value.get("composeFiles"), list) and 1 <= len(value["composeFiles"]) <= 5, "INVALID_COMPOSE_FILES")
    for file in [*value["composeFiles"], *value.get("privateFiles", [])]:
        regular(file)
        require(Path(file).is_absolute() and Path(file).is_relative_to(value["projectDirectory"]) and Path(file).resolve() == Path(file), "INVALID_COMPOSE_FILE")
        try:
            protected_path(file, private=file in value.get("privateFiles", []))
        except SecurityError as error:
            raise UpdateError(error.code) from error
    if value.get("envFile"):
        regular(value["envFile"], private=True)
        require(Path(value["envFile"]).is_relative_to(value["projectDirectory"]) and Path(value["envFile"]).resolve() == Path(value["envFile"]), "INVALID_ENV_FILE")
        try:
            protected_path(value["envFile"], private=True)
        except SecurityError as error:
            raise UpdateError(error.code) from error
    require(type(value.get("socketGroup", 1000)) is int and 0 <= value.get("socketGroup", 1000) < 2**31, "INVALID_SOCKET_GROUP")
    require(type(value.get("drainTimeoutSeconds", 900)) is int and 10 <= value.get("drainTimeoutSeconds", 900) <= 3600, "INVALID_DRAIN_TIMEOUT")
    require(value.get("dockerBinary", "/usr/bin/docker") in ("/usr/bin/docker", "/usr/local/bin/docker"), "INVALID_DOCKER_BINARY")
    try:
        protected_path(value.get("dockerBinary", "/usr/bin/docker"))
    except SecurityError as error:
        raise UpdateError(error.code) from error
    return value


def serve(config):
    import fcntl
    require(os.geteuid() == 0, "ROOT_REQUIRED")
    journal = Journal(config["stateDirectory"], config["runDirectory"])
    lock_file = journal.directory / "daemon.lock"
    descriptor = os.open(lock_file, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as error:
        raise UpdateError("UPDATER_ALREADY_RUNNING") from error
    token_path = regular(journal.run_directory / "token", private=True)
    token = token_path.read_text("ascii").strip()
    require(re.fullmatch(r"[a-f0-9]{64}", token), "INVALID_MACHINE_TOKEN")
    github_token = ""
    if config.get("githubTokenFile"):
        github_token = regular(config["githubTokenFile"], private=True).read_text("ascii").strip()
        require(len(github_token) <= 4096 and "\n" not in github_token and "\r" not in github_token, "INVALID_GITHUB_TOKEN")
    controller = Controller(journal, Docker(config, journal), Releases(config["repository"], github_token), config["repository"])
    socket = journal.run_directory / "updater.sock"
    if socket.exists() or socket.is_symlink():
        require(stat.S_ISSOCK(socket.lstat().st_mode), "UNSAFE_SOCKET_PATH")
        socket.unlink()
    with UnixServer(str(socket), handler(controller, token)) as server:
        os.chown(socket, 0, config.get("socketGroup", 1000))
        os.chmod(socket, 0o660)
        server.serve_forever(poll_interval=0.5)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", default="/etc/tuhui-updater/config.json")
    parser.add_argument("--check-config", action="store_true")
    args = parser.parse_args()
    try:
        config = configuration(args.config)
        if args.check_config:
            print("Configuration valid")
        else:
            serve(config)
    except (UpdateError, OSError, ValueError) as error:
        print(error.code if isinstance(error, UpdateError) else "UPDATER_START_FAILED", file=__import__("sys").stderr)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
