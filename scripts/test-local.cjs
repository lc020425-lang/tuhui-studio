'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createTestContext } = require('./testing/process-environment.cjs');
const root = path.resolve(__dirname, '..');
const selection = process.argv[2] || 'all';
if (!['all', 'tooling', 'backend', 'frontend', 'foundation'].includes(selection)) throw new Error('Use all, tooling, backend, frontend or foundation');
const files = process.argv.slice(3);
if (files.length && (!['backend', 'frontend'].includes(selection) || files.some(file => !/^tests\/[^:]*\.test\.tsx?$/.test(file) || file.split('/').includes('..')))) throw new Error('Optional filters must be local tests/*.test.ts(x) paths');
for (const file of files) {
  const target = path.resolve(root, selection, file);
  if (!fs.existsSync(target) || !fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink()
      || (process.platform === 'win32' ? fs.realpathSync(target).toLowerCase() !== target.toLowerCase() : fs.realpathSync(target) !== target)) throw new Error('Requested test file is missing or unsafe: ' + file);
}
const context = createTestContext(root);
const directory = path.join(root, '.local/test-runs', new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid);
fs.mkdirSync(directory, { recursive: true });
const tooling = fs.readdirSync(path.join(root, 'scripts/testing')).filter(name => name.endsWith('.test.cjs')).map(name => path.join(root, 'scripts/testing', name));
const suites = [
  { name: 'tooling', cwd: root, args: ['--test', ...tooling] },
  { name: 'backend', cwd: path.join(root, 'backend'), args: ['node_modules/vitest/vitest.mjs', 'run', ...files] },
  { name: 'frontend', cwd: path.join(root, 'frontend'), args: ['node_modules/vitest/vitest.mjs', 'run', ...files] },
  { name: 'foundation', cwd: path.join(root, 'backend'), args: ['tests/run-foundation.cjs'] },
].filter(suite => selection === 'all' || suite.name === selection);
const report = { startedAt: new Date().toISOString(), node: process.version, fixture: context.fixture, suites: [] };
for (const suite of suites) {
  console.log(`Running isolated ${suite.name} tests...`);
  const result = spawnSync(process.execPath, suite.args, { cwd: suite.cwd, env: context.env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 300000 });
  let output = (result.stdout || '') + (result.stderr || '') + (result.error ? '\n' + result.error.message : '');
  for (const key of ['JWT_SECRET', 'API_CONFIG_ENCRYPTION_KEY', 'ADMIN_PASSWORD']) output = output.split(context.env[key]).join('[REDACTED]');
  fs.writeFileSync(path.join(directory, suite.name + '.log'), output);
  const passed = result.status === 0 && !result.error;
  report.suites.push({ name: suite.name, passed, exitCode: result.status, filters: files, log: path.relative(root, path.join(directory, suite.name + '.log')) });
  // Keep the error header as well as the stack trace on CI; output is already redacted.
  console.log(output.split(/\r?\n/).slice(passed ? -14 : -200).join('\n'));
  if (!passed) process.exitCode = 1;
}
report.finishedAt = new Date().toISOString();
fs.writeFileSync(path.join(directory, 'summary.json'), JSON.stringify(report, null, 2));
console.log('Test evidence:', path.relative(root, directory));
console.log('Disposable fixtures retained; no application database was reset or reused.');
