'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { isolatedEnvironment, summarize, isFailure, testPool, validateSummary, mergeBatchSummary } = require('./run-safe-tests.cjs');
const { prefix, fixtureDirectory, fixtureEntry } = require('./fixture-path.cjs');
const { verifyDatabase, verifyRedis, verificationEnvironment } = require('./integration/verification-environment.cjs');
const { sqliteSchema } = require('./run-foundation.cjs');
const root = path.resolve(__dirname, '../..');

const moduleResult = (state, states) => ({ state: () => state, children: { allTests: () => states.map(value => ({ result: () => ({ state: value }) }))[Symbol.iterator]() } });

test('测试进程拒绝继承业务凭据及数据库并运行时生成新密钥', () => {
  const env = isolatedEnvironment({ PATH: 'fixture', DATABASE_URL: 'business', REDIS_URL: 'business', OPENAI_API_KEY: 'private', NODE_OPTIONS: '--require secret', JWT_SECRET: 'old' });
  assert.equal(env.PATH, 'fixture');
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(new URL(env.DATABASE_URL).port, '9');
  assert.equal(new URL(env.REDIS_URL).port, '9');
  assert.equal(env.DOTENV_CONFIG_PATH, os.devNull);
  assert.match(env.JWT_SECRET, /^[a-f0-9]{64}$/);
  assert.notEqual(env.JWT_SECRET, isolatedEnvironment().JWT_SECRET);
});

test('平台池选择及IPC真实摘要必须严格校验', () => {
  assert.equal(testPool('win32'), 'threads');
  assert.equal(testPool('linux'), 'forks');
  assert.throws(() => validateSummary(undefined));
  assert.throws(() => validateSummary({ total: 1, passed: 1 }));
  const result = summarize([moduleResult('passed', ['passed', 'passed', 'skipped'])]);
  assert.equal(validateSummary(result).total, 3);
  const runner = fs.readFileSync(path.join(__dirname, 'run-safe-tests.cjs'), 'utf8');
  assert.match(runner, /JSON\.stringify\(options\)/);
  assert.match(runner, /safe-test-summary/);
  assert.doesNotMatch(runner, /total: result\.status === 0 \? 1/);
});

test('完整分批聚合不能用后续成功覆盖失败、零用例或丢摘要', () => {
  const total = summarize([]);
  const good = summarize([moduleResult('passed', ['passed'])]);
  const bad = summarize([moduleResult('failed', ['failed'])]);
  mergeBatchSummary(total, bad, 1);
  mergeBatchSummary(total, good, 1);
  assert.equal(total.failedBatches, 1);
  assert.equal(isFailure(total), true);
  assert.throws(() => mergeBatchSummary(total, undefined, 1));
  assert.throws(() => mergeBatchSummary(total, good, 2));
  const empty = { ...good, total: 0, passed: 0 };
  const second = summarize([]);
  mergeBatchSummary(second, empty, 1);
  mergeBatchSummary(second, good, 1);
  assert.equal(second.failedBatches, 1);
  const skipped = summarize([moduleResult('passed', ['passed', 'skipped'])]);
  const strict = summarize([]);
  mergeBatchSummary(strict, skipped, 1, true);
  assert.equal(strict.failedBatches, 1);
});

test('零测试、失败模块、未完成与未处理异常都不能假通过', () => {
  assert.equal(isFailure(summarize([])), true);
  assert.equal(isFailure(summarize([moduleResult('failed', [])])), true);
  assert.equal(isFailure(summarize([moduleResult('queued', ['passed'])])), true);
  assert.equal(isFailure(summarize([moduleResult('passed', ['passed', 'pending'])])), true);
  assert.equal(isFailure(summarize([moduleResult('passed', ['passed'])], [new Error('fixture')])), true);
  assert.equal(isFailure(summarize([moduleResult('failed', ['failed'])])), true);
  const mixed = summarize([moduleResult('passed', ['passed', 'skipped'])]);
  assert.equal(mixed.passed, 1);
  assert.equal(mixed.skipped, 1);
  assert.equal(isFailure(mixed), false);
  assert.equal(isFailure(mixed, true), true);
  assert.equal(isFailure(summarize([moduleResult('skipped', ['skipped'])])), true);
});

test('仅允许显式确认且测试前缀、独立回环端口的 PostgreSQL 和 Redis', () => {
  const good = 'postgresql://verify@127.0.0.1:58668/tuhui_agent_verify_fixture?schema=public';
  assert.equal(verifyDatabase(good).port, '58668');
  for (const bad of [undefined, good.replace('58668', '5432'), good.replace('tuhui_agent_verify_fixture', 'business'), good + '&host=business', good.replace('127.0.0.1', 'database.internal')]) {
    assert.throws(() => verifyDatabase(bad));
  }
  assert.equal(verifyRedis('redis://127.0.0.1:58137/0').port, '58137');
  for (const bad of [undefined, 'redis://127.0.0.1:6379/0', 'redis://127.0.0.1:58137/1', 'redis://business.internal:58137']) assert.throws(() => verifyRedis(bad));
  assert.throws(() => verificationEnvironment({ DATABASE_URL: good, REDIS_URL: 'redis://127.0.0.1:58137' }));
  const env = verificationEnvironment({ AGENT_VERIFY_ISOLATED: 'true', DATABASE_URL: good, REDIS_URL: 'redis://127.0.0.1:58137', API_CONFIG_ENCRYPTION_KEY: 'business' });
  assert.notEqual(env.API_CONFIG_ENCRYPTION_KEY, 'business');
  assert.equal(env.AGENT_REDIS_TEST_CONTAINER, undefined);
});

test('foundation 仅接受系统临时目录的自建固定前缀路径及非链接文件', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'tuhui-runner-negative-'));
  try {
    fs.mkdirSync(path.join(directory, 'client'));
    fs.writeFileSync(path.join(directory, 'platform-integration.db'), 'fixture');
    assert.equal(fixtureDirectory(directory), fs.realpathSync(directory));
    assert.equal(fixtureEntry(directory, 'client'), path.join(fs.realpathSync(directory), 'client'));
    assert.throws(() => fixtureDirectory(other));
    assert.throws(() => fixtureDirectory(path.dirname(directory)));
    assert.throws(() => fixtureEntry(directory, '../business'));
    const nested = path.join(directory, prefix + 'nested');
    fs.mkdirSync(nested);
    assert.throws(() => fixtureDirectory(nested));
    fs.symlinkSync(path.join(directory, 'client'), path.join(other, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => fixtureDirectory(path.join(other, 'link')));
    fs.rmSync(path.join(other, 'link'));
  } finally {
    fixtureDirectory(directory);
    fs.rmSync(directory, { recursive: true });
    assert.equal(path.dirname(fs.realpathSync(other)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(other, { recursive: true });
  }
});

test('SQLite schema 仅移除 provider 专属属性且使用相对 client 输出', () => {
  const schema = sqliteSchema('datasource db { provider = "postgresql" }\nmodel Fixture {\n id String @id\n note String @db.VarChar(500)\n}');
  assert.match(schema, /provider = "sqlite"/);
  assert.match(schema, /output = "\.\/client"/);
  assert.doesNotMatch(schema, /@db\./);
  assert.match(schema, /note String/);
});

test('CI 保留原有门禁并增加 lint、Redis、双库迁移和真实集成', () => {
  const { parseDocument } = require('yaml');
  const document = parseDocument(fs.readFileSync(path.join(root, '.github/workflows/quality.yml'), 'utf8'));
  assert.deepEqual(document.errors, []);
  const jobs = document.toJS().jobs;
  assert.ok(jobs['updater-smoke']);
  assert.ok(jobs.security);
  for (const side of ['backend', 'frontend']) {
    const commands = jobs[side].steps.map(step => step.run).filter(Boolean);
    for (const command of ['npm ci', 'npm run build', 'npm test', 'npm run lint']) assert.ok(commands.includes(command), `${side}: ${command}`);
  }
  assert.equal(jobs.backend.services.redis.image, 'redis:7-alpine');
  assert.deepEqual(jobs.backend.services.postgres.ports, ['5432/tcp']);
  assert.deepEqual(jobs.backend.services.redis.ports, ['6379/tcp']);
  const commands = jobs.backend.steps.map(step => step.run).filter(Boolean);
  for (const command of ['node tests/integration/verify-migrations.cjs fresh', 'node tests/integration/verify-migrations.cjs upgrade', 'node tests/integration/run-isolated.cjs']) assert.ok(commands.includes(command));
  assert.equal(jobs.backend.env.AGENT_VERIFY_ISOLATED, 'true');
  assert.doesNotMatch(commands.join('\n'), /\|\s*tail|continue-on-error|migrate reset|down -v/);
});

test('隔离集成入口缺省硬失败、固定完整套件且不触发 Redis 停机', () => {
  const runner = fs.readFileSync(path.join(__dirname, 'integration/run-isolated.cjs'), 'utf8');
  for (const script of ['agent-runtime.cjs', 'agent-workflow.cjs', 'optimization-postgres.cjs']) {
    assert.ok(runner.includes(script));
    assert.ok(fs.existsSync(path.join(__dirname, 'integration', script)));
  }
  assert.match(runner, /result\.status !== 0/);
  assert.doesNotMatch(runner, /AGENT_REDIS_TEST_CONTAINER\s*=/);
  const migration = fs.readFileSync(path.join(__dirname, 'integration/verify-migrations.cjs'), 'utf8');
  assert.match(migration, /Environment variables loaded from/);
  assert.match(migration, /重复 deploy/);
  assert.match(migration, /升级必须保留合成旧数据/);
  assert.doesNotMatch(migration, /migrate reset|db.*push/);
});

test('安全 Vitest 入口禁用环境自动发现且保留原退出码', () => {
  const runner = fs.readFileSync(path.join(__dirname, 'run-safe-tests.cjs'), 'utf8');
  assert.match(runner, /envDir: false/);
  assert.match(runner, /configLoader: 'runner'/);
  assert.match(runner, /cache: false/);
  assert.match(runner, /getUnhandledErrors/);
  assert.doesNotMatch(runner, /process\.exitCode\s*=\s*0/);
  assert.match(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).scripts.test, /run-safe-tests\.cjs backend/);
  assert.match(JSON.parse(fs.readFileSync(path.join(root, 'frontend/package.json'), 'utf8')).scripts.test, /tests[\\/]run-safe-tests\.cjs/);
  const frontendRunner = fs.readFileSync(path.join(root, 'frontend/tests/run-safe-tests.cjs'), 'utf8');
  assert.match(frontendRunner, /envDir: false/);
  assert.match(frontendRunner, /getUnhandledErrors/);
  const proxy = fs.readFileSync(path.join(__dirname, 'outboundProxy.test.ts'), 'utf8');
  assert.doesNotMatch(proxy, /from 'dotenv'|loadEnvironment/);
  assert.match(fs.readFileSync(path.join(__dirname, 'queueReliability.test.ts'), 'utf8'), /vi\.mock\('dotenv\/config'/);
});
