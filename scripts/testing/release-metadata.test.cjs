'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const schema = () => require('../release/schema-fingerprint.cjs');
const metadata = () => require('../release/build-metadata.cjs');
const revision = '0123456789abcdef0123456789abcdef01234567';
const builtAt = '2026-09-07T08:09:10.123Z';
const emptyFingerprint = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';

// Small disposable fixtures are retained, just like the isolated tooling runner.
function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'release-metadata-'));
  const migrationsDir = path.join(directory, 'migrations');
  fs.mkdirSync(migrationsDir);
  const compatibilityFile = path.join(directory, 'compatibility.json');
  fs.writeFileSync(compatibilityFile, JSON.stringify({ dataEpoch: 1 }));
  return { directory, migrationsDir, compatibilityFile };
}
function migration(directory, name, bytes) {
  const folder = path.join(directory, name);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'migration.sql'), bytes);
}
function run(script, args) {
  return spawnSync(process.execPath, [path.join(root, 'scripts/release', script), ...args], {
    cwd: root, encoding: 'utf8', timeout: 15000,
  });
}

// Break caught: locale ordering, pretty JSON, or hashing decoded/normalized SQL
// would change this frozen vector (SHA256('abc'), SHA256(''), then compact JSON).
test('fingerprint hashes byte checksums in code-unit sorted compact {name,checksum} JSON', () => {
  const { migrationsDir } = fixture();
  migration(migrationsDir, 'a', '');
  migration(migrationsDir, 'B', Buffer.from([0x61, 0x62, 0x63]));
  fs.writeFileSync(path.join(migrationsDir, 'migration_lock.toml'), 'provider = "sqlite"');
  assert.deepEqual(schema().readMigrationInventory(migrationsDir), [
    { name: 'B', checksum: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
    { name: 'a', checksum: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
  ]);
  assert.equal(schema().schemaFingerprint(migrationsDir), 'e030ad6688bf2a7b0d1f4b7d07373675fb965879f852b0c246d3f17a9df1860f');
});
test('an empty migrations inventory has a real SHA256, not unknown', () => {
  assert.equal(schema().schemaFingerprint(fixture().migrationsDir), emptyFingerprint);
});
test('SQL byte changes and migration directory renames change the fingerprint', () => {
  const { migrationsDir } = fixture();
  migration(migrationsDir, '001', 'SELECT 1;\n');
  const initial = schema().schemaFingerprint(migrationsDir);
  fs.writeFileSync(path.join(migrationsDir, '001/migration.sql'), 'SELECT 1;\r\n');
  const crlf = schema().schemaFingerprint(migrationsDir);
  assert.notEqual(crlf, initial);
  fs.renameSync(path.join(migrationsDir, '001'), path.join(migrationsDir, '002'));
  assert.notEqual(schema().schemaFingerprint(migrationsDir), crlf);
});
test('missing migration SQL and missing migration root fail instead of silently omitting schema', () => {
  const { directory, migrationsDir, compatibilityFile } = fixture();
  fs.mkdirSync(path.join(migrationsDir, '001'));
  assert.throws(() => schema().schemaFingerprint(migrationsDir), /migration|ENOENT/i);
  assert.throws(() => schema().schemaFingerprint(path.join(directory, 'missing')), /migration|ENOENT/i);
});
test('linked migration directories are refused instead of hashing outside the inventory', () => {
  const { directory, migrationsDir, compatibilityFile } = fixture();
  const outside = path.join(directory, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'migration.sql'), 'SELECT 1;');
  fs.symlinkSync(outside, path.join(migrationsDir, '001'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => schema().schemaFingerprint(migrationsDir), /link|regular|directory/i);
});
test('schema fingerprint CLI prints only the fingerprint', () => {
  const result = run('schema-fingerprint.cjs', ['--migrations', fixture().migrationsDir]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), emptyFingerprint);
});

test('local build defaults never inherit the package 1.0.0 version and still fingerprint migrations', () => {
  assert.deepEqual(metadata().createBuildInfo({ ...fixture() }), {
    version: '0.0.0-dev', revision: 'unknown', builtAt: null, schemaFingerprint: emptyFingerprint, dataEpoch: 1,
  });
});
test('formal metadata removes only the v prefix and preserves the exact revision and timestamp', () => {
  assert.deepEqual(metadata().createBuildInfo({ tag: 'v1.2.3', revision, builtAt, ...fixture() }), {
    version: '1.2.3', revision, builtAt, schemaFingerprint: emptyFingerprint, dataEpoch: 1,
  });
});
for (const tag of ['1.2.3', 'v01.2.3', 'v1.02.3', 'v1.2.03', 'v1.2', 'v1.2.3-rc.1', 'v1.2.3+build', 'latest', 'v1.2.3\n']) {
  test(`stable tag parser rejects ${JSON.stringify(tag)}`, () => {
    assert.throws(() => metadata().versionFromTag(tag), /stable|tag/i);
  });
}
for (const overrides of [
  { revision: undefined }, { revision: 'unknown' }, { revision: 'A'.repeat(40) },
  { revision: revision + '\n' }, { builtAt: undefined }, { builtAt: null },
  { builtAt: '2026-09-07' }, { builtAt: 'not-a-date' },
  { builtAt: '2026-02-30T12:00:00Z' }, { builtAt: '2026-09-07T24:00:00Z' },
]) {
  test(`formal metadata fails closed for ${JSON.stringify(overrides)}`, () => {
    assert.throws(() => metadata().createBuildInfo({
      tag: 'v1.2.3', revision, builtAt, ...fixture(), ...overrides,
    }), /revision|timestamp|builtAt/i);
  });
}
test('metadata CLI creates development JSON in a nested output path', () => {
  const { directory, migrationsDir, compatibilityFile } = fixture();
  const output = path.join(directory, 'out/release.json');
  const result = run('build-metadata.cjs', ['--policy', compatibilityFile, '--migrations', migrationsDir, '--output', output]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), {
    version: '0.0.0-dev', revision: 'unknown', builtAt: null, schemaFingerprint: emptyFingerprint, dataEpoch: 1,
  });
});
test('Docker default empty build arguments still produce truthful development metadata', () => {
  const { directory, migrationsDir, compatibilityFile } = fixture();
  const output = path.join(directory, 'release.json');
  const result = run('build-metadata.cjs', [
    '--policy', compatibilityFile, '--migrations', migrationsDir, '--output', output, '--tag', '', '--revision', 'unknown', '--built-at', '',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(fs.readFileSync(output, 'utf8')).builtAt, null);
});
test('metadata CLI rejects bad or repeated arguments without writing an artifact', () => {
  const { directory, migrationsDir, compatibilityFile } = fixture();
  const output = path.join(directory, 'release.json');
  for (const extra of [['--typo', 'oops'], ['--tag'], ['--tag', 'v1.2.3-rc.1'], ['--output', output]]) {
    const result = run('build-metadata.cjs', ['--policy', compatibilityFile, '--migrations', migrationsDir, '--output', output, ...extra]);
    assert.notEqual(result.status, 0);
    assert.equal(fs.existsSync(output), false);
  }
});
test('CI preparation and image metadata CLI agree exactly for the same release inputs', () => {
  const { directory, migrationsDir, compatibilityFile } = fixture();
  migration(migrationsDir, '001', 'abc');
  const output = path.join(directory, 'ci.json');
  const githubOutput = path.join(directory, 'github-output');
  const common = ['--tag', 'v1.2.3', '--revision', revision, '--built-at', builtAt, '--policy', compatibilityFile, '--migrations', migrationsDir];
  const ci = run('prepare-release.cjs', [
    ...common, '--repository', 'Owner/App', '--output', output, '--github-output', githubOutput,
  ]);
  assert.equal(ci.status, 0, ci.stderr);
  const imageOutput = path.join(directory, 'image.json');
  const image = run('build-metadata.cjs', [...common, '--output', imageOutput]);
  assert.equal(image.status, 0, image.stderr);
  const info = JSON.parse(fs.readFileSync(output, 'utf8'));
  assert.deepEqual(info, JSON.parse(fs.readFileSync(imageOutput, 'utf8')));
  const outputs = Object.fromEntries(fs.readFileSync(githubOutput, 'utf8').trim().split('\n').map(line => line.split('=')));
  assert.deepEqual(outputs, {
    tag: 'v1.2.3', version: '1.2.3', revision, builtAt, schemaFingerprint: info.schemaFingerprint, dataEpoch: '1',
    repository: 'ghcr.io/owner/app', updaterRepository: 'ghcr.io/owner/app-updater',
  });
});
test('CI preparation refuses repository or tag output injection before creating files', () => {
  const { directory, migrationsDir, compatibilityFile } = fixture();
  const output = path.join(directory, 'ci.json');
  const githubOutput = path.join(directory, 'github-output');
  for (const [tag, repository] of [['v1.2.3', 'owner/app\nother=value'], ['v1.2.3-rc.1', 'owner/app']]) {
    const result = run('prepare-release.cjs', [
      '--tag', tag, '--revision', revision, '--repository', repository, '--built-at', builtAt,
      '--policy', compatibilityFile, '--migrations', migrationsDir, '--output', output, '--github-output', githubOutput,
    ]);
    assert.notEqual(result.status, 0);
    assert.equal(fs.existsSync(output), false);
    assert.equal(fs.existsSync(githubOutput), false);
  }
});
test('build metadata reads semantic dataEpoch from the tracked policy, not a caller override', () => {
  const inputs = fixture();
  fs.writeFileSync(inputs.compatibilityFile, JSON.stringify({ dataEpoch: 7 }));
  assert.equal(metadata().createBuildInfo({ ...inputs, tag: 'v1.2.3', revision, builtAt, dataEpoch: 999 }).dataEpoch, 7);
  assert.equal(metadata().createBuildInfo(inputs).dataEpoch, 7);
});
for (const policy of [{}, { dataEpoch: 0 }, { dataEpoch: -1 }, { dataEpoch: 1.5 }, { dataEpoch: '1' },
  { dataEpoch: null }, { dataEpoch: Number.MAX_SAFE_INTEGER + 1 }, { dataEpoch: 1, extra: true }]) {
  test(`metadata refuses an ambiguous compatibility policy: ${JSON.stringify(policy)}`, () => {
    const inputs = fixture();
    fs.writeFileSync(inputs.compatibilityFile, JSON.stringify(policy));
    assert.throws(() => metadata().createBuildInfo({ ...inputs, tag: 'v1.2.3', revision, builtAt }), /policy|dataEpoch/i);
  });
}
test('missing compatibility policy is a hard error, including in Docker development builds', () => {
  const inputs = fixture();
  assert.throws(() => metadata().createBuildInfo({ ...inputs, compatibilityFile: path.join(inputs.directory, 'missing.json') }), /policy|ENOENT/i);
});
test('formal metadata refuses CRLF SQL without rewriting historical migration bytes', () => {
  const inputs = fixture();
  migration(inputs.migrationsDir, '001', 'SELECT 1;\r\n');
  const sql = path.join(inputs.migrationsDir, '001/migration.sql');
  const bytes = fs.readFileSync(sql);
  const dev = metadata().createBuildInfo(inputs);
  assert.match(dev.schemaFingerprint, /^[a-f0-9]{64}$/);
  assert.throws(() => metadata().createBuildInfo({ ...inputs, tag: 'v1.2.3', revision, builtAt }), /LF|line ending/i);
  assert.deepEqual(fs.readFileSync(sql), bytes);
  assert.equal(metadata().createBuildInfo(inputs).schemaFingerprint, dev.schemaFingerprint);
});
test('CI LF-only fingerprint preflight fails on CRLF or bare CR but never normalizes files', () => {
  for (const sql of ['SELECT 1;\r\n', 'SELECT 1;\rSELECT 2;\n']) {
    const { migrationsDir } = fixture();
    migration(migrationsDir, '001', sql);
    const result = run('schema-fingerprint.cjs', ['--migrations', migrationsDir, '--line-endings', 'lf']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /LF|line ending/i);
    assert.equal(fs.readFileSync(path.join(migrationsDir, '001/migration.sql'), 'utf8'), sql);
  }
  const { migrationsDir } = fixture();
  migration(migrationsDir, '001', 'SELECT 1;\n');
  const result = run('schema-fingerprint.cjs', ['--migrations', migrationsDir, '--line-endings', 'lf']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), schema().schemaFingerprint(migrationsDir));
});
test('fingerprint CLI refuses unrecognized line-ending modes rather than silently weakening CI', () => {
  const result = run('schema-fingerprint.cjs', ['--migrations', fixture().migrationsDir, '--line-endings', 'automatic']);
  assert.notEqual(result.status, 0);
});

const legacyMigrationName = '20260822120000_remove_sales_analysis';
const legacyMigrationChecksum = '40658adf5bc1f0da5150b387349eb9cae3fb9e2078874ede7d8f41ccdc6c708f';
function legacyMigrationBytes() {
  // Read immutable source only. All mutations below happen in disposable fixtures.
  const bytes = fs.readFileSync(path.join(root, 'backend/prisma/migrations', legacyMigrationName, 'migration.sql'));
  assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'), legacyMigrationChecksum);
  assert.equal([...bytes].filter(byte => byte === 13).length, 8);
  return bytes;
}

test('strict LF policy preserves the exact approved legacy name and byte checksum in formal metadata', () => {
  const inputs = fixture();
  const legacy = legacyMigrationBytes();
  migration(inputs.migrationsDir, legacyMigrationName, legacy);
  migration(inputs.migrationsDir, '20990101000000_next', 'SELECT 1;\n');
  const inventory = schema().readMigrationInventory(inputs.migrationsDir, { requireLF: true });
  assert.deepEqual(inventory.find(entry => entry.name === legacyMigrationName), {
    name: legacyMigrationName, checksum: legacyMigrationChecksum,
  });
  const buildInfo = metadata().createBuildInfo({ ...inputs, tag: 'v1.2.3', revision, builtAt });
  assert.equal(buildInfo.schemaFingerprint, schema().schemaFingerprint(inputs.migrationsDir));
  const checked = run('schema-fingerprint.cjs', ['--migrations', inputs.migrationsDir, '--line-endings', 'lf']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.stdout.trim(), buildInfo.schemaFingerprint);
  assert.deepEqual(fs.readFileSync(path.join(inputs.migrationsDir, legacyMigrationName, 'migration.sql')), legacy);
});
for (const change of ['changed SQL', 'LF normalized']) {
  test(`strict LF policy refuses ${change} under the immutable legacy name`, () => {
    const inputs = fixture();
    const original = legacyMigrationBytes();
    const mutated = change === 'LF normalized'
      ? Buffer.from(original.toString('utf8').replace(/\r/g, ''))
      : Buffer.concat([original, Buffer.from('\n-- changed historical SQL\n')]);
    migration(inputs.migrationsDir, legacyMigrationName, mutated);
    assert.throws(() => schema().readMigrationInventory(inputs.migrationsDir, { requireLF: true }), /legacy|immutable|checksum/i);
    assert.throws(() => metadata().createBuildInfo({ ...inputs, tag: 'v1.2.3', revision, builtAt }), /legacy|immutable|checksum/i);
    const checked = run('schema-fingerprint.cjs', ['--migrations', inputs.migrationsDir, '--line-endings', 'lf']);
    assert.notEqual(checked.status, 0);
    assert.deepEqual(fs.readFileSync(path.join(inputs.migrationsDir, legacyMigrationName, 'migration.sql')), mutated);
    // Development inventories still hash actual bytes; they never normalize SQL.
    assert.notEqual(schema().readMigrationInventory(inputs.migrationsDir)[0].checksum, legacyMigrationChecksum);
  });
}
test('the approved legacy checksum is not transferable to a different migration name', () => {
  const { migrationsDir } = fixture();
  migration(migrationsDir, '20990101000000_copied_legacy', legacyMigrationBytes());
  assert.throws(() => schema().schemaFingerprint(migrationsDir, { requireLF: true }), /LF|line ending/i);
});
test('the valid legacy exception never disables CR checks for any other migration', () => {
  const { migrationsDir } = fixture();
  migration(migrationsDir, legacyMigrationName, legacyMigrationBytes());
  migration(migrationsDir, '20990101000000_unapproved', 'SELECT 1;\r\n');
  assert.throws(() => schema().schemaFingerprint(migrationsDir, { requireLF: true }), /LF|line ending/i);
});
