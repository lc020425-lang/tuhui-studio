'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const manifest = () => require('../release/release-manifest.cjs');
const repository = 'ghcr.io/owner/app';
const tag = 'v1.2.3';
const info = {
  version: '1.2.3', revision: '0123456789abcdef0123456789abcdef01234567',
  builtAt: '2026-09-07T08:09:10.123Z', schemaFingerprint: 'c'.repeat(64), dataEpoch: 1,
};
const digest = 'sha256:' + 'a'.repeat(64);
const updaterDigest = 'sha256:' + 'b'.repeat(64);
const valid = () => ({ format: 1, ...info, image: repository + '@' + digest, updaterImage: repository + '-updater@' + updaterDigest });

// Break caught: using a mutable tag or forgetting the independent updater image
// must fail this boundary before either installer/updater can use the manifest.
test('release manifest creation emits exactly the contract, including both immutable digests', () => {
  assert.deepEqual(manifest().createReleaseManifest({ buildInfo: info, tag, repository, digest, updaterDigest }), valid());
});
test('manifest validator accepts only its configured repository and stable release tag', () => {
  assert.deepEqual(manifest().validateReleaseManifest(valid(), { repository, tag }), valid());
  assert.deepEqual(manifest().validateReleaseManifest(valid(), { repository }), valid());
  assert.throws(() => manifest().validateReleaseManifest(valid(), { repository: 'ghcr.io/someone/else', tag }), /repository|image/i);
  assert.throws(() => manifest().validateReleaseManifest(valid(), { repository, tag: 'v1.2.4' }), /tag|version/i);
  assert.throws(() => manifest().validateReleaseManifest(valid(), {}), /repository/i);
});
for (const field of Object.keys(valid())) {
  test(`manifest rejects missing required ${field}`, () => {
    const input = valid();
    delete input[field];
    assert.throws(() => manifest().validateReleaseManifest(input, { repository, tag }));
  });
}
for (const [name, overrides] of [
  ['string format', { format: '1' }], ['future format', { format: 2 }],
  ['prerelease', { version: '1.2.3-rc.1' }], ['version prefixed by v', { version: tag }],
  ['development version', { version: '0.0.0-dev' }], ['leading zero', { version: '01.2.3' }],
  ['unknown revision', { revision: 'unknown' }], ['uppercase revision', { revision: 'D'.repeat(40) }],
  ['revision newline', { revision: info.revision + '\n' }], ['null timestamp', { builtAt: null }],
  ['invalid calendar date', { builtAt: '2026-02-30T00:00:00Z' }],
  ['unknown schema', { schemaFingerprint: 'unknown' }], ['uppercase schema', { schemaFingerprint: 'F'.repeat(64) }],
  ['short schema', { schemaFingerprint: 'c'.repeat(63) }],
  ['null dataEpoch', { dataEpoch: null }], ['zero dataEpoch', { dataEpoch: 0 }],
  ['negative dataEpoch', { dataEpoch: -1 }], ['string dataEpoch', { dataEpoch: '1' }],
  ['fractional dataEpoch', { dataEpoch: 1.5 }], ['unsafe dataEpoch', { dataEpoch: Number.MAX_SAFE_INTEGER + 1 }],
  ['mutable latest', { image: repository + ':latest' }], ['mutable stable tag', { image: repository + ':' + tag }],
  ['tag plus digest', { image: repository + ':' + tag + '@' + digest }],
  ['wrong registry', { image: 'docker.io/owner/app@' + digest }],
  ['wrong app', { image: 'ghcr.io/owner/other@' + digest }],
  ['URL instead of image', { image: 'https://' + repository + '@' + digest }],
  ['uppercase digest', { image: repository + '@sha256:' + 'A'.repeat(64) }],
  ['image newline', { image: repository + '@' + digest + '\n' }],
  ['mutable updater', { updaterImage: repository + '-updater:latest' }],
  ['same app instead of updater', { updaterImage: repository + '@' + updaterDigest }],
  ['wrong updater suffix', { updaterImage: repository + '/updater@' + updaterDigest }],
  ['wrong updater owner', { updaterImage: 'ghcr.io/other/app-updater@' + updaterDigest }],
  ['short updater digest', { updaterImage: repository + '-updater@sha256:abc' }],
  ['notes outside contract', { notes: '<script>not part of the manifest</script>' }],
  ['download URL outside contract', { url: 'https://example.invalid' }],
]) {
  test(`manifest rejects ${name}`, () => {
    assert.throws(() => manifest().validateReleaseManifest({ ...valid(), ...overrides }, { repository, tag }));
  });
}
test('manifest rejects arrays, null, and development metadata at the creation boundary', () => {
  for (const input of [null, [], 'not an object']) assert.throws(() => manifest().validateReleaseManifest(input, { repository, tag }));
  assert.throws(() => manifest().createReleaseManifest({
    buildInfo: { ...info, version: '0.0.0-dev' }, tag, repository, digest, updaterDigest,
  }));
  assert.throws(() => manifest().createReleaseManifest({ buildInfo: { ...info, extra: true }, tag, repository, digest, updaterDigest }));
});
test('configured repository itself must be an untagged lowercase GHCR app repository', () => {
  for (const input of [undefined, '', 'owner/app', 'docker.io/owner/app', 'ghcr.io/Owner/app', repository + ':tag', repository + '@' + digest, repository + '\n']) {
    assert.throws(() => manifest().validateRepository(input), /repository/i);
  }
  assert.equal(manifest().validateRepository(repository), repository);
});
test('manifest CLI creates then independently validates a real local asset without remote effects', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'release-manifest-'));
  const metadataFile = path.join(directory, 'release.json');
  const output = path.join(directory, 'release-manifest.json');
  fs.writeFileSync(metadataFile, JSON.stringify(info));
  const script = path.resolve(__dirname, '../release/release-manifest.cjs');
  const run = args => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 15000 });
  const created = run(['create', '--metadata', metadataFile, '--repository', repository, '--tag', tag,
    '--digest', digest, '--updater-digest', updaterDigest, '--output', output]);
  assert.equal(created.status, 0, created.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), valid());
  const checked = run(['validate', '--manifest', output, '--repository', repository, '--tag', tag]);
  assert.equal(checked.status, 0, checked.stderr);
  const tampered = valid();
  delete tampered.updaterImage;
  fs.writeFileSync(output, JSON.stringify(tampered));
  assert.notEqual(run(['validate', '--manifest', output, '--repository', repository, '--tag', tag]).status, 0);
});