'use strict';

// TEST-ONLY mounted entry point. This file is never copied into either release image.
const fs = require('node:fs');
const {
  execFile
} = require('node:child_process');
const {
  promisify
} = require('node:util');
const exec = promisify(execFile);
function validateFixture(c, flag) {
  if (!c || c.runId !== flag || !/^aip-accept-\d{8}-[a-f0-9]{12}$/.test(flag) || !/^127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(c.registry) || c.directory !== '/var/lib/docker/volumes/' + flag + '-data/_data/install' || c.project !== flag) throw Error('Not an isolated acceptance installation');
  for (const [key, value] of Object.entries(c.images)) {
    if (!/^ghcr\.io\/acceptance\/local-fixture(?:-updater)?@sha256:[a-f0-9]{64}$/.test(key) || typeof value !== 'string' || !value.startsWith(c.registry + '/') || !/^\/(?:app|updater)@sha256:[a-f0-9]{64}$/.test(value.slice(c.registry.length)) || key.slice(-64) !== value.slice(-64)) throw Error('Invalid loopback-only image map');
  }
  return c;
}
function mapImage(value, c) {
  if (Object.hasOwn(c.images, value)) return c.images[value];
  if (typeof value === 'string' && value.includes('ghcr.io/')) throw Error('Unmapped registry request refused');
  return value;
}
function main() {
  const c = validateFixture(JSON.parse(fs.readFileSync('/test-fixtures/config.json', 'utf8')), process.env.UPDATE_ACCEPTANCE_FIXTURE);
  const {
    createStore
  } = require('/updater/store.cjs');
  const {
    createCommands
  } = require('/updater/docker.cjs');
  const {
    createEffects
  } = require('/updater/effects.cjs');
  const {
    createUpdater
  } = require('/updater/engine.cjs');
  const {
    createUpdateServer
  } = require('/updater/http.cjs');
  const store = createStore('/control');
  const token = fs.readFileSync('/run/secrets/update-token', 'utf8').trim();
  const run = async (args, timeout = 600000) => {
    const mapped = args.map(arg => mapImage(arg, c));
    fs.appendFileSync('/control/fixture-commands.jsonl', JSON.stringify({
      at: new Date().toISOString(),
      args: mapped
    }) + '\n');
    try {
      const result = await exec('/usr/local/bin/docker', mapped, {
        shell: false,
        timeout,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
        env: {
          PATH: '/usr/local/bin:/usr/bin:/bin',
          HOME: '/tmp',
          DOCKER_HOST: 'unix:///var/run/docker.sock',
          DOCKER_CONFIG: '/run/registry',
          COMPOSE_INTERACTIVE_NO_CLI: '1'
        }
      });
      return result.stdout;
    } catch {
      throw Error('Fixture Docker transport failed (raw output suppressed)');
    }
  };
  const commands = createCommands({
    directory: c.directory,
    project: c.project,
    imageRepository: 'ghcr.io/acceptance/local-fixture',
    writeImage: image => store.image(mapImage(image, c))
  }, run);
  const releases = {
    latest: async () => {
      const selected = JSON.parse(fs.readFileSync('/control/fixture-selection.json', 'utf8')).version;
      const release = c.releases.find(x => x.version === selected);
      if (!release) throw Error('Unknown fixture release');
      return {
        ...release,
        publishedAt: release.builtAt,
        notes: 'LOCAL ACCEPTANCE FIXTURE ONLY — not a published release',
        url: 'https://github.com/acceptance/local-fixture/releases/tag/v' + release.version
      };
    }
  };
  const updater = createUpdater({
    store,
    effects: createEffects({
      commands,
      releases,
      token,
      timeoutMs: 60000
    }),
    imageRepository: 'ghcr.io/acceptance/local-fixture'
  });
  createUpdateServer({
    token,
    updater
  }).listen(8090, '0.0.0.0', () => console.log('Isolated acceptance controller ready; external release transport replaced with local fixtures.'));
}
if (require.main === module) {
  try {
    main();
  } catch {
    console.error('Acceptance controller refused startup');
    process.exitCode = 1;
  }
}
module.exports = {
  validateFixture,
  mapImage
};
