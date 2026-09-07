'use strict';

const fs = require('node:fs');
const {
  createStore
} = require('./store.cjs');
const {
  createCommands
} = require('./docker.cjs');
const {
  createReleaseClient
} = require('./releases.cjs');
const {
  createEffects
} = require('./effects.cjs');
const {
  createUpdater
} = require('./engine.cjs');
const {
  createUpdateServer
} = require('./http.cjs');
function main() {
  const token = fs.readFileSync('/run/secrets/update-token', 'utf8').trim();
  const githubToken = fs.readFileSync('/run/secrets/github-token', 'utf8').trim();
  const imageRepository = process.env.UPDATE_IMAGE_REPOSITORY;
  const store = createStore('/control');
  const commands = createCommands({
    directory: process.env.UPDATE_INSTALL_DIR,
    project: process.env.UPDATE_PROJECT,
    imageRepository,
    writeImage: store.image
  });
  const releases = createReleaseClient({
    repository: process.env.UPDATE_GITHUB_REPOSITORY,
    imageRepository,
    token: githubToken
  });
  const effects = createEffects({
    commands,
    releases,
    token
  });
  const updater = createUpdater({
    store,
    effects,
    imageRepository
  });
  const server = createUpdateServer({
    updater,
    token
  });
  server.listen(8090, '0.0.0.0', () => console.log('Project updater listening on private container network; no host port is published.'));
  server.on('error', () => {
    console.error('Updater listener failed; check server-side installation.');
    process.exitCode = 1;
  });
}
if (require.main === module) {
  try {
    main();
  } catch {
    console.error('Updater refused startup: check server-side release state and secret files. Values were not logged.');
    process.exitCode = 1;
  }
}
module.exports = {
  main
};
