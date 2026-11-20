#!/usr/bin/env python3
"""Disposable real Docker/PG/Redis/API/Worker/Unix-socket rollback acceptance.

Run only on a Linux CI runner with Docker. No production installation, release,
registry credential, model API, system service or host application port is used.
The two source fixture images differ only in version metadata. This verifies
same-schema rollback and database restoration, not GitHub/signature transport.
"""
from __future__ import annotations

import argparse
import hashlib
import tarfile
from urllib.parse import urlsplit
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import threading

from daemon import (BUILD_SCRIPT, INVENTORY_SCRIPT, STATUS_SCRIPT, MIGRATIONS_SQL,
                    Controller, Docker, Journal, UnixServer,
                    PERSONAL_EDITION_CAPABILITY,
                    UpdateError, atomic_json, configuration, encoded, handler,
                    require)
from security import SecurityError


PROJECT_PATTERN = re.compile(r"^tuhui-updater-smoke-[a-f0-9]{12}$")
USER_ID = "10000000-0000-4000-8000-000000000001"
IMAGE_ID = "10000000-0000-4000-8000-000000000002"
PROVIDER = "custom-10000000-0000-4000-8000-000000000003"
MEDIA_TEXT = "TUHUI disposable updater media preservation sentinel\n"


def configure_control_directory(directory):
    # mkdir's requested group bits are masked by main's private umask. Restore
    # only the control directory's app-group traversal; state stays root-only.
    os.chown(directory, 0, 1000)
    Path(directory).chmod(0o750)


def restore_verification_args(network, environment_file, media_directory, image):
    return ["run", "--rm", "--read-only", "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
            "--env", "HOME=/tmp", "--env", "XDG_CACHE_HOME=/tmp/.cache",
            "--network", network, "--env-file", str(environment_file),
            "--volume", str(media_directory) + ":/data:ro", "--entrypoint", "node", image,
            "-e", VERIFY_SCRIPT]


def prepare_restored_media(directory):
    root = Path(directory)
    root_info = root.lstat()
    require(stat.S_ISDIR(root_info.st_mode) and not root.is_symlink(), "SMOKE_UNSAFE_MEDIA_ROOT")
    for current, directories, files in os.walk(root, topdown=True, followlinks=False):
        folder = Path(current)
        for name in directories:
            target = folder / name
            info = target.lstat()
            require(stat.S_ISDIR(info.st_mode) and not target.is_symlink(), "SMOKE_UNSAFE_MEDIA_DIRECTORY")
        for name in files:
            target = folder / name
            info = target.lstat()
            require(stat.S_ISREG(info.st_mode) and not target.is_symlink(), "SMOKE_UNSAFE_MEDIA_FILE")
            os.chown(target, 0, 1000)
            os.chmod(target, 0o640)
        os.chown(folder, 0, 1000)
        os.chmod(folder, 0o750)


NODE_ERROR = """const safeName=['Error','TypeError','RangeError','ReferenceError','SyntaxError','PrismaClientKnownRequestError','PrismaClientValidationError','PrismaClientInitializationError'].includes(error.name)?error.name:'UnknownError';const safeCode=typeof error.code==='string'&&/^(P[0-9]{4}|E[A-Z0-9_]{1,30})$/.test(error.code)?error.code:'UNKNOWN';process.stderr.write('SMOKE_NODE_'+LABEL+' '+JSON.stringify({name:safeName,code:safeCode})+'\\n');process.exitCode=1;return p.$disconnect();"""
SETUP_SCRIPT = """const fs=require('fs');const {PrismaClient}=require('@prisma/client');const {encryptApiKey}=require('./dist/utils/apiKeyCrypto');const p=new PrismaClient();(async()=>{fs.mkdirSync('/data/uploads',{recursive:true});fs.writeFileSync('/data/uploads/updater-smoke.bin',%s);await p.user.create({data:{id:%s,username:'updater-smoke-sentinel',password:'fixture-not-used-for-login'}});await p.generatedImage.create({data:{id:%s,userId:%s,prompt:'disposable rollback sentinel',provider:'fixture',model:'none',imageUrl:'/uploads/updater-smoke.bin',storageDir:'/data/uploads',status:'completed',isPublic:false,lifecycle:'kept',keptAt:new Date()}});await p.apiConfig.create({data:{provider:%s,apiKey:encryptApiKey('fixture-value-no-upstream-access',%s),models:'[]',isActive:false}});})().then(()=>p.$disconnect()).catch(error=>{const LABEL='SETUP';%s});""" % (*tuple(json.dumps(item) for item in (MEDIA_TEXT, USER_ID, IMAGE_ID, USER_ID, PROVIDER, PROVIDER)), NODE_ERROR)
VERIFY_SCRIPT = """const fs=require('fs'),crypto=require('crypto');const {PrismaClient}=require('@prisma/client');const {decryptApiKey}=require('./dist/utils/apiKeyCrypto');const p=new PrismaClient();(async()=>{const u=await p.user.findUnique({where:{id:%s}}),i=await p.generatedImage.findUnique({where:{id:%s}}),c=await p.apiConfig.findUnique({where:{provider:%s}});if(!u||u.username!=='updater-smoke-sentinel'||!i||i.userId!==u.id||i.status!=='completed'||!c||decryptApiKey(c.apiKey,c.provider)!=='fixture-value-no-upstream-access')throw Error('sentinel');const mediaUrl='/uploads/updater-smoke.bin';if(i.imageUrl!==mediaUrl)throw Error('restored image path');const media=fs.readFileSync('/data'+mediaUrl);if(media.toString()!==%s)throw Error('media');process.stdout.write(JSON.stringify({userId:u.id,imageId:i.id,cipherHash:crypto.createHash('sha256').update(c.apiKey).digest('hex'),mediaHash:crypto.createHash('sha256').update(media).digest('hex')}));})().then(()=>p.$disconnect()).catch(error=>{const LABEL='VERIFY';%s});""" % (*tuple(json.dumps(item) for item in (USER_ID, IMAGE_ID, PROVIDER, MEDIA_TEXT)), NODE_ERROR)
UNIX_REQUEST_SCRIPT = """const http=require('http'),fs=require('fs');const input=JSON.parse(process.argv[1]);const token=fs.readFileSync(process.env.UPDATE_TOKEN_FILE,'utf8').trim();const body=input.body?JSON.stringify(input.body):'';const headers={Authorization:'Bearer '+(input.authorized?token:'wrong-token')};if(body){headers['Content-Type']='application/json';headers['Content-Length']=Buffer.byteLength(body)}const req=http.request({socketPath:process.env.UPDATE_SOCKET_PATH,path:input.path,method:input.method,headers,timeout:15000},res=>{let bytes=0,text='';res.on('data',part=>{bytes+=part.length;if(bytes>262144){req.destroy();process.exitCode=1}else{text+=part}});res.on('end',()=>{try{process.stdout.write(JSON.stringify({status:res.statusCode,body:JSON.parse(text)}))}catch{process.exitCode=1}})});req.on('timeout',()=>req.destroy());req.on('error',()=>{process.exitCode=1});req.end(body);"""


class Fixture:
    def __init__(self, repository, revision):
        require(re.fullmatch(r"[a-f0-9]{40}", revision), "INVALID_SMOKE_REVISION")
        require(sys.platform.startswith("linux") and os.geteuid() == 0, "LINUX_ROOT_REQUIRED")
        self.repository, self.revision = Path(repository).resolve(), revision
        self.docker_binary = shutil.which("docker")
        require(self.docker_binary in ("/usr/bin/docker", "/usr/local/bin/docker"), "DOCKER_REQUIRED")
        self.project = "tuhui-updater-smoke-" + secrets.token_hex(6)
        require(PROJECT_PATTERN.fullmatch(self.project), "INVALID_SMOKE_PROJECT")
        self.root = Path("/srv") / self.project
        require(not self.root.exists(), "SMOKE_DIRECTORY_EXISTS")
        self.root.mkdir(mode=0o700)
        self.images = ["tuhui-updater-smoke:" + self.project.removeprefix("tuhui-updater-smoke-") + suffix for suffix in ("-base", "-next")]
        self.started, self.server, self.server_thread = False, None, None
        self.controller = None
        self.phase, self.last_failure = "initialize", None
        for directory in ("state", "run", "registry", "context", "next-context"):
            (self.root / directory).mkdir(mode=0o750 if directory == "run" else 0o700)
        configure_control_directory(self.root / "run")
        self.token = secrets.token_hex(32)
        (self.root / "run" / "token").write_text(self.token + "\n", encoding="ascii")
        os.chown(self.root / "run" / "token", 0, 1000)
        os.chmod(self.root / "run" / "token", 0o640)
        (self.root / "run" / "github-token").write_text("", encoding="ascii")
        os.chown(self.root / "run" / "github-token", 0, 1000)
        os.chmod(self.root / "run" / "github-token", 0o640)
        self.environment = {"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "DOCKER_HOST": "unix:///var/run/docker.sock", "DOCKER_CONFIG": str(self.root / "registry")}

    def step(self, phase):
        require(re.fullmatch(r"[a-z][a-z0-9-]{0,63}", phase), "INVALID_SMOKE_STEP")
        self.phase = phase
        print("SMOKE_STEP " + phase, flush=True)

    def diagnostic_runner(self, args, **kwargs):
        """Real subprocess execution; expose only fixed command class/exit/code.

        Production Docker.run still suppresses raw output. This fixture-only
        wrapper never prints arguments, stderr lines, environment or messages.
        """
        kwargs["stderr"] = subprocess.PIPE
        result = subprocess.run(args, **kwargs)
        if result.returncode:
            verb = args[1] if len(args) > 1 and args[1] in ("exec", "run", "compose", "inspect", "image", "ps", "pull") else "other"
            kind = verb
            if verb == "compose":
                kind += "-" + next((part for part in args[2:] if part in ("config", "up", "stop")), "other")
            if verb in ("exec", "run") and "-e" in args:
                program = args[args.index("-e") + 1]
                programs = {SETUP_SCRIPT: "setup", VERIFY_SCRIPT: "verify", UNIX_REQUEST_SCRIPT: "unix", BUILD_SCRIPT: "build-info", INVENTORY_SCRIPT: "migration-inventory", STATUS_SCRIPT: "readiness"}
                kind += "-" + programs.get(program, "node")
            elif verb == "exec" and MIGRATIONS_SQL in args:
                kind += "-migration-query"
            diagnostic = {"step": self.phase, "command": kind, "exitCode": result.returncode}
            stderr = result.stderr or b""
            for label in ("SETUP", "VERIFY"):
                prefix = ("SMOKE_NODE_" + label + " ").encode("ascii")
                for line in stderr.splitlines():
                    if line.startswith(prefix) and len(line) <= 256:
                        try:
                            value = json.loads(line[len(prefix):])
                        except ValueError:
                            continue
                        if not isinstance(value, dict):
                            continue
                        name, code = value.get("name"), value.get("code")
                        if name in ("Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "PrismaClientKnownRequestError", "PrismaClientValidationError", "PrismaClientInitializationError", "UnknownError") and isinstance(code, str) and re.fullmatch(r"P[0-9]{4}|E[A-Z0-9_]{1,30}|UNKNOWN", code):
                            diagnostic.update(nodeName=name, nodeCode=code)
            self.last_failure = diagnostic
            print("SMOKE_COMMAND_FAILURE " + json.dumps(diagnostic, separators=(",", ":")), flush=True)
        return result

    def command(self, args, *, timeout=600, allow_failure=False, input_file=None):
        # Commands/outputs stay private: docker compose config contains fixture
        # credentials, and build output is unnecessary for a successful check.
        result = subprocess.run([self.docker_binary, *args], stdin=input_file, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, check=False, env=self.environment)
        if result.returncode and not allow_failure:
            raise UpdateError("SMOKE_DOCKER_COMMAND_FAILED")
        require(len(result.stdout) <= 4 * 1024 * 1024, "SMOKE_OUTPUT_TOO_LARGE")
        return result.stdout

    def json(self, args, **kwargs):
        return json.loads(self.command(args, **kwargs))

    def compose(self, args):
        return self.command(["compose", "--project-name", self.project, "--project-directory", str(self.root), "--file", str(self.root / "compose.json"), *args])

    def build(self):
        context = self.root / "context"
        ignored = shutil.ignore_patterns("node_modules", "dist", "dist-*", "coverage", "uploads", "videos", "logs", "chat-attachments", ".env", ".env.*", "__pycache__", "*.pyc", "*.db", "*.log")
        for directory in ("backend", "frontend", "docker"):
            shutil.copytree(self.repository / directory, context / directory, ignore=ignored)
        (context / "scripts").mkdir()
        shutil.copyfile(self.repository / "scripts" / "release-metadata.cjs", context / "scripts" / "release-metadata.cjs")
        shutil.copyfile(self.repository / "Dockerfile", context / "Dockerfile")
        shutil.copyfile(self.repository / ".dockerignore", context / ".dockerignore")
        (context / "VERSION").write_text("1.1.0\n", encoding="ascii")
        print("Building disposable real application fixture", flush=True)
        self.command(["build", "--tag", self.images[0], "--build-arg", "APP_REVISION=" + self.revision, "--build-arg", "APP_VERSION=1.1.0", "--build-arg", "APP_BUILD_TYPE=source", str(context)], timeout=600)
        output = self.json(["run", "--rm", "--network", "none", "--read-only", "--entrypoint", "node", self.images[0], "-e", BUILD_SCRIPT])
        require(output.get("version") == "1.1.0" and output.get("revision") == self.revision and output.get("buildType") == "source", "SMOKE_BUILD_METADATA_INVALID")
        self.next_metadata = {**output, "version": "1.1.1"}
        thin = self.root / "next-context"
        atomic_json(thin / "release.json", self.next_metadata, mode=0o644)
        (thin / "Dockerfile").write_text("FROM " + self.images[0] + "\nCOPY --chmod=0444 release.json /app/release.json\n", encoding="ascii")
        self.command(["build", "--tag", self.images[1], str(thin)], timeout=120)
        self.image_ids = [self.json(["image", "inspect", image])[0]["Id"] for image in self.images]
        require(self.image_ids[0] != self.image_ids[1], "SMOKE_IMAGES_NOT_DISTINCT")

    def bootstrap(self):
        require(not self.command(["ps", "-a", "-q", "--filter", "label=com.docker.compose.project=" + self.project]).strip(), "SMOKE_PROJECT_NOT_EMPTY")
        source = self.root / "root-compose.yaml"
        shutil.copyfile(self.repository / "compose.yaml", source)
        os.chmod(source, 0o600)
        settings = {"APP_IMAGE": self.image_ids[0], "APP_EDITION": "personal", "JWT_SECRET": secrets.token_hex(32), "API_CONFIG_ENCRYPTION_KEY": secrets.token_hex(32), "ADMIN_PASSWORD": secrets.token_hex(16), "POSTGRES_PASSWORD": secrets.token_hex(16), "APP_DATA_VOLUME": self.project + "-media", "POSTGRES_DATA_VOLUME": self.project + "-postgres", "REDIS_DATA_VOLUME": self.project + "-redis", "PUBLIC_APP_URL": ""}
        environment_file = self.root / ".env"
        environment_file.write_text("".join(key + "=" + value + "\n" for key, value in settings.items()), encoding="ascii")
        os.chmod(environment_file, 0o600)
        rendered = self.json(["compose", "--project-name", self.project, "--project-directory", str(self.root), "--env-file", str(environment_file), "--file", str(source), "config", "--format", "json"])
        require(set(rendered.get("services", {})) == {"app", "worker", "migrate", "postgres", "redis"}, "SMOKE_UNEXPECTED_SERVICES")
        for name, service in rendered["services"].items():
            service.pop("ports", None)
            service.pop("build", None)
            if name in ("app", "worker", "migrate"):
                service["image"] = self.image_ids[0]
            if name in ("app", "worker"):
                service.setdefault("volumes", []).append({"type": "bind", "source": str(self.root / "run"), "target": "/run/tuhui-update", "read_only": True, "bind": {"create_host_path": False}})
                service.setdefault("environment", {})["UPDATE_MAINTENANCE_FILE"] = "/run/tuhui-update/maintenance.lock"
            if name == "app":
                service["environment"].update(UPDATE_TOKEN_FILE="/run/tuhui-update/token", UPDATE_SOCKET_PATH="/run/tuhui-update/updater.sock", UPDATE_GITHUB_TOKEN_FILE="/run/tuhui-update/github-token")
        for definition in rendered.get("volumes", {}).values():
            require(definition.get("name", "").startswith(self.project + "-") and not definition.get("external"), "SMOKE_UNSAFE_VOLUME")
        for definition in rendered.get("networks", {}).values():
            require(definition.get("name", "").startswith(self.project + "_") and not definition.get("external"), "SMOKE_UNSAFE_NETWORK")
            definition["internal"] = True  # Application fixtures cannot contact production/upstream APIs.
        atomic_json(self.root / "compose.json", rendered)
        self.started = True
        print("Starting isolated PostgreSQL, Redis, API and Worker", flush=True)
        self.compose(["up", "-d", "--no-build", "--wait", "--wait-timeout", "240"])
        config = {"format": 1, "projectDirectory": str(self.root), "projectName": self.project, "composeFiles": [str(self.root / "compose.json")], "envFile": str(environment_file), "privateFiles": [], "repository": "lc020425-lang/ai-drawing-platform", "stateDirectory": str(self.root / "state"), "runDirectory": str(self.root / "run"), "registryDirectory": str(self.root / "registry"), "socketGroup": 1000, "dockerBinary": self.docker_binary, "drainTimeoutSeconds": 45}
        atomic_json(self.root / "config.json", config)
        self.config = configuration(self.root / "config.json")
        self.journal = Journal(config["stateDirectory"], config["runDirectory"])
        self.docker = Docker(self.config, self.journal, runner=self.diagnostic_runner)

    def app_json(self, script, *args):
        return self.docker.json(["exec", self.docker.container("app"), "node", "-e", script, *args])

    def socket_request(self, method, path, body=None, authorized=True):
        return self.app_json(UNIX_REQUEST_SCRIPT, json.dumps({"method": method, "path": path, "body": body, "authorized": authorized}))

    def storage(self):
        result = {}
        for service, destination in (("app", "/data"), ("worker", "/data"), ("postgres", "/var/lib/postgresql/data"), ("redis", "/data")):
            mounts = [item for item in self.docker.inspect(service)["Mounts"] if item["Destination"] == destination]
            require(len(mounts) == 1, "SMOKE_STORAGE_MISSING")
            result[service] = {key: mounts[0].get(key) for key in ("Type", "Name", "Source", "RW")}
        return result

    def critical_environment(self):
        keys = {"JWT_SECRET", "API_CONFIG_ENCRYPTION_KEY", "DATABASE_URL", "UPLOAD_DIR", "VIDEO_UPLOAD_DIR", "APP_EDITION", "ADMIN_USERNAME"}
        return {service: {item.split("=", 1)[0]: item.split("=", 1)[1] for item in self.docker.inspect(service)["Config"]["Env"] if item.split("=", 1)[0] in keys} for service in ("app", "worker")}

    def exercise(self):
        class NoReleaseNetwork:
            def version(self, _version):
                raise UpdateError("SMOKE_UNEXPECTED_RELEASE_NETWORK")
        self.controller = Controller(self.journal, self.docker, NoReleaseNetwork(), self.config["repository"])
        self.step("adopt-baseline")
        self.controller.adopt()
        first = copy_json(self.controller.state["current"])
        require(first["version"] == "1.1.0", "SMOKE_WRONG_BASELINE")
        require(PERSONAL_EDITION_CAPABILITY in first.get("capabilities", []), "SMOKE_PERSONAL_CAPABILITY_MISSING")
        self.step("seed-sentinels")
        self.docker.run(["exec", self.docker.container("app"), "node", "-e", SETUP_SCRIPT])
        self.step("verify-base-sentinels")
        before = self.app_json(VERIFY_SCRIPT)
        self.step("capture-base-storage")
        storage, environment = self.storage(), self.critical_environment()
        first_containers = {name: self.docker.container(name) for name in ("app", "worker")}
        next_release = {**self.next_metadata, "image": self.image_ids[1]}
        # This controlled fixture bootstrap creates a real previous local image.
        # The acceptance operation below is an ordinary history-only rollback.
        bootstrap_id = "a" * 32
        self.step("prepare-bootstrap-image")
        self.docker.prepare(next_release, first)
        self.step("hold-bootstrap")
        self.journal.hold(bootstrap_id)
        self.step("drain-bootstrap")
        self.docker.drain(first)
        self.step("checkpoint-bootstrap")
        self.docker.checkpoint(first, next_release)
        self.step("stop-bootstrap")
        self.docker.stop()
        self.step("replace-bootstrap")
        self.docker.replace(next_release)
        self.step("health-bootstrap")
        self.docker.healthy(next_release)
        self.step("release-bootstrap")
        self.journal.release(bootstrap_id)
        self.controller.state.update(current=next_release, previous=first)
        self.controller.save()
        second_containers = {name: self.docker.container(name) for name in ("app", "worker")}
        require(all(second_containers[name] != first_containers[name] for name in first_containers), "SMOKE_BOOTSTRAP_DID_NOT_REPLACE_BOTH")
        self.step("verify-bootstrap-sentinels")
        require(self.app_json(VERIFY_SCRIPT) == before, "SMOKE_BOOTSTRAP_DATA_CHANGED")
        self.step("open-unix-server")
        socket_path = self.root / "run" / "updater.sock"
        self.server = UnixServer(str(socket_path), handler(self.controller, self.token))
        os.chown(socket_path, 0, 1000)
        os.chmod(socket_path, 0o660)
        self.server_thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.server_thread.start()
        self.step("unix-reject-unauthorized")
        unauthorized = self.socket_request("GET", "/status", authorized=False)
        require(unauthorized["status"] == 401, "SMOKE_UNIX_AUTH_NOT_ENFORCED")
        self.step("unix-read-status")
        status = self.socket_request("GET", "/status")
        require(status["status"] == 200 and status["body"]["current"]["version"] == "1.1.1", "SMOKE_UNIX_STATUS_FAILED")
        require(PERSONAL_EDITION_CAPABILITY in status["body"].get("capabilities", []), "SMOKE_HOST_CAPABILITY_MISSING")
        self.step("unix-reject-legacy-personal-rollback")
        # Model a pre-edition recorded baseline. Even with an identical schema,
        # a personal deployment must reject it before touching Docker or data.
        legacy = copy_json(first)
        legacy.pop("capabilities", None)
        self.controller.state["previous"] = legacy
        self.controller.save()
        rejected = self.socket_request("POST", "/operations", {"kind": "rollback", "version": "1.1.0", "expectedCurrentVersion": "1.1.1", "requiredCapability": PERSONAL_EDITION_CAPABILITY})
        require(rejected["status"] == 409 and rejected["body"].get("code") == "PERSONAL_EDITION_UNSUPPORTED", "SMOKE_LEGACY_PERSONAL_ROLLBACK_ACCEPTED")
        require(not self.journal.hold_file.exists() and not self.controller.state.get("operation"), "SMOKE_REJECTED_ROLLBACK_MUTATED")
        self.controller.state["previous"] = first
        self.controller.save()
        print("Running real history rollback through the application-mounted Unix socket", flush=True)
        self.step("unix-start-history-rollback")
        accepted = self.socket_request("POST", "/operations", {"kind": "rollback", "version": "1.1.0", "expectedCurrentVersion": "1.1.1", "requiredCapability": PERSONAL_EDITION_CAPABILITY})
        require(accepted["status"] == 202 and accepted["body"]["operation"]["active"] is True, "SMOKE_OPERATION_NOT_ACCEPTED")
        self.step("wait-history-rollback")
        self.controller.task.join(300)
        require(not self.controller.task.is_alive(), "SMOKE_ROLLBACK_TIMEOUT")
        status = self.controller.status()
        require(status["operation"]["phase"] == "completed" and not status["recoveryRequired"] and status["current"]["version"] == "1.1.0", "SMOKE_ROLLBACK_FAILED")
        self.step("health-rollback")
        self.docker.healthy(first)
        self.step("verify-rollback-sentinels")
        require(self.app_json(VERIFY_SCRIPT) == before, "SMOKE_ROLLBACK_DATA_CHANGED")
        require(self.storage() == storage and self.critical_environment() == environment, "SMOKE_ROLLBACK_CONFIGURATION_CHANGED")
        require(not self.journal.hold_file.exists(), "SMOKE_MAINTENANCE_NOT_RELEASED")
        require(all(self.docker.container(name) != second_containers[name] for name in second_containers), "SMOKE_ROLLBACK_DID_NOT_REPLACE_BOTH")
        backup = self.root / "state" / "backups" / status["operation"]["id"] / "postgres.dump"
        require(backup.is_file() and backup.stat().st_size > 32, "SMOKE_NO_DATABASE_BACKUP")
        self.step("restore-postgres-backup")
        self.verify_restore(backup, before)
        return {"rollback": "passed", "versions": ["1.1.0", "1.1.1", "1.1.0"], "edition": "personal", "legacyPersonalRollbackBlocked": True, "realUnixSocket": True, "machineAuthorization": True, "apiAndWorkerReplaced": True, "postgresBackupAndRestore": True, "mediaAndKeyRestore": True, "userAndImageRowsPreserved": True, "mediaBytesPreserved": True, "encryptedProviderStillDecrypts": True, "storageAndSecretsPreserved": True, "maintenanceReleased": True, "githubAndSignatureTransport": "not part of this isolated test"}

    def verify_restore(self, backup, expected):
        postgres = self.docker.container("postgres")
        self.docker.run(["exec", postgres, "sh", "-c", 'exec createdb -U "$POSTGRES_USER" tuhui_smoke_restore'])
        with backup.open("rb") as source:
            self.docker.run(["exec", "-i", postgres, "sh", "-c", 'exec pg_restore -U "$POSTGRES_USER" -d tuhui_smoke_restore'], input_file=source)
        sql = 'SELECT (SELECT count(*) FROM "User" WHERE id=\'' + USER_ID + '\')::text || \':\' || (SELECT count(*) FROM "GeneratedImage" WHERE id=\'' + IMAGE_ID + '\')::text'
        value = self.docker.run(["exec", postgres, "sh", "-c", 'exec psql -X -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d tuhui_smoke_restore -c "$1"', "sh", sql])
        require(value.strip() == b"1:1", "SMOKE_BACKUP_RESTORE_DATA_MISSING")
        manifest = json.loads((backup.parent / "snapshot.json").read_text())
        media = backup.parent / "media.tar"
        for target, field in ((media, "mediaSha256"), (backup, "databaseSha256")):
            with target.open("rb") as src:
                require(hashlib.file_digest(src, "sha256").hexdigest() == manifest[field], "SMOKE_BACKUP_CHECKSUM")
        restored = self.root / "restored-media"
        restored.mkdir(mode=0o755)
        # Only the synthetic fixture archive is extracted; links/devices are never accepted.
        with tarfile.open(media, "r:") as archive:
            require(all(m.isfile() or m.isdir() for m in archive), "SMOKE_UNSAFE_MEDIA_ENTRY")
            archive.extractall(restored, filter="data")
        prepare_restored_media(restored)
        sealed, = backup.parent.glob("*-compose.lock.json")
        saved = json.loads(sealed.read_text())["services"]["app"]["environment"]
        db_url = urlsplit(saved["DATABASE_URL"])._replace(path="/tuhui_smoke_restore").geturl()
        envfile = self.root / "restore.env"
        envfile.write_text("DATABASE_URL=" + db_url + "\nAPI_CONFIG_ENCRYPTION_KEY=" + saved["API_CONFIG_ENCRYPTION_KEY"] + "\n", encoding="utf8")
        envfile.chmod(0o600)
        result = self.docker.json(restore_verification_args(self.project + "_default", envfile, restored, self.image_ids[0]))
        require(result == expected, "SMOKE_INDEPENDENT_RESTORE_MISMATCH")
        self.docker.run(["exec", postgres, "sh", "-c", 'exec dropdb -U "$POSTGRES_USER" tuhui_smoke_restore'])

    def cleanup(self):
        if self.server:
            self.server.shutdown()
            self.server.server_close()
            self.server_thread.join(5)
        # Every destructive target is created by this exact fixture and verified
        # before use; never use daemon-wide prune or another installation's data.
        require(PROJECT_PATTERN.fullmatch(self.project) and self.root.parent == Path("/srv") and self.root.name == self.project, "SMOKE_UNSAFE_CLEANUP")
        expected_images = ["tuhui-updater-smoke:" + self.project.removeprefix("tuhui-updater-smoke-") + suffix for suffix in ("-base", "-next")]
        require(self.images == expected_images, "SMOKE_UNSAFE_CLEANUP")
        if self.started:
            self.command(["compose", "--project-name", self.project, "--project-directory", str(self.root), "--file", str(self.root / "compose.json"), "down", "--volumes", "--remove-orphans"], timeout=120, allow_failure=True)
            require(not self.command(["ps", "-a", "-q", "--filter", "label=com.docker.compose.project=" + self.project]).strip(), "SMOKE_CLEANUP_CONTAINERS_REMAIN")
            require(not self.command(["volume", "ls", "-q", "--filter", "label=com.docker.compose.project=" + self.project]).strip(), "SMOKE_CLEANUP_VOLUMES_REMAIN")
        for image in reversed(self.images):
            require(image.startswith("tuhui-updater-smoke:"), "SMOKE_UNSAFE_CLEANUP")
            self.command(["image", "rm", image], timeout=60, allow_failure=True)
        shutil.rmtree(self.root)


def copy_json(value):
    return json.loads(encoded(value))


def write_report(path, result):
    # Only the assertion report is readable by the non-root artifact uploader.
    # Private fixtures/configuration/backups retain the process umask of 0077.
    path = Path(path)
    path.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    path.chmod(0o644)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--report", default="updater-smoke-report.json")
    args = parser.parse_args()
    os.umask(0o077)
    fixture, result = None, {"status": "failed", "revision": args.revision, "scope": "disposable real Docker same-schema rollback"}
    try:
        fixture = Fixture(Path(__file__).resolve().parents[1], args.revision)
        result["phase"] = "build"
        fixture.build()
        result["phase"] = "bootstrap"
        fixture.bootstrap()
        result["phase"] = "rollback"
        result.update(fixture.exercise(), status="passed")
        result["phase"] = "completed"
        print("Real updater rollback, Unix authentication and PostgreSQL restore passed", flush=True)
    except Exception as error:
        result["errorCode"] = error.code if isinstance(error, UpdateError) else "SMOKE_RUNTIME_FAILURE"
        print(result["errorCode"], file=sys.stderr, flush=True)
        cause = error.__cause__
        if isinstance(cause, SecurityError) and getattr(cause, "service", None) in ("app", "worker", "migrate", "postgres", "redis") and getattr(cause, "field", None) in ("command", "entrypoint"):
            result["configurationMismatch"] = {"service": cause.service, "field": cause.field}
            print("Configuration mismatch: " + cause.service + "/" + cause.field, file=sys.stderr, flush=True)
        if fixture and fixture.controller:
            operation = fixture.controller.state.get("operation", {}) if fixture.controller.state else {}
            if operation.get("phase"):
                result["phase"] = operation["phase"]
            result["operationErrorCode"] = operation.get("errorCode")
        if fixture:
            result["smokeStep"] = fixture.phase
            if fixture.last_failure:
                result["commandFailure"] = fixture.last_failure
    finally:
        if fixture:
            try:
                fixture.cleanup()
            except Exception:
                result.update(status="failed", cleanupError="SMOKE_CLEANUP_FAILED")
        # This artifact contains only assertions and fixed safe error codes.
        write_report(args.report, result)
    raise SystemExit(0 if result["status"] == "passed" else 1)


if __name__ == "__main__":
    main()
