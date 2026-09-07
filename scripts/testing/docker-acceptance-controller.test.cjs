'use strict';

const {
  test
} = require('node:test');
const assert = require('node:assert/strict');
const {
  mapImage,
  validateFixture
} = require('../docker-acceptance/controller.cjs');
const id = 'aip-accept-20260907-abcdef123456',
  repo = 'ghcr.io/acceptance/local-fixture',
  ref = repo + '@sha256:' + 'a'.repeat(64),
  local = '127.0.0.1:54321/app@sha256:' + 'a'.repeat(64);
const config = {
  runId: id,
  project: id,
  directory: '/var/lib/docker/volumes/' + id + '-data/_data/install',
  registry: '127.0.0.1:54321',
  images: {
    [ref]: local
  },
  releases: []
};
test('local-only transport mapping is explicit and cannot become a remote registry push/pull', () => {
  assert.doesNotThrow(() => validateFixture(config, id));
  assert.equal(mapImage(ref, config), local);
  assert.equal(mapImage('ps', config), 'ps');
  assert.throws(() => mapImage(repo + '@sha256:' + 'b'.repeat(64), config));
  assert.throws(() => validateFixture({
    ...config,
    registry: 'ghcr.io'
  }, id));
  assert.throws(() => validateFixture({
    ...config,
    images: {
      [ref]: 'ghcr.io/evil/app@sha256:' + 'a'.repeat(64)
    }
  }, id));
  assert.throws(() => validateFixture(config, 'another-run'));
});
test('controller cannot name another Compose project or a neighboring installation', () => {
  assert.throws(() => validateFixture({
    ...config,
    project: 'aip-other-project'
  }, id));
  assert.throws(() => validateFixture({
    ...config,
    directory: config.directory + '-other'
  }, id));
  assert.throws(() => validateFixture({
    ...config,
    directory: '/elsewhere' + config.directory
  }, id));
});
