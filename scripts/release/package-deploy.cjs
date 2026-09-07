'use strict';

// Release-time, dependency-free packaging only. Never run deployment commands,
// walk a working tree, or infer inputs from an extension/glob/gitignore rule.
const fs = require('node:fs');
const path = require('node:path');
const { isUtf8 } = require('node:buffer');
const { createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { validateBuildInfo, versionFromTag } = require('./build-metadata.cjs');
const { validateReleaseManifest } = require('./release-manifest.cjs');
const { parseArgs, main } = require('./cli.cjs');

const ARCHIVE_NAME = 'ai-drawing-platform-deploy.tar.gz';
const SOURCE_FILES = Object.freeze([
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
]);
const BUILD_FIELDS = ['version', 'revision', 'builtAt', 'schemaFingerprint', 'dataEpoch'];
const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_JSON_BYTES = 256 * 1024;

// Inspect every ancestor, not only the leaf: a linked deploy/ directory (or a
// Windows junction) must not redirect the explicit allowlist to private files.
function inspectPath(file, { allowMissing = false } = {}) {
  const absolute = path.resolve(file);
  const ancestors = [absolute];
  while (path.dirname(ancestors.at(-1)) !== ancestors.at(-1)) ancestors.push(path.dirname(ancestors.at(-1)));
  let result;
  for (const current of ancestors.reverse()) {
    let stat;
    try { stat = fs.lstatSync(current); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (!allowMissing) throw new Error('Missing required packaging input: ' + current);
      continue;
    }
    if (stat.isSymbolicLink()) throw new Error('Packaging paths must not contain links: ' + current);
    if (current !== absolute && !stat.isDirectory()) throw new Error('Packaging ancestor must be a directory: ' + current);
    if (current === absolute) result = stat;
  }
  return result;
}

function readRegular(file, limit) {
  const stat = inspectPath(file);
  if (!stat.isFile()) throw new Error('Packaging input must be a regular file: ' + file);
  if (stat.nlink !== 1) throw new Error('Packaging input must not be hardlinked: ' + file);
  if (stat.size > limit) throw new Error('Packaging input exceeds its size limit: ' + file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== stat.dev || opened.ino !== stat.ino
        || opened.size !== stat.size) throw new Error('Packaging input changed while opening: ' + file);
    // One extra byte detects growth without ever performing an unbounded read.
    const data = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < data.length) {
      const count = fs.readSync(fd, data, length, data.length - length, null);
      if (!count) break;
      length += count;
    }
    const after = fs.fstatSync(fd);
    if (length !== stat.size || after.size !== stat.size || after.mtimeMs !== opened.mtimeMs || after.nlink !== 1) {
      throw new Error('Packaging input changed while reading: ' + file);
    }
    return data.subarray(0, length);
  } finally { fs.closeSync(fd); }
}
function parseJSON(bytes, label) {
  // JSON.parse errors can quote the input. Do not reflect even malformed secret
  // files if an operator accidentally supplies one as a manifest/metadata file.
  try {
    if (!isUtf8(bytes)) throw new Error();
    return JSON.parse(bytes.toString('utf8'));
  } catch { throw new Error('Invalid ' + label + ' JSON'); }
}

function tarEntry(name, bytes) {
  // All names come from constants; plain ustar needs no directory, link, PAX,
  // long-name, absolute-path or traversal entries. Fixed metadata is reproducible.
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'ascii');
  const octal = (offset, length, value) => header.write(value.toString(8).padStart(length - 1, '0') + '\0', offset, length, 'ascii');
  octal(100, 8, name === 'deploy.sh' ? 0o755 : 0o644);
  octal(108, 8, 0);
  octal(116, 8, 0);
  octal(124, 12, bytes.length);
  octal(136, 12, 0);
  header.fill(32, 148, 156);
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return [header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)];
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function packageDeploy({ root = path.resolve(__dirname, '../..'), manifestPath, metadataPath, repository, tag, outputDir }) {
  // The manifest must match the entire same-release metadata, not merely a
  // syntactically valid digest or a version chosen from a different build.
  versionFromTag(tag);
  const manifestBytes = readRegular(manifestPath, MAX_JSON_BYTES);
  const manifest = validateReleaseManifest(parseJSON(manifestBytes, 'release manifest'), { repository, tag });
  const metadata = validateBuildInfo(parseJSON(readRegular(metadataPath, MAX_JSON_BYTES), 'build metadata'), { allowDevelopment: false });
  for (const field of BUILD_FIELDS) {
    if (manifest[field] !== metadata[field]) throw new Error('Manifest does not match release build metadata: ' + field);
  }
  const sourceRoot = path.resolve(root);
  if (!inspectPath(sourceRoot).isDirectory()) throw new Error('Packaging root must be a directory');
  const entries = SOURCE_FILES.map(name => {
    const bytes = readRegular(path.join(sourceRoot, name), MAX_SOURCE_BYTES);
    if (!isUtf8(bytes) || bytes.includes(0)) throw new Error('Packaging source must be plain UTF-8 text: ' + name);
    if (name === 'deploy.sh' && (bytes.includes(13) || !/^#!(?:\/usr\/bin\/env bash|\/bin\/bash)\n/.test(bytes.toString('utf8')))) {
      throw new Error('deploy.sh must have a Bash shebang and LF line endings');
    }
    return [name, bytes];
  });
  entries.push(['release-manifest.json', manifestBytes]);
  const archive = gzipSync(Buffer.concat([...entries.flatMap(([name, bytes]) => tarEntry(name, bytes)), Buffer.alloc(1024)]), { level: 9 });
  const output = path.resolve(outputDir);
  const archivePath = path.join(output, ARCHIVE_NAME);
  const checksumsPath = path.join(output, 'SHA256SUMS');
  const outputManifestPath = path.join(output, 'release-manifest.json');
  const reuseManifest = path.resolve(manifestPath) === outputManifestPath;
  const outputStat = inspectPath(output, { allowMissing: true });
  if (outputStat && !outputStat.isDirectory()) throw new Error('Packaging output must be a directory');
  for (const file of [archivePath, checksumsPath, ...(reuseManifest ? [] : [outputManifestPath])]) {
    if (inspectPath(file, { allowMissing: true })) throw new Error('Packaging output already exists; refusing to overwrite: ' + file);
  }
  // Validate everything before writes. Exclusive creation also rejects stale
  // files/links appearing after the checks. A failed CI step cannot publish.
  fs.mkdirSync(output, { recursive: true, mode: 0o755 });
  inspectPath(output);
  const put = (file, bytes) => fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o644 });
  if (!reuseManifest) put(outputManifestPath, manifestBytes);
  put(archivePath, archive);
  put(checksumsPath, `${sha256(archive)}  ${ARCHIVE_NAME}\n${sha256(manifestBytes)}  release-manifest.json\n`);
  return { archivePath, checksumsPath, manifestPath: outputManifestPath };
}

if (require.main === module) main(() => {
  const args = parseArgs(process.argv.slice(2),
    ['--root', '--manifest', '--metadata', '--repository', '--tag', '--output'],
    ['--manifest', '--metadata', '--repository', '--tag', '--output']);
  packageDeploy({ root: args['--root'], manifestPath: args['--manifest'], metadataPath: args['--metadata'],
    repository: args['--repository'], tag: args['--tag'], outputDir: args['--output'] });
  console.log('Validated deployment bundle and SHA256SUMS are ready.');
});

module.exports = { packageDeploy, SOURCE_FILES, ARCHIVE_NAME };
