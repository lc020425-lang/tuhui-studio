'use strict';
// Use the established offline fixture environment, but keep evidence in a NEW OS
// temporary directory too: this runner never reads or writes the app's .local tree.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createTestContext } = require('../../scripts/testing/process-environment.cjs');
const backend = path.resolve(__dirname, '..');
const defaults = [
  'tests/assetsStorageConfig.test.ts', 'tests/assetsStorageCoordination.test.ts',
  'tests/assets.test.ts', 'tests/assetsAppAcceptance.test.ts', 'tests/assetsConcurrency.test.ts',
  'tests/assetsStorage.test.ts', 'tests/assetsMultipart.test.ts', 'tests/assetsMigration.test.ts', 'tests/assetsFixtureSafety.test.ts',
  'tests/accountRetention.test.ts', 'tests/maintenance.test.ts', 'tests/runtimeStatusPrivacy.test.ts',
  'tests/galleryPrivacy.test.ts', 'tests/generationStatusLifecycle.test.ts', 'tests/imageLifecycle.integration.test.ts',
];
const tests = process.argv.length > 2 ? process.argv.slice(2) : defaults;
if (tests.some(file => !/^tests\/[A-Za-z0-9_.-]+\.test\.ts$/.test(file))) throw new Error('Expected backend tests/*.test.ts paths');
for (const file of tests) {
  const target = path.resolve(backend, file);
  const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
  if (!fs.existsSync(target) || !fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink()
      || normalize(fs.realpathSync(target)) !== normalize(target)) throw new Error('Missing or unsafe test path: ' + file);
}
const context = createTestContext(path.resolve(backend, '..'));
const result = spawnSync(process.execPath, [path.join(backend, 'node_modules/vitest/vitest.mjs'), 'run', '--root', backend,
  '--config', path.join(backend, 'vitest.config.ts'), ...tests],
{ cwd: context.fixture, env: context.env, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 300000 });
let output = (result.stdout || '') + (result.stderr || '') + (result.error ? '\n' + result.error.message : '');
for (const key of ['JWT_SECRET', 'API_CONFIG_ENCRYPTION_KEY', 'ADMIN_PASSWORD']) output = output.split(context.env[key]).join('[REDACTED]');
fs.writeFileSync(path.join(context.fixture, 'asset-storage-tests.log'), output, { flag: 'wx' });
console.log(output.split(/\r?\n/).slice(-55).join('\n'));
console.log('Fresh offline test evidence:', path.join(context.fixture, 'asset-storage-tests.log'));
process.exitCode = result.status === 0 && !result.error ? 0 : 1;
