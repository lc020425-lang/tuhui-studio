'use strict';

const fs = require('node:fs');
const { validateBuildInfo, versionFromTag } = require('./build-metadata.cjs');
const { parseArgs, writeJSON, main } = require('./cli.cjs');
const fields = ['format', 'version', 'revision', 'builtAt', 'schemaFingerprint', 'dataEpoch', 'image', 'updaterImage'];

function validateRepository(repository) {
  if (typeof repository !== 'string' || repository.trim() !== repository
      || !/^ghcr\.io\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/.test(repository)) {
    throw new Error('Configured image repository must be an untagged lowercase ghcr.io/owner/app repository');
  }
  return repository;
}
function validateImage(image, repository, field) {
  const prefix = repository + '@';
  if (typeof image !== 'string' || !image.startsWith(prefix)) throw new Error(field + ' must use its configured repository');
  const digest = image.slice(prefix.length);
  if (digest.length !== 71 || !/^sha256:[a-f0-9]{64}$/.test(digest)) {
    throw new Error(field + ' must be pinned to a lowercase SHA256 digest (no tag)');
  }
}
function validateReleaseManifest(value, { repository, tag } = {}) {
  validateRepository(repository);
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== fields.length || fields.some(field => !Object.hasOwn(value, field))) {
    throw new Error('Release manifest must contain exactly: ' + fields.join(', '));
  }
  if (value.format !== 1) throw new Error('Unsupported release manifest format');
  const { version, revision, builtAt, schemaFingerprint, dataEpoch } = value;
  validateBuildInfo({ version, revision, builtAt, schemaFingerprint, dataEpoch }, { allowDevelopment: false });
  if (tag !== undefined && versionFromTag(tag) !== version) throw new Error('Release tag does not match manifest version');
  validateImage(value.image, repository, 'image');
  validateImage(value.updaterImage, repository + '-updater', 'updaterImage');
  return value;
}
function createReleaseManifest({ buildInfo, repository, tag, digest, updaterDigest }) {
  validateBuildInfo(buildInfo, { allowDevelopment: false });
  // Creation always requires the exact stable tag; offline installer validation
  // may omit it, whereas GitHub release discovery must supply the actual tag.
  if (versionFromTag(tag) !== buildInfo.version) throw new Error('Release tag does not match build version');
  return validateReleaseManifest({
    format: 1, ...buildInfo,
    image: repository + '@' + digest,
    updaterImage: repository + '-updater@' + updaterDigest,
  }, { repository, tag });
}

if (require.main === module) main(() => {
  const [command, ...argv] = process.argv.slice(2);
  if (command === 'create') {
    const args = parseArgs(argv,
      ['--metadata', '--repository', '--tag', '--digest', '--updater-digest', '--output'],
      ['--metadata', '--repository', '--tag', '--digest', '--updater-digest', '--output']);
    const value = createReleaseManifest({
      buildInfo: JSON.parse(fs.readFileSync(args['--metadata'], 'utf8')),
      repository: args['--repository'], tag: args['--tag'], digest: args['--digest'], updaterDigest: args['--updater-digest'],
    });
    writeJSON(args['--output'], value);
  } else if (command === 'validate') {
    const args = parseArgs(argv, ['--manifest', '--repository', '--tag'], ['--manifest', '--repository']);
    validateReleaseManifest(JSON.parse(fs.readFileSync(args['--manifest'], 'utf8')),
      { repository: args['--repository'], tag: args['--tag'] });
    console.log('Release manifest is valid.');
  } else {
    throw new Error('Use release-manifest.cjs create or validate');
  }
});

module.exports = { createReleaseManifest, validateReleaseManifest, validateRepository };
