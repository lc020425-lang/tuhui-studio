'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_REPOSITORY = 'lc020425-lang/ai-drawing-platform';
const STABLE_VERSION = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
const REVISION = /^[0-9a-f]{40}$/;
const digest = value => createHash('sha256').update(value).digest('hex');

/** Names and exact SQL bytes are the same information recorded by Prisma. */
function readMigrations(root) {
  const directory = path.join(root, 'backend/prisma/migrations');
  const migrations = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('Migration links are not supported');
    if (!entry.isDirectory()) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(entry.name)) throw new Error('Invalid migration name');
    const file = path.join(directory, entry.name, 'migration.sql');
    if (!fs.lstatSync(file).isFile()) throw new Error('Migration SQL must be a regular file');
    migrations.push({ name: entry.name, sha256: digest(fs.readFileSync(file)) });
  }
  migrations.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  if (!migrations.length) throw new Error('At least one PostgreSQL migration is required');
  return migrations;
}

function createMetadata(options = {}) {
  const root = path.resolve(options.root || path.join(__dirname, '..'));
  const canonical = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
  if (!STABLE_VERSION.test(canonical)) throw new Error('VERSION must be a stable semantic version');
  const version = options.version || canonical;
  if (version !== canonical) throw new Error('Build version does not match VERSION');
  if (options.tag !== undefined && options.tag !== `v${version}`) throw new Error('Release tag does not match VERSION');
  const revision = options.revision || 'unknown';
  const buildType = options.buildType || 'source';
  if (!['source', 'release'].includes(buildType)) throw new Error('Invalid build type');
  if (!REVISION.test(revision) && !(buildType === 'source' && (revision === 'unknown' || /^[0-9a-f]{40}-dirty\.[0-9a-f]{12}$/.test(revision)))) throw new Error('A full commit SHA is required');
  const builtAt = options.builtAt || new Date().toISOString();
  if (typeof builtAt !== 'string' || !Number.isFinite(Date.parse(builtAt)) || new Date(builtAt).toISOString() !== builtAt) {
    throw new Error('Build time must be an ISO UTC timestamp with milliseconds');
  }
  const migrations = readMigrations(root);
  const metadata = {
    format: 1, version, revision, builtAt,
    schemaFingerprint: digest(JSON.stringify(migrations)),
    dataEpoch: 'postgres-v1', buildType, migrations,
    capabilities: ['personal-edition-v1'],
  };
  if (options.image !== undefined) {
    if (buildType !== 'release' || options.tag !== `v${version}`) throw new Error('An install manifest requires a validated release tag');
    const repository = options.repository || DEFAULT_REPOSITORY;
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error('Invalid repository');
    const prefix = `ghcr.io/${repository.toLowerCase()}@sha256:`;
    if (typeof options.image !== 'string' || !options.image.startsWith(prefix)
      || !/^[0-9a-f]{64}$/.test(options.image.slice(prefix.length))) {
      throw new Error('Image must be the repository immutable SHA-256 digest');
    }
    metadata.image = options.image;
  }
  return metadata;
}

function main(args = process.argv.slice(2), env = process.env) {
  const values = {};
  const flags = new Set(['--root', '--version', '--revision', '--built-at', '--build-type', '--image', '--repository', '--output', '--tag']);
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!flags.has(flag) || typeof args[i + 1] !== 'string' || args[i + 1].startsWith('--') || Object.hasOwn(values, flag)) {
      throw new Error('Expected unique known --option value arguments');
    }
    values[flag] = args[i + 1];
  }
  const result = createMetadata({
    root: values['--root'], version: values['--version'] || env.APP_VERSION,
    revision: values['--revision'] || env.APP_REVISION,
    builtAt: values['--built-at'] || env.APP_BUILD_TIME,
    buildType: values['--build-type'] || env.APP_BUILD_TYPE,
    tag: values['--tag'], image: values['--image'], repository: values['--repository'],
  });
  const json = `${JSON.stringify(result, null, 2)}\n`;
  if (values['--output']) fs.writeFileSync(values['--output'], json, { mode: 0o644 });
  else process.stdout.write(json);
  return result;
}

module.exports = { createMetadata, readMigrations, main };
if (require.main === module) {
  try { main(); }
  catch (error) { process.stderr.write(`Release metadata: ${error.message}\n`); process.exitCode = 1; }
}
