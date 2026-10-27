#!/usr/bin/env python3
"""Install the optional Linux host controller; never deploy/replace application containers."""
import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys

from daemon import UpdateError, atomic_json, configuration, require
from security import SecurityError, protected_path


def create_secret(path, content, group):
    if path.exists() or path.is_symlink():
        require(path.is_file() and not path.is_symlink() and path.stat().st_uid == 0 and not path.stat().st_mode & 0o027, "UNSAFE_EXISTING_SECRET")
        return
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o640)
    with os.fdopen(descriptor, "w", encoding="ascii") as output:
        output.write(content)
        output.flush()
        os.fsync(output.fileno())
    os.chown(path, 0, group)


def prepare_install_directory(directory, mode, group):
    protected_path(directory.parent, directory=True)
    if directory.exists() or directory.is_symlink():
        protected_path(directory, directory=True)
    else:
        directory.mkdir(mode=mode, parents=False)
    os.chmod(directory, mode)
    os.chown(directory, 0, group)


def install(args):
    require(sys.platform.startswith("linux") and os.geteuid() == 0, "LINUX_ROOT_REQUIRED")
    project = Path(args.project_directory).resolve(strict=True)
    require(project.is_dir() and not Path(args.project_directory).is_symlink(), "INVALID_PROJECT_DIRECTORY")
    require(str(project) == args.project_directory and "\n" not in str(project), "USE_CANONICAL_PROJECT_DIRECTORY")
    require(not Path("/etc/tuhui-updater/config.json").exists(), "CONFIG_ALREADY_EXISTS")
    require(not Path("/etc/systemd/system/tuhui-updater.service").exists(), "SERVICE_ALREADY_EXISTS")
    protected_path(project, directory=True)
    for file in [*args.compose_file, *args.private_file, *([args.env_file] if args.env_file else [])]:
        protected_path(file, private=file in args.private_file or file == args.env_file)
    base = Path("/var/lib/tuhui-updater")
    for directory, mode, group in ((Path("/etc/tuhui-updater"), 0o700, 0), (Path("/opt/tuhui-updater"), 0o755, 0), (base, 0o750, args.socket_group), (base / "state", 0o700, 0), (base / "run", 0o750, args.socket_group), (base / "registry", 0o700, 0)):
        prepare_install_directory(directory, mode, group)
    source = Path(__file__).resolve().parent
    for name in ("daemon.py", "ctl.py", "security.py"):
        target = Path("/opt/tuhui-updater") / name
        if target.exists() or target.is_symlink():
            protected_path(target)
        shutil.copyfile(source / name, target)
        os.chmod(target, 0o755)
        os.chown(target, 0, 0)
    create_secret(base / "run" / "token", secrets.token_hex(32) + "\n", args.socket_group)
    create_secret(base / "run" / "github-token", "", args.socket_group)
    config = {
        "format": 1,
        "projectDirectory": str(project), "projectName": args.project_name,
        "composeFiles": args.compose_file,
        "privateFiles": args.private_file,
        "repository": args.repository,
        "stateDirectory": str(base / "state"), "runDirectory": str(base / "run"),
        "registryDirectory": str(base / "registry"),
        "githubTokenFile": str(base / "run" / "github-token"),
        "socketGroup": args.socket_group, "dockerBinary": args.docker_binary,
        "drainTimeoutSeconds": 900,
    }
    if args.env_file:
        config["envFile"] = args.env_file
    config_path = Path("/etc/tuhui-updater/config.json")
    temporary_config = config_path.with_name(".config-check.json")
    try:
        atomic_json(temporary_config, config)
        configuration(temporary_config)
    finally:
        temporary_config.unlink(missing_ok=True)
    atomic_json(config_path, config)
    unit = """[Unit]
Description=TUHUI independent Docker Compose updater
After=docker.service network-online.target
Wants=network-online.target
Requires=docker.service

[Service]
Type=simple
User=root
UMask=0077
ExecStart=/usr/bin/python3 /opt/tuhui-updater/daemon.py --config /etc/tuhui-updater/config.json
Restart=on-failure
RestartSec=5
TimeoutStopSec=15
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=/var/lib/tuhui-updater
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
LockPersonality=true

[Install]
WantedBy=multi-user.target
"""
    unit_file = Path("/etc/systemd/system/tuhui-updater.service")
    protected_path(unit_file.parent, directory=True)
    require(not unit_file.exists() and not unit_file.is_symlink(), "SERVICE_ALREADY_EXISTS")
    unit_file.write_text(unit, encoding="utf-8")
    os.chmod(unit_file, 0o644)
    if args.start:
        subprocess.run(["systemctl", "daemon-reload"], check=True)
        subprocess.run(["systemctl", "enable", "--now", "tuhui-updater.service"], check=True)
    print("Installed /etc/tuhui-updater/config.json and tuhui-updater.service.")
    print("Private GitHub token: /var/lib/tuhui-updater/run/github-token (edit securely; never commit).")
    print("Private registry config: /var/lib/tuhui-updater/registry (use docker --config here).")
    print("No application container, database, existing secret or volume was changed.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project-directory", required=True)
    parser.add_argument("--project-name", required=True)
    parser.add_argument("--compose-file", action="append", required=True, help="Absolute file path; repeat in the normal Compose order, including the optional updater override")
    parser.add_argument("--env-file")
    parser.add_argument("--private-file", action="append", default=[], help="Existing runtime configuration file to include in private upgrade backups")
    parser.add_argument("--repository", default="lc020425-lang/ai-drawing-platform")
    parser.add_argument("--socket-group", type=int, default=1000)
    parser.add_argument("--docker-binary", choices=("/usr/bin/docker", "/usr/local/bin/docker"), default="/usr/bin/docker")
    parser.add_argument("--start", action="store_true", help="Enable/start only the independent controller, never the application")
    args = parser.parse_args()
    try:
        install(args)
    except (UpdateError, SecurityError, OSError, subprocess.SubprocessError, ValueError) as error:
        print(error.code if isinstance(error, (UpdateError, SecurityError)) else "UPDATER_INSTALL_FAILED", file=sys.stderr)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
