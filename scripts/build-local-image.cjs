'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const buildPaths = ['VERSION', 'Dockerfile', '.dockerignore', 'backend/package.json', 'backend/package-lock.json',
  'backend/tsconfig.json', 'backend/src', 'backend/prisma', 'backend/python', 'frontend/package.json',
  'frontend/package-lock.json', 'frontend/tsconfig.json', 'frontend/tsconfig.node.json', 'frontend/vite.config.ts',
  'frontend/tailwind.config.js', 'frontend/postcss.config.js', 'frontend/index.html', 'frontend/theme-bootstrap.ts',
  'frontend/src', 'frontend/public', 'docker', 'scripts/release-metadata.cjs'];
function sourceIdentity(root) {
  const git = args => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true });
  const head = git(['rev-parse', 'HEAD']).trim();
  if (!/^[a-f0-9]{40}$/.test(head)) throw new Error('A full Git commit is required');
  const files = [...new Set(git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...buildPaths]).split('\0').filter(Boolean))].sort();
  const hash = createHash('sha256');
  for (const file of files) {
    const absolute = path.resolve(root, file);
    if (!absolute.startsWith(path.resolve(root) + path.sep)) throw new Error('Build path escaped repository');
    hash.update(file + '\0');
    if (!fs.existsSync(absolute)) { hash.update('deleted\0'); continue; }
    if (!fs.lstatSync(absolute).isFile()) throw new Error('Build inputs must be regular files: ' + file);
    hash.update(fs.readFileSync(absolute)); hash.update('\0');
  }
  const fingerprint = hash.digest('hex');
  const dirty = Boolean(git(['status', '--porcelain', '--untracked-files=all', '--', ...buildPaths]).trim());
  return { head, fingerprint, dirty, revision: dirty ? head + '-dirty.' + fingerprint.slice(0, 12) : head };
}
function main(args = process.argv.slice(2)) {
  if (args.some(arg => arg !== '--deploy') || args.length > 1) throw new Error('Usage: node scripts/build-local-image.cjs [--deploy]');
  const root = path.resolve(__dirname, '..');
  const identity = sourceIdentity(root);
  const builtAt = new Date().toISOString();
  const version = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
  const env = { ...process.env, APP_REVISION: identity.revision, APP_VERSION: version, APP_BUILD_TIME: builtAt, APP_BUILD_TYPE: 'source' };
  function docker(command) {
    const result = spawnSync('docker', ['compose', ...command], { cwd: root, env, stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Docker Compose failed: ' + result.status);
  }
  console.log(JSON.stringify({ version, builtAt, ...identity }));
  // All three services share one image tag; build it once to avoid concurrent tag writes.
  docker(['build', 'app']);
  if (sourceIdentity(root).fingerprint !== identity.fingerprint) throw new Error('Build inputs changed during build; refusing deployment');
  const output = path.join(root, '.aiproject', 'build');
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'source.json'), JSON.stringify({ version, builtAt, ...identity }, null, 2) + '\n');
  if (args.includes('--deploy')) docker(['up', '-d', '--no-build', '--wait', '--wait-timeout', '120', 'migrate', 'app', 'worker']);
}
module.exports = { sourceIdentity, main };
if (require.main === module) { try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; } }
