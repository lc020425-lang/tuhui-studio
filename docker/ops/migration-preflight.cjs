'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  createHash
} = require('node:crypto');
const {
  execFileSync
} = require('node:child_process');
const hash = value => createHash('sha256').update(value).digest('hex');
function readMigrations(directory) {
  return fs.readdirSync(directory, {
    withFileTypes: true
  }).filter(e => e.isDirectory()).map(e => {
    assert.match(e.name, /^[A-Za-z0-9_-]+$/);
    const file = path.join(directory, e.name, 'migration.sql');
    assert.ok(!fs.lstatSync(file).isSymbolicLink());
    return {
      name: e.name,
      checksum: hash(fs.readFileSync(file))
    };
  }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}
function migrationsFingerprint(migrations) {
  return hash(JSON.stringify(migrations));
}
function validateHistory(applied, migrations, kind) {
  assert.ok(kind === 'upgrade' || kind === 'rollback');
  assert.ok(Array.isArray(applied) && applied.length <= migrations.length);
  if (kind === 'rollback') assert.equal(applied.length, migrations.length, 'Rollback requires identical applied migration history');
  applied.forEach((row, index) => {
    assert.equal(row.name, migrations[index].name, 'Database history must be an exact prefix of target history');
    assert.equal(row.checksum, migrations[index].checksum, 'Historical SQL changed');
    assert.equal(row.finished, true, 'Unfinished migration');
    assert.equal(row.rolledBack, false, 'Rolled-back migration requires manual review');
  });
}
function rehearse({
  snapshotDir = '/snapshot',
  backendDir = '/app/backend',
  prismaCli = path.join(backendDir, 'node_modules/prisma/build/index.js'),
  metadataPath = '/app/release.json',
  workDir = '/tmp',
  kind = 'upgrade'
} = {}) {
  const snapshot = path.join(snapshotDir, 'app.db'),
    receiptPath = path.join(snapshotDir, 'snapshot.json');
  assert.ok(!fs.lstatSync(snapshot).isSymbolicLink() && !fs.lstatSync(receiptPath).isSymbolicLink());
  assert.ok(fs.statSync(snapshot).size <= 128 * 1024 * 1024);
  assert.ok(fs.statSync(receiptPath).size < 1024 * 1024);
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.format, 1);
  assert.equal(receipt.bytes, fs.statSync(snapshot).size);
  assert.equal(receipt.sha256, hash(fs.readFileSync(snapshot)));
  const migrations = readMigrations(path.join(backendDir, 'prisma/migrations'));
  const meta = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  assert.equal(meta.schemaFingerprint, migrationsFingerprint(migrations), 'Image migration files differ from build metadata');
  validateHistory(receipt.appliedMigrations, migrations, kind);
  const scratch = fs.mkdtempSync(path.join(workDir, 'ai-drawing-rehearsal-'));
  const copy = path.join(scratch, 'app.db');
  fs.copyFileSync(snapshot, copy, fs.constants.COPYFILE_EXCL);
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    USERPROFILE: scratch,
    TEMP: scratch,
    TMP: scratch,
    NODE_OPTIONS: process.env.NODE_OPTIONS || '',
    NODE_ENV: 'test',
    HOME: scratch,
    DATABASE_URL: 'file:' + copy.replace(/\\/g, '/'),
    DOTENV_CONFIG_PATH: path.join(scratch, 'absent.env'),
    PRISMA_GENERATE_SKIP_AUTOINSTALL: 'true',
    CHECKPOINT_DISABLE: '1'
  };
  // The only target is a newly copied SQLite in tmpfs. Docker also disables all network access.
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy', '--schema', path.join(backendDir, 'prisma/schema.prisma')], {
    cwd: scratch,
    env,
    shell: false,
    timeout: 120000,
    stdio: 'pipe'
  });
  return {
    migrations: migrations.length,
    verifiedSnapshot: receipt.sha256
  };
}
if (require.main === module) {
  try {
    assert.equal(process.argv.length, 3);
    rehearse({
      kind: process.argv[2]
    });
    console.log('Migration rehearsal succeeded on isolated copy; no application database was modified.');
  } catch {
    console.error('Migration rehearsal refused or failed. Source database and backup remain unchanged.');
    process.exitCode = 1;
  }
}
module.exports = {
  readMigrations,
  migrationsFingerprint,
  validateHistory,
  rehearse
};
