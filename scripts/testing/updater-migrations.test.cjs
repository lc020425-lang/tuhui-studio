'use strict';

const {
  test
} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  spawnSync
} = require('node:child_process');
const {
  validateHistory,
  migrationsFingerprint
} = require('../../docker/ops/migration-preflight.cjs');
const migrations = [{
  name: '202609070001_base',
  checksum: 'a'.repeat(64)
}, {
  name: '202609070002_next',
  checksum: 'b'.repeat(64)
}];
const applied = m => ({
  ...m,
  finished: true,
  rolledBack: false,
  startedAt: '2026-09-07T00:00:00Z'
});
test('migration rehearsal rejects changed/history gaps/failed migrations and cross-schema rollback', () => {
  assert.doesNotThrow(() => validateHistory([applied(migrations[0])], migrations, 'upgrade'));
  for (const history of [[applied(migrations[1])], [{
    ...applied(migrations[0]),
    checksum: 'c'.repeat(64)
  }], [{
    ...applied(migrations[0]),
    finished: false
  }], [{
    ...applied(migrations[0]),
    rolledBack: true
  }], [applied(migrations[0]), applied(migrations[0])]]) assert.throws(() => validateHistory(history, migrations, 'upgrade'));
  assert.throws(() => validateHistory([applied(migrations[0])], migrations, 'rollback'));
  assert.doesNotThrow(() => validateHistory(migrations.map(applied), migrations, 'rollback'));
  assert.match(migrationsFingerprint(migrations), /^[a-f0-9]{64}$/);
});
test('SQLite snapshot is a new consistent file, preserves source and refuses existing backup', () => {
  const python = process.platform === 'win32' ? 'python.exe' : 'python3';
  const probe = spawnSync(python, ['--version'], {
    encoding: 'utf8'
  });
  assert.equal(probe.status, 0, 'Python required for verified release tooling; install is never automatic');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aip-snapshot-test-'));
  const script = path.resolve(__dirname, '../../docker/ops/sqlite-snapshot.py');
  const code = 'import importlib.util,pathlib,sqlite3,sys,json\nroot=pathlib.Path(sys.argv[1]);s=importlib.util.spec_from_file_location("snapshot",sys.argv[2]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\nc=sqlite3.connect(root/"app.db");c.executescript("CREATE TABLE _prisma_migrations(id TEXT, checksum TEXT, migration_name TEXT, finished_at TEXT, rolled_back_at TEXT, started_at TEXT); CREATE TABLE sample(id INTEGER, value TEXT);");c.execute("INSERT INTO sample VALUES(1,?)",("retained",));c.commit();c.close()\nr=m.snapshot(root,"a"*32);assert sqlite3.connect(root/"backups"/("a"*32)/"app.db").execute("SELECT value FROM sample").fetchone()[0]=="retained"\ntry:m.snapshot(root,"a"*32);raise AssertionError("must refuse existing backup")\nexcept FileExistsError:pass\nassert sqlite3.connect(root/"app.db").execute("SELECT value FROM sample").fetchone()[0]=="retained"\nprint("snapshot-ok")';
  const result = spawnSync(python, ['-I', '-B', '-c', code, dir, script], {
    encoding: 'utf8',
    timeout: 10000
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /snapshot-ok/);
});


function snapshotScenario(code) {
  const python = process.platform === 'win32' ? 'python.exe' : 'python3';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aip-wal-snapshot-test-'));
  const script = path.resolve(__dirname, '../../docker/ops/sqlite-snapshot.py');
  const prelude = `
import importlib.util, pathlib, sqlite3, sys
from contextlib import closing
from types import SimpleNamespace
root = pathlib.Path(sys.argv[1])
spec = importlib.util.spec_from_file_location('snapshot_fixture', sys.argv[2])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
connect = sqlite3.connect

def source(payload=524288):
    writer = connect(root / 'app.db')
    writer.execute('PRAGMA journal_mode=WAL')
    writer.execute('PRAGMA wal_autocheckpoint=0')
    writer.executescript('CREATE TABLE _prisma_migrations(migration_name TEXT,checksum TEXT,finished_at TEXT,rolled_back_at TEXT,started_at TEXT); CREATE TABLE sample(payload BLOB);')
    writer.execute('INSERT INTO sample VALUES (zeroblob(?))', (payload,))
    writer.commit()
    return writer

operation = 'a' * 32
target = root / 'backups' / operation / 'app.db'
`;
  const result = spawnSync(python, ['-I', '-B', '-c', prelude + code, dir, script], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

test('oversized WAL database is refused before a backup file is written', () => snapshotScenario(`
m.MAX_DATABASE_BYTES = 16384
with closing(source()) as writer:
    assert (root / 'app.db').stat().st_size < m.MAX_DATABASE_BYTES
    assert (root / 'app.db-wal').stat().st_size > m.MAX_DATABASE_BYTES
    try:
        m.snapshot(root, operation)
        raise AssertionError('Oversized logical database was accepted')
    except ValueError:
        pass
    assert not target.exists(), 'Size admission ran only after writing the oversized backup'
    assert writer.execute('SELECT length(payload) FROM sample').fetchone()[0] == 524288
`));

test('snapshot capacity reserves the logical WAL-backed size, not the main-file size', () => snapshotScenario(`
m.MAX_DATABASE_BYTES = 2 * 1024 * 1024
with closing(source()) as writer:
    logical = writer.execute('PRAGMA page_count').fetchone()[0] * writer.execute('PRAGMA page_size').fetchone()[0]
    free = m.MAX_DATABASE_BYTES + logical
    assert free > (root / 'app.db').stat().st_size * 2 + m.MAX_DATABASE_BYTES
    m.shutil.disk_usage = lambda directory: SimpleNamespace(free=free)
    try:
        m.snapshot(root, operation)
        raise AssertionError('Insufficient logical backup capacity was accepted')
    except ValueError as error:
        assert 'free space' in str(error)
    assert not target.exists(), 'Capacity must be checked before copying'
`));

test('snapshot sizing and copying share one read transaction despite a concurrent WAL commit', () => snapshotScenario(`
with closing(source()) as writer:
    class ConcurrentWrite(sqlite3.Connection):
        def backup(self, target, **options):
            assert self.in_transaction, 'Source sizing and copying need one explicit read transaction'
            writer.execute('INSERT INTO sample VALUES (?)', (b'committed-after-sizing',))
            writer.commit()
            return super().backup(target, **options)
    m.sqlite3.connect = lambda *args, **kwargs: connect(*args, factory=ConcurrentWrite, **kwargs)
    m.snapshot(root, operation)
    with closing(connect(target)) as copy:
        assert copy.execute('SELECT COUNT(*) FROM sample').fetchone()[0] == 1, 'Backup included a commit made after sizing'
    assert writer.execute('SELECT COUNT(*) FROM sample').fetchone()[0] == 2
`));

test('backup progress refuses an over-limit page count before completing or publishing a receipt', () => snapshotScenario(`
m.MAX_DATABASE_BYTES = 4 * 1024 * 1024
with closing(source(payload=2 * 1024 * 1024)) as writer:
    page_size = writer.execute('PRAGMA page_size').fetchone()[0]
    logical = writer.execute('PRAGMA page_count').fetchone()[0] * page_size
    class OverflowProgress(sqlite3.Connection):
        def backup(self, target, *, progress=None, **options):
            def overflow(status, remaining, total):
                if progress:
                    progress(status, remaining, m.MAX_DATABASE_BYTES // page_size + 1)
            return super().backup(target, progress=overflow, **options)
    m.sqlite3.connect = lambda *args, **kwargs: connect(*args, factory=OverflowProgress, **kwargs)
    try:
        m.snapshot(root, operation)
        raise AssertionError('Backup ignored an over-limit progress total')
    except ValueError:
        pass
    assert not (target.parent / 'snapshot.json').exists(), 'Failed copy published a receipt'
    assert not target.exists() or target.stat().st_size < logical, 'Over-limit copy was allowed to finish'
`));

for (const fail of [false, true]) {
  test(`snapshot closes all SQLite connections on ${fail ? 'failure' : 'success'}`, () => snapshotScenario(`
opened = []
with closing(source()) as writer:
    ${fail ? "writer.execute('DROP TABLE _prisma_migrations'); writer.commit()" : 'pass'}
    def tracked_connect(*args, **kwargs):
        connection = connect(*args, **kwargs)
        opened.append(connection)
        return connection
    m.sqlite3.connect = tracked_connect
    try:
        m.snapshot(root, operation)
        ${fail ? "raise AssertionError('Missing migration history was accepted')" : 'pass'}
    except sqlite3.OperationalError:
        ${fail ? 'pass' : 'raise'}
    assert len(opened) == 2
    for connection in opened:
        try:
            connection.execute('SELECT 1')
            raise AssertionError('Snapshot leaked an open SQLite connection')
        except sqlite3.ProgrammingError as error:
            assert 'closed' in str(error)
`));
}
