'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { verificationEnvironment, verifyDatabase } = require('./verification-environment.cjs');

const backend = path.resolve(__dirname, '../..');
const expansion = '20261029_full_optimization_expand';
function stagePrisma(destination, includeExpansion) {
  fs.mkdirSync(destination);
  fs.copyFileSync(path.join(backend, 'prisma/schema.prisma'), path.join(destination, 'schema.prisma'));
  const migrations = path.join(destination, 'migrations');
  fs.mkdirSync(migrations);
  const source = path.join(backend, 'prisma/migrations');
  fs.copyFileSync(path.join(source, 'migration_lock.toml'), path.join(migrations, 'migration_lock.toml'));
  const names = fs.readdirSync(source, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .map(entry => entry.name).sort();
  if (!names.includes(expansion)) throw new Error('缺少指定扩展迁移');
  for (const name of names) {
    if (!includeExpansion && name >= expansion) continue;
    const target = path.join(migrations, name);
    fs.mkdirSync(target);
    fs.copyFileSync(path.join(source, name, 'migration.sql'), path.join(target, 'migration.sql'));
  }
  return path.join(destination, 'schema.prisma');
}
function runPrisma(args, environment, cwd) {
  const result = spawnSync(process.execPath, [path.join(backend, 'node_modules/prisma/build/index.js'), ...args], {
    cwd, env: environment, encoding: 'utf8',
  });
  if (/Environment variables loaded from/i.test(result.stdout || '')) throw new Error('Prisma 读取了环境文件，拒绝验收');
  if (result.error || result.status !== 0) {
    throw new Error(`隔离 Prisma ${args.slice(0, 2).join(' ')} 失败，退出码 ${result.status}`);
  }
  console.log(`隔离 Prisma ${args.slice(0, 2).join(' ')}: exit0`);
}
async function main() {
  const mode = process.argv[2];
  if (!['fresh', 'upgrade'].includes(mode)) throw new Error('参数必须是 fresh 或 upgrade');
  const environment = verificationEnvironment(process.env, { redis: false });
  const database = verifyDatabase(environment.DATABASE_URL);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tuhui-agent-migrations-'));
  const { PrismaClient } = require('@prisma/client');
  const db = new PrismaClient({ datasources: { db: { url: database.href } } });
  const assert = require('node:assert/strict');
  const columns = () => db.$queryRawUnsafe('SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = \'public\' ORDER BY table_name, ordinal_position');
  try {
    const initialColumns = await columns();
    const stage = path.join(root, 'full');
    const schema = stagePrisma(stage, true);
    runPrisma(['validate', '--schema', schema], environment, root);
    if (mode === 'fresh') {
      assert.equal(initialColumns.length, 0, 'fresh 只允许空测试 schema');
      runPrisma(['migrate', 'deploy', '--schema', schema], environment, root);
    } else {
      if (!initialColumns.length) {
        const oldSchema = stagePrisma(path.join(root, 'old'), false);
        runPrisma(['migrate', 'deploy', '--schema', oldSchema], environment, root);
      }
      const previous = await columns();
      assert.equal(previous.some(row => row.table_name === 'GeneratedVideo' && row.column_name === 'pollEpoch'), false, 'upgrade 必须从旧 schema 开始');
      const key = 'isolated-upgrade-' + randomUUID();
      const marker = 'fixture-' + randomUUID();
      await db.$executeRawUnsafe('INSERT INTO "SiteConfig" (id, key, value, "updatedAt") VALUES ($1, $2, $3, CURRENT_TIMESTAMP)', randomUUID(), key, marker);
      const userId = randomUUID();
      const sessionId = randomUUID();
      const messageId = randomUUID();
      const configId = randomUUID();
      const legacyTrace = JSON.stringify([{ type: 'legacy_fixture', value: marker }]);
      await db.$executeRawUnsafe('INSERT INTO "User" (id, username, password, "updatedAt") VALUES ($1, $2, $3, CURRENT_TIMESTAMP)', userId, key, 'non-login-fixture');
      await db.$executeRawUnsafe('INSERT INTO "AgentChatSession" (id, "userId", "updatedAt") VALUES ($1, $2, CURRENT_TIMESTAMP)', sessionId, userId);
      await db.$executeRawUnsafe('INSERT INTO "AgentChatMessage" (id, "sessionId", position, role, content, trace, "updatedAt") VALUES ($1, $2, 0, $3, $4, $5, CURRENT_TIMESTAMP)', messageId, sessionId, 'assistant', marker, legacyTrace);
      await db.$executeRawUnsafe('INSERT INTO "ApiConfig" (id, provider, "apiKey", models, "updatedAt") VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)', configId, key, 'encrypted-fixture-' + marker, '[]');
      runPrisma(['migrate', 'deploy', '--schema', schema], environment, root);
      const after = await columns();
      for (const before of previous) {
        const found = after.find(row => row.table_name === before.table_name && row.column_name === before.column_name);
        assert.deepEqual(found, before, '旧列及默认值/类型不能变化');
      }
      const rows = await db.$queryRawUnsafe('SELECT value FROM "SiteConfig" WHERE key = $1', key);
      assert.equal(rows[0]?.value, marker, '升级必须保留合成旧数据');
      const messages = await db.$queryRawUnsafe('SELECT content, trace, revision, "textOffset", "requestHash" FROM "AgentChatMessage" WHERE id = $1', messageId);
      assert.deepEqual(messages[0], { content: marker, trace: legacyTrace, revision: 0, textOffset: 0, requestHash: null });
      const configs = await db.$queryRawUnsafe('SELECT "apiKey", "capabilityVerification" FROM "ApiConfig" WHERE id = $1', configId);
      assert.deepEqual(configs[0], { apiKey: 'encrypted-fixture-' + marker, capabilityVerification: null });
      for (let index = 0; index < 2; index++) {
        await db.generatedVideo.create({ data: { userId, provider: key, model: 'fixture', prompt: 'nullable-key-fixture' } });
      }
      assert.equal(await db.generatedVideo.count({ where: { userId, requestKey: null } }), 2, 'NULL requestKey 必须保留多行语义');
    }
    const fields = await columns();
    for (const [table, column] of [
      ['ApiConfig', 'capabilityVerification'], ['AgentChatMessage', 'revision'],
      ['AgentChatMessage', 'textOffset'], ['AgentChatMessage', 'requestHash'],
      ['GeneratedImage', 'requestHash'], ['GeneratedVideo', 'requestKey'],
      ['GeneratedVideo', 'requestHash'], ['GeneratedVideo', 'acceptanceState'],
      ['WorkspaceReference','digest'], ['GenerationInputReference','referenceId'], ['GeneratedImage','action'], ['GeneratedImage','phase'], ['GeneratedVideo','submissionLeaseUntil'],
      ['GeneratedVideo', 'pollOwner'], ['GeneratedVideo', 'pollLeaseUntil'], ['GeneratedVideo', 'pollEpoch'],
    ]) assert.ok(fields.some(row => row.table_name === table && row.column_name === column), `${table}.${column} 缺失`);
    const applied = await db.$queryRawUnsafe('SELECT migration_name FROM "_prisma_migrations" WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL', expansion);
    assert.equal(applied.length, 1);
    const first = await columns();
    runPrisma(['migrate', 'deploy', '--schema', schema], environment, root);
    assert.deepEqual(await columns(), first, '重复 deploy 应保持 schema 不变');
    console.log(JSON.stringify({ mode, database: database.pathname.slice(1), preservedLegacyColumns: mode === 'upgrade', repeatDeploy: true, passed: true }));
  } finally {
    await db.$disconnect();
    if (path.dirname(fs.realpathSync(root)) !== fs.realpathSync(os.tmpdir()) || !path.basename(root).startsWith('tuhui-agent-migrations-')) throw new Error('拒绝非测试迁移目录清理');
    fs.rmSync(root, { recursive: true });
  }
}
module.exports = { stagePrisma };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
