'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseArgs, main } = require('./cli.cjs');
const defaultMigrationsDir = path.resolve(__dirname, '../../backend/prisma/migrations');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
// Coordinator-approved immutable history, not a general CRLF allowance. The
// exact name is pinned even if someone removes all CR bytes from this SQL.
const legacyCRLFMigration = Object.freeze({
  name: '20260822120000_remove_sales_analysis',
  checksum: '40658adf5bc1f0da5150b387349eb9cae3fb9e2078874ede7d8f41ccdc6c708f',
});

function readMigrationInventory(migrationsDir = defaultMigrationsDir, { requireLF = false } = {}) {
  const root = fs.lstatSync(migrationsDir);
  if (!root.isDirectory() || root.isSymbolicLink()) throw new Error('Migrations root must be a real directory, not a link');
  const inventory = [];
  for (const entry of fs.readdirSync(migrationsDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('Migration inventory must not contain links');
    // Prisma's migration_lock.toml and other top-level files are not migrations.
    if (!entry.isDirectory()) continue;
    const sql = path.join(migrationsDir, entry.name, 'migration.sql');
    const stat = fs.lstatSync(sql);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('migration.sql must be a regular file, not a link');
    const bytes = fs.readFileSync(sql);
    const checksum = sha256(bytes);
    if (requireLF) {
      if (entry.name === legacyCRLFMigration.name) {
        if (checksum !== legacyCRLFMigration.checksum) throw new Error('Immutable legacy migration checksum mismatch; do not edit or normalize historical SQL');
      } else if (bytes.includes(13)) {
        throw new Error('Release migration line endings must be LF; use the CI checkout, never rewrite local history');
      }
    }
    inventory.push({ name: entry.name, checksum });
  }
  // Never localeCompare: names must sort identically in CI, images, and updater.
  return inventory.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

function schemaFingerprint(migrationsDir = defaultMigrationsDir, options = {}) {
  // SQL bytes are deliberately NOT decoded, trimmed, or newline-normalized.
  return sha256(JSON.stringify(readMigrationInventory(migrationsDir, options)));
}

if (require.main === module) main(() => {
  const args = parseArgs(process.argv.slice(2), ['--migrations', '--line-endings']);
  if (args['--line-endings'] !== undefined && args['--line-endings'] !== 'lf') throw new Error('The only supported line ending check is lf');
  console.log(schemaFingerprint(args['--migrations'], { requireLF: args['--line-endings'] === 'lf' }));
});

module.exports = { readMigrationInventory, schemaFingerprint, defaultMigrationsDir };
