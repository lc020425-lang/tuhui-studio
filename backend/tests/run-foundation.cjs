'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { isolatedEnvironment, runTests, isFailure } = require('./run-safe-tests.cjs');
const { prefix, fixtureDirectory } = require('./fixture-path.cjs');
const backend = path.resolve(__dirname, '..');

function sqliteSchema(source) {
  const start = source.search(/^model\s+/m);
  if (start < 0) throw new Error('未发现模型定义');
  const models = source.slice(start).replace(/\s+@db\.[A-Za-z]+(?:\([^\n)]*\))?/g, '');
  return 'generator client {\n provider = "prisma-client-js"\n output = "./client"\n}\ndatasource db {\n provider = "sqlite"\n url = "file:./platform-integration.db"\n}\n' + models;
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const env = isolatedEnvironment();
  env.PROJECT_INTEGRATION_DIR = root;
  const run = (file, args) => {
    const result = spawnSync(process.execPath, [file, ...args], { cwd: root, env, stdio: 'inherit' });
    if (result.error || result.status !== 0) throw new Error(`测试命令失败 (${result.status}): ${path.basename(file)}`);
  };
  let passed = false;
  try {
    const schema = sqliteSchema(fs.readFileSync(path.join(backend, 'prisma/schema.prisma'), 'utf8'));
    fs.writeFileSync(path.join(root, 'after.prisma'), schema);
    fs.symlinkSync(path.join(backend, 'node_modules'), path.join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    const prisma = path.join(backend, 'node_modules/prisma/build/index.js');
    run(prisma, ['generate', '--schema', path.join(root, 'after.prisma')]);
    run(prisma, ['db', 'push', '--schema', path.join(root, 'after.prisma'), '--skip-generate']);
    const result = await runTests('backend', [
      'tests/platformIntegration.test.ts', 'tests/platformRepository.test.ts',
      'tests/commercePlatforms.test.ts', 'tests/projectAccess.test.ts',
      'tests/creationWorkflow.test.ts', 'tests/accountDeletionIntegration.test.ts',
    ], { foundationDirectory: root, requireNoSkipped: true });
    passed = !isFailure(result, true) && !process.exitCode;
    if (!passed) throw new Error('隔离 SQLite foundation 未通过');
    console.log('隔离 SQLite foundation 通过；不代表 PostgreSQL 迁移或并发通过');
  } catch (error) {
    console.error(error.message);
    console.error('仅保留本次测试临时目录供诊断:', root);
    process.exitCode = 1;
  } finally {
    if (passed) {
      fixtureDirectory(root);
      fs.rmSync(path.join(root, 'node_modules'), { recursive: true, force: true });
      fs.rmSync(root, { recursive: true });
    }
  }
}
module.exports = { sqliteSchema };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
