'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { schemaFingerprint, defaultMigrationsDir } = require('./schema-fingerprint.cjs');
const { parseArgs, writeJSON, main } = require('./cli.cjs');
const defaultCompatibilityFile = path.resolve(__dirname, '../../release/compatibility.json');
const stableVersion = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const fields = ['version', 'revision', 'builtAt', 'schemaFingerprint', 'dataEpoch'];

function exactKeys(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) {
    throw new Error(label + ' must contain exactly: ' + keys.join(', '));
  }
}
function isStableVersion(value) {
  return typeof value === 'string' && value.trim() === value && stableVersion.test(value);
}
function versionFromTag(tag) {
  if (typeof tag !== 'string' || !tag.startsWith('v') || !isStableVersion(tag.slice(1))) {
    throw new Error('Release tag must be stable vX.Y.Z (no prerelease, build suffix, or leading zero)');
  }
  return tag.slice(1);
}
function isHex(value, length) {
  return typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);
}
function isTimestamp(value) {
  // Complete ISO 8601 timestamps only, including an explicit timezone. Check the
  // calendar independently: Date.parse alone silently accepts February 30.
  if (typeof value !== 'string' || value.trim() !== value
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) return false;
  const calendar = new Date(value.slice(0, 19) + 'Z');
  return Number.isFinite(calendar.getTime()) && calendar.toISOString().slice(0, 19) === value.slice(0, 19)
    && Number.isFinite(Date.parse(value));
}
function readDataEpoch(compatibilityFile = defaultCompatibilityFile) {
  const policy = JSON.parse(fs.readFileSync(compatibilityFile, 'utf8'));
  exactKeys(policy, ['dataEpoch'], 'Release compatibility policy');
  if (!Number.isSafeInteger(policy.dataEpoch) || policy.dataEpoch < 1) {
    throw new Error('Release policy dataEpoch must be a positive safe integer');
  }
  return policy.dataEpoch;
}
function validateBuildInfo(info, { allowDevelopment = true } = {}) {
  exactKeys(info, fields, 'Build metadata');
  const development = allowDevelopment && info.version === '0.0.0-dev';
  if (!development && !isStableVersion(info.version)) throw new Error('Build version must be a stable X.Y.Z');
  if (!(development && info.revision === 'unknown') && !isHex(info.revision, 40)) {
    throw new Error('Build revision must be 40 lowercase hex characters');
  }
  if (!(development && info.builtAt === null) && !isTimestamp(info.builtAt)) {
    throw new Error('Build builtAt must be a valid ISO timestamp');
  }
  if (!isHex(info.schemaFingerprint, 64)) throw new Error('schemaFingerprint must be 64 lowercase hex characters');
  if (!(development && info.dataEpoch === null) && (!Number.isSafeInteger(info.dataEpoch) || info.dataEpoch < 1)) {
    throw new Error('Build dataEpoch must be a positive safe integer');
  }
  return info;
}
function createBuildInfo({ tag = '', revision = 'unknown', builtAt = null,
  migrationsDir = defaultMigrationsDir, compatibilityFile = defaultCompatibilityFile } = {}) {
  if (typeof tag !== 'string') throw new Error('Release tag must be stable vX.Y.Z');
  return validateBuildInfo({
    version: tag === '' ? '0.0.0-dev' : versionFromTag(tag), revision, builtAt,
    schemaFingerprint: schemaFingerprint(migrationsDir, { requireLF: tag !== '' }), dataEpoch: readDataEpoch(compatibilityFile),
  });
}

if (require.main === module) main(() => {
  const args = parseArgs(process.argv.slice(2),
    ['--tag', '--revision', '--built-at', '--migrations', '--policy', '--output'], ['--output']);
  const info = createBuildInfo({
    tag: args['--tag'], revision: args['--revision'], builtAt: args['--built-at'] || null,
    migrationsDir: args['--migrations'], compatibilityFile: args['--policy'],
  });
  writeJSON(args['--output'], info);
});

module.exports = { createBuildInfo, validateBuildInfo, versionFromTag, readDataEpoch, defaultCompatibilityFile };
