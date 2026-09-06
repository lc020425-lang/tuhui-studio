'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const env = {};
for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[key]) env[key] = process.env[key];
Object.assign(env, { NODE_ENV: 'production', CHECKPOINT_DISABLE: '1', PRISMA_GENERATE_SKIP_AUTOINSTALL: 'true' });
const steps = [
  ['backend', ['node_modules/typescript/bin/tsc']],
  ['frontend', ['node_modules/typescript/bin/tsc', '--noEmit']],
  ['frontend', ['node_modules/typescript/bin/tsc', '--project', 'tsconfig.node.json', '--noEmit']],
  ['frontend', ['node_modules/vite/bin/vite.js', 'build']],
];
for (const [directory, args] of steps) {
  console.log(`Building ${directory}: ${path.basename(args[0])}`);
  const result = spawnSync(process.execPath, args, { cwd: path.join(root, directory), env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) { process.exitCode = result.status || 1; break; }
}
