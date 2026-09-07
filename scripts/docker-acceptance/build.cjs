'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  docker,
  loadRun,
  saveRun
} = require('./host.cjs');
function build(run) {
  if (run.images) throw Error('Images already built; use the existing receipt rather than overwriting tags');
  const context = path.join(run.directory, 'context');
  const base = 'public.ecr.aws/docker/library/node@sha256:d649c27dae7ba0137b3cef5dd75baa422c08dc3d9e3fc0c23dfb172dc3cc6436';
  console.log('Building isolated app fixture from the existing reviewed Node 22 base...');
  const first = run.id + ':app-1';
  docker(run, ['build', '--progress=plain', '--platform', 'linux/amd64', '--label', 'com.ai-drawing.acceptance=' + run.id, '--build-arg', 'NODE_IMAGE=' + base, '--build-arg', 'RELEASE_TAG=v0.0.1', '--build-arg', 'RELEASE_REVISION=' + run.fixtureRevision, '--build-arg', 'RELEASE_BUILT_AT=' + run.builtAt, '-t', first, context], {
    timeout: 1200000,
    log: 'build-app.log'
  });
  run.images = {
    first
  };
  saveRun(run);
  console.log('Building the independent updater (container-only Docker CLI, no host installation)...');
  const updater = run.id + ':updater';
  docker(run, ['build', '--progress=plain', '--platform', 'linux/amd64', '--label', 'com.ai-drawing.acceptance=' + run.id, '--build-arg', 'NODE_IMAGE=' + base, '--build-arg', 'DOCKER_CLI_IMAGE=public.ecr.aws/docker/library/docker:28-cli', '-f', path.join(context, 'deploy/updater/Dockerfile'), '-t', updater, context], {
    timeout: 1200000,
    log: 'build-updater.log'
  });
  run.images.updater = updater;
  saveRun(run);
  console.log('App and updater fixture builds succeeded; no remote image publication performed.');
}
if (require.main === module) {
  try {
    build(loadRun(process.argv[2]));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
module.exports = {
  build
};
