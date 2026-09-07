"""Consistent SQLite-only snapshot. Never resets, migrates, or restores a live DB."""
from contextlib import closing
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import sys

MAX_DATABASE_BYTES = 128 * 1024 * 1024


def snapshot(data_root: Path, operation_id: str):
    if not re.fullmatch(r"[a-f0-9]{32}", operation_id):
        raise ValueError("Invalid operation identity")
    root = data_root.resolve(strict=True)
    source = root / "app.db"
    if source.is_symlink() or not source.is_file():
        raise ValueError("Expected existing local SQLite file")
    backups = root / "backups"
    if backups.is_symlink():
        raise ValueError("Backup root cannot be a link")
    destination = backups / operation_id
    target = destination / "app.db"
    old_umask = os.umask(0o077)
    try:
        # A sqlite3 connection context commits/rolls back but does not close it.
        # closing() also releases the pinned read transaction on every failure path.
        with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True, timeout=5)) as original:
            original.execute("BEGIN")
            # Count logical pages in this same snapshot, including committed WAL data.
            # The main file's stat size can be tiny even for a very large database.
            page_count = original.execute("PRAGMA page_count").fetchone()[0]
            page_size = original.execute("PRAGMA page_size").fetchone()[0]
            logical_bytes = page_count * page_size
            if page_count <= 0 or page_size <= 0 or logical_bytes > MAX_DATABASE_BYTES:
                raise ValueError("SQLite exceeds bounded automatic rehearsal size; use a reviewed manual upgrade")
            if shutil.disk_usage(root).free < logical_bytes * 2 + MAX_DATABASE_BYTES:
                raise ValueError("Not enough free space for a retained snapshot")
            if original.execute("PRAGMA quick_check").fetchone() != ("ok",):
                raise ValueError("Source SQLite integrity check failed")

            def check_progress(status, remaining, total):
                if (total < 0 or remaining < 0 or remaining > total
                        or total * page_size > min(logical_bytes, MAX_DATABASE_BYTES)):
                    raise ValueError("Snapshot exceeds bounded rehearsal size")

            # Admission and capacity checks finish before creating any backup output.
            backups.mkdir(mode=0o700, exist_ok=True)
            destination.mkdir(mode=0o700, exist_ok=False)
            with closing(sqlite3.connect(target)) as copy:
                original.backup(copy, pages=256, progress=check_progress, sleep=0.02)
                if copy.execute("PRAGMA quick_check").fetchone() != ("ok",):
                    raise ValueError("Snapshot integrity check failed")
                rows = copy.execute('SELECT migration_name,checksum,finished_at,rolled_back_at,started_at FROM _prisma_migrations ORDER BY migration_name').fetchall()
        if target.stat().st_size > MAX_DATABASE_BYTES:
            raise ValueError("Snapshot exceeds bounded rehearsal size")
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        receipt = {"format": 1, "operationId": operation_id, "createdAt": datetime.datetime.now(datetime.timezone.utc).isoformat(), "bytes": target.stat().st_size, "sha256": digest,
                   "appliedMigrations": [{"name": row[0], "checksum": row[1], "finished": row[2] is not None, "rolledBack": row[3] is not None, "startedAt": str(row[4])} for row in rows]}
        with (destination / "snapshot.json").open("x", encoding="utf-8") as output:
            json.dump(receipt, output)
            output.flush()
            os.fsync(output.fileno())
        with target.open("rb+") as db_file:
            os.fsync(db_file.fileno())
        return receipt
    finally:
        os.umask(old_umask)


if __name__ == "__main__":
    try:
        if len(sys.argv) != 2:
            raise ValueError("Expected an operation identity")
        snapshot(Path("/data"), sys.argv[1])
        print("SQLite snapshot completed; source was not reset or overwritten.")
    except Exception:
        print("SQLite snapshot refused or failed; existing data and partial backup are preserved.", file=sys.stderr)
        sys.exit(1)
