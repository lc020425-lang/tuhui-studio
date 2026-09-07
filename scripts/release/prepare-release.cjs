'use strict';

const fs = require('node:fs');
const { createBuildInfo } = require('./build-metadata.cjs');
const { validateRepository } = require('./release-manifest.cjs');
const { parseArgs, writeJSON, main } = require('./cli.cjs');

// This script only writes local build metadata and GitHub step outputs. It never
// authenticates, fetches a release, starts Docker, or performs publication.
if (require.main === module) main(() => {
  const args = parseArgs(process.argv.slice(2),
    ['--tag', '--revision', '--repository', '--built-at', '--migrations', '--policy', '--output', '--github-output'],
    ['--tag', '--revision', '--repository', '--output', '--github-output']);
  const repository = validateRepository('ghcr.io/' + args['--repository'].toLowerCase());
  const info = createBuildInfo({
    tag: args['--tag'], revision: args['--revision'], builtAt: args['--built-at'] || new Date().toISOString(),
    migrationsDir: args['--migrations'], compatibilityFile: args['--policy'],
  });
  const outputs = { tag: args['--tag'], ...info, repository, updaterRepository: repository + '-updater' };
  // All output values have already been validated as single-line scalars.
  writeJSON(args['--output'], info);
  fs.appendFileSync(args['--github-output'], Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join(''));
});
