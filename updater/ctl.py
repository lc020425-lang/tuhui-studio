#!/usr/bin/env python3
"""Private host recovery client; credentials are read from protected files, never argv."""
import argparse
import http.client
import json
import os
import socket
import sys

from daemon import (UpdateError, configuration, encoded, require, Journal, Docker,
                    manifest, same_build, build_info, BUILD_SCRIPT, fingerprint,
                    atomic_json, read_json)
from pathlib import Path


class UnixConnection(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__("localhost", timeout=30)
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


def reseal(config):
    """An explicit offline root action after a separately verified manual change."""
    import fcntl
    require(os.geteuid() == 0, "ROOT_REQUIRED")
    journal = Journal(config["stateDirectory"], config["runDirectory"])
    descriptor = os.open(journal.directory / "daemon.lock", os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise UpdateError("STOP_UPDATER_BEFORE_RESEAL") from error
        state = journal.read()
        require(state and not state.get("recoveryRequired") and not state.get("operation", {}).get("active") and not journal.hold_file.exists(), "UPDATE_RECOVERY_REQUIRED")
        current = manifest(state["current"], config["repository"], local=True)
        docker = Docker(config, journal)
        app, worker = docker.inspect("app"), docker.inspect("worker")
        require(app.get("Image") == worker.get("Image"), "API_WORKER_IMAGE_MISMATCH")
        expected = current["image"] if current["image"].startswith("sha256:") else docker.json(["image", "inspect", current["image"]])[0]["Id"]
        require(app.get("Image") == expected, "MANUAL_VERSION_CHANGE_REQUIRES_NEW_BASELINE")
        runtime = build_info(docker.json(["exec", docker.container("app"), "node", "-e", BUILD_SCRIPT]))
        require(same_build(runtime, current), "CURRENT_BUILD_CHANGED")
        inventory = docker.inventory()
        require(fingerprint(inventory) == current["schemaFingerprint"], "IMAGE_MIGRATIONS_MISMATCH")
        docker.database_matches(inventory)
        docker.persistent_storage(app, worker)
        if journal.compose_file.exists():
            atomic_json(journal.directory / ("compose.before-reseal." + __import__("secrets").token_hex(8) + ".json"), read_json(journal.compose_file, 1048576))
        docker.seal({"app": app, "worker": worker, "postgres": docker.inspect("postgres"), "redis": docker.inspect("redis"), "migrate": docker.inspect("migrate")}, refresh=True)
        print("Resealed the existing running deployment; no container or data was changed.")
    finally:
        os.close(descriptor)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("status", "rollback", "reseal"))
    parser.add_argument("--config", default="/etc/tuhui-updater/config.json")
    parser.add_argument("--version")
    parser.add_argument("--expected-current-version")
    args = parser.parse_args()
    try:
        config = configuration(args.config)
        if args.command == "reseal":
            reseal(config)
            return
        root = Path(config["runDirectory"])
        token = (root / "token").read_text("ascii").strip()
        connection = UnixConnection(str(root / "updater.sock"))
        headers = {"Authorization": "Bearer " + token}
        if args.command == "status":
            connection.request("GET", "/status", headers=headers)
        else:
            require(args.version and args.expected_current_version, "ROLLBACK_VERSION_REQUIRED", 400)
            headers["Content-Type"] = "application/json"
            connection.request("POST", "/operations", body=encoded({"kind": "rollback", "version": args.version, "expectedCurrentVersion": args.expected_current_version}), headers=headers)
        response = connection.getresponse()
        payload = response.read(262145)
        require(len(payload) <= 262144, "RESPONSE_TOO_LARGE")
        print(json.dumps(json.loads(payload), ensure_ascii=False, indent=2))
        require(response.status in (200, 202), "UPDATER_REQUEST_FAILED")
    except (UpdateError, OSError, ValueError) as error:
        print(error.code if isinstance(error, UpdateError) else "UPDATER_UNAVAILABLE", file=sys.stderr)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
