'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const script = path.join(root, 'scripts/release/package-deploy.cjs');
const archiveName = 'ai-drawing-platform-deploy.tar.gz';
// Independent contract, not imported from the packager under test. New runtime
// files require an explicit review here as well as in the packaging allowlist.
const sourceFiles = [
  'deploy.sh',
  'deploy/commands/initialize.cjs',
  'deploy/commands/prepare.cjs',
  'deploy/compose.release.yaml',
  'deploy/setup.cjs',
  'deploy/updater/cli.cjs',
  'deploy/updater/contract.cjs',
  'deploy/updater/docker.cjs',
  'deploy/updater/effects.cjs',
  'deploy/updater/engine.cjs',
  'deploy/updater/http.cjs',
  'deploy/updater/main.cjs',
  'deploy/updater/releases.cjs',
  'deploy/updater/store.cjs',
];
const expectedFiles = [...sourceFiles, 'release-manifest.json'];
const excludedFiles = [
  '.git/config', '.env', '.env.production', 'backend/.env', 'backend/prisma/app.db',
  '.local/secrets.cjs', 'local/runtime.yaml', 'node_modules/extra.cjs',
  'deploy/.env', 'deploy/install.env', 'deploy/secrets/registry/config.json',
  'deploy/secrets/github-token', 'deploy/data/app.db', 'deploy/data/app.db-wal',
  'deploy/logs/output.log', 'deploy/local/extra.cjs', 'deploy/.local/extra.yaml',
  'deploy/node_modules/extra.cjs', 'deploy/updater/.env', 'deploy/updater/debug.log',
  'deploy/updater/local.cjs', 'deploy/updater/credentials.yaml',
  'deploy/commands/prepare.cjs.bak', 'deploy/unreviewed.cjs', 'deploy/extra.yaml',
  'deploy/updater/Dockerfile', 'compose.yaml', 'release-manifest.json',
];
const hash = value => createHash('sha256').update(value).digest('hex');
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
};
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-bundle-test-'));
  t.after(() => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('deploy-bundle-test-'));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const source = path.join(directory, 'source');
  for (const file of sourceFiles) {
    write(path.join(source, file), file === 'deploy.sh' ? '#!/usr/bin/env bash\nset -euo pipefail\n'
      : file.endsWith('.yaml') ? 'services: {}\n' : "'use strict';\nmodule.exports = {};\n");
  }
  const metadata = {
    version: '1.2.3', revision: 'a'.repeat(40), builtAt: '2026-09-01T12:00:00.000Z',
    schemaFingerprint: 'b'.repeat(64), dataEpoch: 1,
  };
  const repository = 'ghcr.io/example/ai-drawing-platform';
  const manifest = {
    format: 1, ...metadata, image: repository + '@sha256:' + 'c'.repeat(64),
    updaterImage: repository + '-updater@sha256:' + 'd'.repeat(64),
  };
  const options = {
    root: source, manifestPath: path.join(directory, 'input/release-manifest.json'),
    metadataPath: path.join(directory, 'input/build-info.json'),
    outputDir: path.join(directory, 'output'), repository, tag: 'v1.2.3',
  };
  write(options.manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  write(options.metadataPath, JSON.stringify(metadata) + '\n');
  return { directory, source, options, manifest, metadata };
}
const pack = options => require(script).packageDeploy(options);
function tarEntries(archive) {
  const tar = gunzipSync(fs.readFileSync(archive));
  const entries = [];
  let offset = 0;
  while (offset < tar.length && tar.subarray(offset, offset + 512).some(byte => byte !== 0)) {
    const header = tar.subarray(offset, offset + 512);
    assert.equal(header.length, 512);
    const text = (start, size) => header.toString('utf8', start, start + size).split('\0')[0];
    const octal = (start, size) => parseInt(text(start, size).trim(), 8);
    const checksum = header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0);
    assert.equal(octal(148, 8), checksum, 'valid tar header checksum');
    assert.equal(text(257, 6), 'ustar');
    assert.equal(text(345, 155), '', 'no hidden path prefix');
    const size = octal(124, 12);
    entries.push({ name: text(0, 100), mode: octal(100, 8), uid: octal(108, 8), gid: octal(116, 8),
      type: text(156, 1), link: text(157, 100), body: tar.subarray(offset + 512, offset + 512 + size) });
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  assert.ok(tar.length - offset >= 1024, 'two zero end-of-archive blocks');
  assert.ok(tar.subarray(offset).every(byte => byte === 0));
  return entries;
}
function assertNoArtifacts(options) {
  for (const file of [archiveName, 'SHA256SUMS']) assert.equal(fs.existsSync(path.join(options.outputDir, file)), false);
}

test('bundle contains only the reviewed runtime files and the exact validated manifest; checksums cover both release assets', t => {
  const { source, options } = fixture(t);
  for (const file of excludedFiles) write(path.join(source, file), 'EXCLUDED_SYNTHETIC_SECRET_SENTINEL');
  const result = pack(options);
  assert.equal(result.archivePath, path.join(options.outputDir, archiveName));
  assert.equal(result.manifestPath, path.join(options.outputDir, 'release-manifest.json'));
  assert.equal(result.checksumsPath, path.join(options.outputDir, 'SHA256SUMS'));
  const entries = tarEntries(result.archivePath);
  assert.deepEqual(entries.map(entry => entry.name), expectedFiles);
  for (const entry of entries) {
    assert.equal(entry.type, '0', entry.name);
    assert.equal(entry.link, '');
    assert.equal(entry.uid, 0);
    assert.equal(entry.gid, 0);
    assert.equal(entry.mode, entry.name === 'deploy.sh' ? 0o755 : 0o644);
    assert.equal(entry.body.includes('EXCLUDED_SYNTHETIC_SECRET_SENTINEL'), false);
    const original = entry.name === 'release-manifest.json' ? options.manifestPath : path.join(source, entry.name);
    assert.deepEqual(entry.body, fs.readFileSync(original));
  }
  assert.deepEqual(fs.readFileSync(result.manifestPath), fs.readFileSync(options.manifestPath));
  assert.equal(fs.readFileSync(result.checksumsPath, 'utf8'),
    `${hash(fs.readFileSync(result.archivePath))}  ${archiveName}\n${hash(fs.readFileSync(result.manifestPath))}  release-manifest.json\n`);
  const listing = spawnSync('tar', ['-tzf', result.archivePath], { encoding: 'utf8', timeout: 15000 });
  assert.equal(listing.status, 0, listing.stderr);
  assert.deepEqual(listing.stdout.trim().split(/\r?\n/), expectedFiles);
});

test('packaging is deterministic despite source timestamps/modes and unrelated local files', t => {
  const { source, options } = fixture(t);
  const first = fs.readFileSync(pack(options).archivePath);
  fs.utimesSync(path.join(source, 'deploy.sh'), new Date('2001-01-01'), new Date('2020-01-01'));
  fs.chmodSync(path.join(source, 'deploy.sh'), 0o600);
  write(path.join(source, '.local/ignored'), 'NOT_FOR_RELEASE');
  const second = pack({ ...options, outputDir: path.join(path.dirname(options.outputDir), 'second') });
  assert.deepEqual(fs.readFileSync(second.archivePath), first);
});

test('manifest may already occupy the workflow output directory without being rewritten', t => {
  const { options } = fixture(t);
  const before = fs.readFileSync(options.manifestPath);
  options.outputDir = path.dirname(options.manifestPath);
  pack(options);
  assert.deepEqual(fs.readFileSync(options.manifestPath), before);
});

test('every allowlisted runtime file is required; packaging never silently omits another worker output', async t => {
  for (const file of sourceFiles) await t.test(file, t => {
    const { source, options } = fixture(t);
    fs.unlinkSync(path.join(source, file));
    assert.throws(() => pack(options), /missing|required|ENOENT/i);
    assertNoArtifacts(options);
  });
});

test('only a stable manifest from the same repository and complete release build identity can be packaged', async t => {
  const changes = [
    ['wrong tag', (o) => { o.tag = 'v1.2.4'; }],
    ['prerelease', (o) => { o.tag = 'v1.2.3-rc.1'; }],
    ['missing tag', (o) => { delete o.tag; }],
    ['wrong repository', (o) => { o.repository = 'ghcr.io/another/app'; }],
    ['mutable image', (o, m) => { m.image = o.repository + ':v1.2.3'; }],
    ['mutable updater', (o, m) => { m.updaterImage = o.repository + '-updater:latest'; }],
    ['no updater', (o, m) => { delete m.updaterImage; }],
    ['extra secret field', (o, m) => { m.token = 'SYNTHETIC_ONLY'; }],
    ['revision', (o, m) => { m.revision = 'e'.repeat(40); }],
    ['builtAt', (o, m) => { m.builtAt = '2026-09-02T12:00:00.000Z'; }],
    ['schemaFingerprint', (o, m) => { m.schemaFingerprint = 'e'.repeat(64); }],
    ['dataEpoch', (o, m) => { m.dataEpoch = 2; }],
  ];
  for (const [name, mutate] of changes) await t.test(name, t => {
    const { options, manifest } = fixture(t);
    mutate(options, manifest);
    write(options.manifestPath, JSON.stringify(manifest));
    assert.throws(() => pack(options));
    assertNoArtifacts(options);
  });
});

test('unbounded or malformed manifests fail without echoing their contents or writing artifacts', async t => {
  for (const body of ['{"token":"SYNTHETIC_DO_NOT_ECHO"', ' '.repeat(262145)]) await t.test(String(body.length), t => {
    const { options } = fixture(t);
    write(options.manifestPath, body);
    assert.throws(() => pack(options), error => !error.message.includes('SYNTHETIC_DO_NOT_ECHO'));
    assertNoArtifacts(options);
  });
});

test('unsafe script bytes, non-regular files and oversized runtime inputs fail closed', async t => {
  for (const kind of ['CRLF', 'NUL', 'not bash', 'directory', 'oversized']) await t.test(kind, t => {
    const { source, options } = fixture(t);
    const file = path.join(source, 'deploy.sh');
    if (kind === 'directory') { fs.unlinkSync(file); fs.mkdirSync(file); }
    else write(file, { CRLF: '#!/usr/bin/env bash\r\necho no\r\n', NUL: '#!/usr/bin/env bash\n\0',
      'not bash': '#!/usr/bin/env python\n', oversized: '#!/usr/bin/env bash\n' + 'x'.repeat(1048576) }[kind]);
    assert.throws(() => pack(options));
    assertNoArtifacts(options);
  });
});

function symlinkOrSkip(t, target, link, type) {
  try { fs.symlinkSync(target, link, type); return true; }
  catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') { t.skip('Windows does not permit creating file symlinks'); return false; }
    throw error;
  }
}
test('required source and manifest symlinks are rejected, not dereferenced into a release', async t => {
  for (const name of ['deploy.sh', 'deploy/updater/contract.cjs', 'manifest', 'metadata']) await t.test(name, t => {
    const { directory, source, options } = fixture(t);
    const file = name === 'manifest' ? options.manifestPath : name === 'metadata' ? options.metadataPath : path.join(source, name);
    const target = path.join(directory, 'link-target');
    write(target, fs.readFileSync(file)); fs.unlinkSync(file);
    if (!symlinkOrSkip(t, target, file, 'file')) return;
    assert.throws(() => pack(options), /link/i);
    assertNoArtifacts(options);
  });
});

test('linked source directories (including junctions) and linked output paths are rejected', async t => {
  for (const name of ['root', 'deploy', 'output', 'output ancestor']) await t.test(name, t => {
    const { directory, source, options } = fixture(t);
    if (name === 'root') {
      options.root = path.join(directory, 'source-link');
      if (!symlinkOrSkip(t, source, options.root, 'junction')) return;
    } else if (name === 'deploy') {
      const original = path.join(source, 'deploy');
      const target = path.join(directory, 'external-deploy');
      fs.renameSync(original, target);
      if (!symlinkOrSkip(t, target, original, 'junction')) return;
    } else {
      const target = path.join(directory, 'external-output'); fs.mkdirSync(target);
      if (!symlinkOrSkip(t, target, options.outputDir, 'junction')) return;
      if (name === 'output ancestor') options.outputDir = path.join(options.outputDir, 'nested');
    }
    assert.throws(() => pack(options), /link/i);
    assertNoArtifacts(options);
  });
});

test('hardlinked input is rejected even though it looks like a regular allowlisted code file', t => {
  const { directory, source, options } = fixture(t);
  fs.linkSync(path.join(source, 'deploy.sh'), path.join(directory, 'hardlink'));
  assert.throws(() => pack(options), /link/i);
  assertNoArtifacts(options);
});

test('existing output artifacts and a conflicting output manifest are never overwritten', async t => {
  for (const name of [archiveName, 'SHA256SUMS', 'release-manifest.json']) await t.test(name, t => {
    const { options } = fixture(t);
    const file = path.join(options.outputDir, name);
    write(file, 'PRESERVE_EXISTING');
    assert.throws(() => pack(options), /exist|conflict/i);
    assert.equal(fs.readFileSync(file, 'utf8'), 'PRESERVE_EXISTING');
    for (const other of [archiveName, 'SHA256SUMS'].filter(value => value !== name)) {
      assert.equal(fs.existsSync(path.join(options.outputDir, other)), false);
    }
  });
});

test('CLI is offline, strict about required/unknown/repeated flags, and import has no side effects', t => {
  const { options } = fixture(t);
  const args = ['--root', options.root, '--manifest', options.manifestPath, '--metadata', options.metadataPath,
    '--repository', options.repository, '--tag', options.tag, '--output', options.outputDir];
  for (const invalid of [[], [...args, '--unknown', 'x'], [...args, '--tag', options.tag], args.slice(0, -1)]) {
    const run = spawnSync(process.execPath, [script, ...invalid], { encoding: 'utf8', timeout: 15000 });
    assert.notEqual(run.status, 0);
    assertNoArtifacts(options);
  }
  const imported = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(script)})`], {
    cwd: options.root, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, '');
  assert.equal(imported.stderr, '');
  assertNoArtifacts(options);
  const run = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 15000 });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(tarEntries(path.join(options.outputDir, archiveName)).map(entry => entry.name), expectedFiles);
});

test('release packaging and all three explicit attachments stay behind fail-closed same-source publication gates', () => {
  const workflow = JSON.parse(fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8'));
  const job = workflow.jobs.publish;
  const step = id => { const value = job.steps.find(item => item.id === id); assert.ok(value, `missing ${id}`); return value; };
  assert.deepEqual(workflow.on, { push: { tags: ['v*'] } });
  assert.deepEqual(job.needs, ['checks']);
  assert.equal(workflow.jobs.checks.uses, './.github/workflows/checks.yml');
  assert.equal(step('checkout').with.ref, '${{ github.sha }}');
  assert.equal(job.if, "${{ github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v') }}");
  assert.equal(job['continue-on-error'], undefined);
  const ids = ['metadata', 'verify-tag', 'login', 'app', 'updater', 'manifest', 'validate-manifest', 'package-deploy', 'github-release'];
  for (let index = 0; index < ids.length; index++) {
    const value = step(ids[index]);
    assert.equal(value.if, undefined);
    assert.equal(value['continue-on-error'], undefined);
    assert.doesNotMatch(value.run || '', /\|\|\s*(true|:)|set\s+\+e/);
    if (index) assert.ok(job.steps.indexOf(step(ids[index - 1])) < job.steps.indexOf(value));
  }
  const packaging = step('package-deploy');
  assert.equal(packaging.env.RELEASE_TAG, '${{ steps.metadata.outputs.tag }}');
  assert.equal(packaging.env.IMAGE_REPOSITORY, '${{ steps.metadata.outputs.repository }}');
  assert.equal(packaging.run,
    'node scripts/release/package-deploy.cjs --root . --manifest .local/release/release-manifest.json --metadata .local/release/build-info.json --repository "$IMAGE_REPOSITORY" --tag "$RELEASE_TAG" --output .local/release\n(cd .local/release && sha256sum --check SHA256SUMS)');
  const guard = 'node scripts/release/check-publication.cjs --repository "$GITHUB_REPOSITORY" --tag "$RELEASE_TAG" --revision "$SOURCE_REVISION"';
  assert.equal(step('verify-tag').run, guard);
  assert.equal(step('github-release').run, guard + '\n' +
    `gh release create "$RELEASE_TAG" .local/release/release-manifest.json .local/release/${archiveName} .local/release/SHA256SUMS --repo "$GITHUB_REPOSITORY" --verify-tag --title "$RELEASE_TAG" --generate-notes`);
});

test('README documents the verified first release and preserves private, scoped installation boundaries', () => {
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  const guide = fs.readFileSync(path.join(root, 'docs/release/command-deployment.md'), 'utf8');
  const lead = readme.slice(0, readme.indexOf('## 先读'));
  assert.match(lead, /git clone --branch v1\.0\.0/);
  assert.match(lead, /git clone[^\n]*https:\/\/github\.com\/lc020425-lang\/ai-drawing-platform\.git/);
  assert.match(lead, /v1\.0\.0 已正式发布/);
  for (const text of [lead, guide]) {
    assert.match(text, /releases\/tag\/v1\.0\.0/);
    assert.match(text, /发布不等于服务器安装成功/);
    assert.doesNotMatch(text, /尚无首个正式 Release|首次 Release 后才可使用|目前没有可用的首发资产下载地址/);
  }
  assert.match(lead, /以下安装命令仅在已校验并解包的部署包目录运行/);
  assert.match(lead, /源码 clone[\s\S]*同版[\s\S]*release-manifest\.json/);
  assert.match(lead, /bash deploy\.sh --help/);
  assert.match(lead, /tar -xzf ai-drawing-platform-deploy\.tar\.gz/);
  assert.match(lead, /sha256sum --check SHA256SUMS/);
  for (const text of [lead, guide]) assert.match(text, /sha256sum --check SHA256SUMS &&\n\s*tar -xzf/, 'checksum failure must prevent extraction when examples are pasted');
  assert.match(lead, /127\.0\.0\.1:3001/);
  assert.doesNotMatch(lead, /deploy\.sh status\|/, 'README must not present a shell-pipeline-like placeholder as a command');
  assert.match(guide, /docker --config "\$HOME\/\.config\/ai-drawing-platform\/registry" login ghcr\.io/);
  assert.match(guide, /--github-token-file/);
  assert.match(guide, /不[需要]*安装[^\n]*Node[^\n]*npm/);
  assert.match(guide, /不要[^\n]*聊天/);
  assert.match(guide, /docs\/release\/docker-updates\.md|\.\/docker-updates\.md/);
  for (const flag of ['--dir', '--port', '--url', '--repo', '--manifest', '--github-token-file', '--registry-config', '--yes']) {
    assert.ok(guide.includes('`' + flag), flag);
  }
  assert.doesNotMatch(lead + guide, /curl[^\n]*\|\s*(?:sudo\s+)?bash|ghcr\.io\/lc020425-lang\/ai-drawing-platform:(?:latest|v1\.)/);
});
