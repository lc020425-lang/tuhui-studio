'use strict';

const {
  test
} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  execFileSync
} = require('node:child_process');
const {
  createHash
} = require('node:crypto');
const {
  rehearse,
  readMigrations,
  migrationsFingerprint
} = require('../../docker/ops/migration-preflight.cjs');
test('real Prisma migrations rehearse on a new snapshot copy without changing source or backup', () => {
  const root = path.resolve(__dirname, '../..');
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'aip-real-rehearsal-'));
  const sourceDir = path.join(fixture, 'source'),
    candidate = path.join(fixture, 'candidate');
  fs.mkdirSync(sourceDir);
  fs.mkdirSync(candidate);
  fs.mkdirSync(path.join(candidate, 'prisma'));
  fs.copyFileSync(path.join(root, 'backend/prisma/schema.prisma'), path.join(candidate, 'prisma/schema.prisma'));
  fs.cpSync(path.join(root, 'backend/prisma/migrations'), path.join(candidate, 'prisma/migrations'), {
    recursive: true,
    filter: file => fs.statSync(file).isDirectory() || ['migration.sql', 'migration_lock.toml'].includes(path.basename(file))
  });
  // Only SQL/schema files are copied below; no application environment or real database.
  const prismaCli = path.join(root, 'backend/node_modules/prisma/build/index.js'),
    source = path.join(sourceDir, 'app.db');
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    NODE_ENV: 'test',
    HOME: fixture,
    USERPROFILE: fixture,
    TEMP: fixture,
    TMP: fixture,
    DATABASE_URL: 'file:' + source.replace(/\\/g, '/'),
    CHECKPOINT_DISABLE: '1',
    PRISMA_GENERATE_SKIP_AUTOINSTALL: 'true',
    NODE_OPTIONS: process.env.NODE_OPTIONS || ''
  };
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy', '--schema', path.join(candidate, 'prisma/schema.prisma')], {
    env,
    cwd: fixture,
    stdio: 'pipe',
    timeout: 120000
  });
  const python = process.platform === 'win32' ? 'python.exe' : 'python3';
  const id = 'e'.repeat(32);
  const snapshotCode = 'import importlib.util,pathlib,sys; s=importlib.util.spec_from_file_location("snap",sys.argv[1]); m=importlib.util.module_from_spec(s);s.loader.exec_module(m);m.snapshot(pathlib.Path(sys.argv[2]),sys.argv[3])';
  execFileSync(python, ['-I', '-c', snapshotCode, path.join(root, 'docker/ops/sqlite-snapshot.py'), sourceDir, id], {
    env,
    cwd: fixture,
    stdio: 'pipe',
    timeout: 30000
  });
  const snapshotDir = path.join(sourceDir, 'backups', id),
    snapshot = path.join(snapshotDir, 'app.db');
  const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    before = hash(source),
    backupBefore = hash(snapshot);
  const added = path.join(candidate, 'prisma/migrations/20990101000000_isolated_test_only');
  fs.mkdirSync(added);
  fs.writeFileSync(path.join(added, 'migration.sql'), 'CREATE TABLE "UpgradeRehearsalProof" ("id" INTEGER NOT NULL PRIMARY KEY );\n');
  const meta = path.join(fixture, 'release.json');
  const migrations = readMigrations(path.join(candidate, 'prisma/migrations'));
  fs.writeFileSync(meta, JSON.stringify({
    schemaFingerprint: migrationsFingerprint(migrations)
  }));
  const result = rehearse({
    snapshotDir,
    backendDir: candidate,
    prismaCli,
    metadataPath: meta,
    workDir: fixture,
    kind: 'upgrade'
  });
  assert.equal(result.migrations, migrations.length);
  assert.equal(hash(source), before);
  assert.equal(hash(snapshot), backupBefore);
  assert.throws(() => rehearse({
    snapshotDir,
    backendDir: candidate,
    prismaCli,
    metadataPath: meta,
    workDir: fixture,
    kind: 'rollback'
  }));
});
