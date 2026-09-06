'use strict';
// Self-contained integration runner. Never loads .env or the production client.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const backend = path.resolve(__dirname, '..');
const temporary = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(temporary, 'drawing-schema-check-'));
const env = {
  PATH: process.env.PATH, HOME: root, USERPROFILE: root,
  SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
  TEMP: temporary, TMP: temporary, TMPDIR: temporary,
  PRISMA_GENERATE_SKIP_AUTOINSTALL: 'true', CHECKPOINT_DISABLE: '1',
  LOG_TO_FILES: 'false', NODE_ENV: 'test', PROJECT_INTEGRATION_DIR: root,
  DOTENV_CONFIG_PATH: path.join(root, '.env'),
  NODE_OPTIONS: '--require=' + JSON.stringify(path.join(backend, '../scripts/testing/offline-network.cjs')),
};
function run(file, args) {
  const result = spawnSync(process.execPath, [file, ...args], { cwd: root, env, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`Test command failed (${result.status}): ${path.basename(file)}`);
}
try {
  const source = fs.readFileSync(path.join(backend, 'prisma/schema.prisma'), 'utf8');
  const start = source.search(/^model\s+/m);
  if (start < 0) throw new Error('No model definitions');
  const schema = `generator client {\n provider = "prisma-client-js"\n output = "${root.replace(/\\/g, '/')}/client"\n}\ndatasource db {\n provider = "sqlite"\n url = "file:./platform-integration.db"\n}\n` + source.slice(start);
  fs.writeFileSync(path.join(root, 'after.prisma'), schema);
  fs.symlinkSync(path.join(backend, 'node_modules'), path.join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const prisma = path.join(backend, 'node_modules/prisma/build/index.js');
  run(prisma, ['generate', '--schema', path.join(root, 'after.prisma')]);
  run(prisma, ['db', 'push', '--schema', path.join(root, 'after.prisma'), '--skip-generate']);
  run(path.join(backend, 'node_modules/vitest/vitest.mjs'), ['run', '--root', backend, '--config', path.join(backend, 'vitest.config.ts'),
    'tests/platformIntegration.test.ts', 'tests/projectHttpIntegration.test.ts', 'tests/productProjects.test.ts', 'tests/platformRepository.test.ts', 'tests/commercePlatforms.test.ts', 'tests/projectAccess.test.ts', 'tests/creationWorkflow.test.ts']);
  console.log('PASS: isolated foundation suite. Temporary fixture retained at:', root);
} catch (error) {
  console.error(error.message);
  console.error('Temporary fixture retained for diagnosis:', root);
  process.exitCode = 1;
}
