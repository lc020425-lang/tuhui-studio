'use strict';

// Docker build stages only. Never invoke npm lifecycle dispatch or a global CLI.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const scope = process.argv[2];
assert.ok(process.argv.length === 3 && ['frontend', 'backend'].includes(scope),
  'Usage: node build-dependency-policy.cjs <frontend|backend>');
assert.equal(process.platform, 'linux', 'This helper is for Linux Docker builds only');
assert.equal(process.versions.node.split('.')[0], '22', 'Docker build policy requires Node 22');

const reviewed = {
  frontend: {
    esbuild: { version: '0.25.12', hooks: { postinstall: 'node install.js' } },
  },
  backend: {
    '@prisma/client': { version: '5.22.0', hooks: { postinstall: 'node scripts/postinstall.js' } },
    '@prisma/engines': { version: '5.22.0', hooks: { postinstall: 'node scripts/postinstall.js' } },
    prisma: { version: '5.22.0', hooks: { preinstall: 'node scripts/preinstall-entry.js' } },
    sharp: { version: '0.35.3', hooks: {} },
  },
};
const lifecycle = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];
const cwd = process.cwd();
const readJSON = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const lock = readJSON(path.join(cwd, 'package-lock.json'));
assert.equal(lock.lockfileVersion, 3, 'Re-review unsupported lockfile version');
assert.ok(lock.packages, 'Missing lockfile packages');

// Include skipped hooks in the inventory: a new/nested hook needs a fresh review,
// not an npm setting that automatically grants it permission to run.
const expectedInstallers = Object.fromEntries(Object.entries(reviewed[scope])
  .filter(([, info]) => Object.keys(info.hooks).length)
  .map(([name, info]) => [`node_modules/${name}`, info.version]));
expectedInstallers['node_modules/fsevents'] = '2.3.3';
const actualInstallers = Object.fromEntries(Object.entries(lock.packages)
  .filter(([, info]) => info.hasInstallScript)
  .map(([name, info]) => [name, info.version]));
assert.deepEqual(actualInstallers, expectedInstallers, 'Install-hook inventory/version changed; re-review required');
const fsevents = lock.packages['node_modules/fsevents'];
assert.equal(fsevents.optional, true, 'Re-review fsevents optional status');
assert.deepEqual(fsevents.os, ['darwin'], 'Re-review fsevents: expected Darwin-only dependency');

function checkPackage(name, version, hooks = {}) {
  const locked = lock.packages[`node_modules/${name}`];
  assert.equal(locked?.version, version, `Re-review locked ${name} version; expected ${version}`);
  const directory = path.join(cwd, 'node_modules', name);
  const installed = readJSON(path.join(directory, 'package.json'));
  assert.equal(installed.name, name, `Unexpected installed package identity: ${name}`);
  assert.equal(installed.version, version, `Re-review installed ${name} version; expected ${version}`);
  const installedHooks = Object.fromEntries(Object.entries(installed.scripts || {})
    .filter(([event]) => lifecycle.includes(event)));
  assert.deepEqual(installedHooks, hooks, `Re-review ${name} lifecycle scripts`);
  return directory;
}

// Validate ALL reviewed packages before executing any package code.
const directories = Object.fromEntries(Object.entries(reviewed[scope])
  .map(([name, info]) => [name, checkPackage(name, info.version, info.hooks)]));
const env = {
  ...process.env,
  npm_config_ignore_scripts: 'true',
  PRISMA_GENERATE_SKIP_AUTOINSTALL: 'true',
  PRISMA_SKIP_POSTINSTALL_GENERATE: 'true',
};
const options = { cwd, env, shell: false, stdio: 'inherit' };

if (scope === 'frontend') {
  assert.ok(!process.env.ESBUILD_BINARY_PATH, 'Unreviewed ESBUILD_BINARY_PATH override');
  const native = checkPackage(`@esbuild/linux-${process.arch}`, '0.25.12');
  const binary = path.join(native, 'bin', 'esbuild');
  assert.ok(fs.existsSync(binary), 'Missing esbuild platform binary; no installer/download fallback is allowed');
  // npm's optional platform package is sufficient. Skip install.js, which can
  // invoke npm or download an unlocked fallback when a binary is missing.
  const version = execFileSync(binary, ['--version'], {
    ...options, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
  assert.equal(version, '0.25.12', 'Unexpected esbuild binary version');
} else {
  const engineHook = path.join(directories['@prisma/engines'], 'scripts', 'postinstall.js');
  const prismaCli = path.join(directories.prisma, 'build', 'index.js');
  assert.ok(fs.existsSync(engineHook), 'Missing reviewed Prisma engine preparation script');
  assert.ok(fs.existsSync(prismaCli), 'Missing local Prisma CLI; auto-install is disabled');
  execFileSync(process.execPath, [engineHook], { ...options, cwd: directories['@prisma/engines'] });
  // Do not run @prisma/client's postinstall wrapper (global-CLI fallback and
  // swallowed errors). Explicit generate must succeed before TypeScript builds.
  execFileSync(process.execPath, [prismaCli, 'generate', '--schema', 'prisma/schema.prisma'], options);
}
