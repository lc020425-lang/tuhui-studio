'use strict';
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const project = fs.realpathSync.native(path.resolve(__dirname, '../..'));

function isolatedEnvironment(source = process.env) {
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'COMSPEC', 'PATHEXT', 'CI', 'GITHUB_ACTIONS']) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  // 保留宿主安全 hook 的运行上下文，不继承业务配置或任意 Node 预加载器。
  for (const key of ['CODEBUDDY_SESSION_ID', 'CLAUDE_SESSION_ID', 'CODEBUDDY_SAFE_DELETE_ENABLED', 'CODEBUDDY_SAFE_DELETE_SANDBOX', 'CODEBUDDY_BROKERED_FS_HOOK_ENABLED', 'CODEBUDDY_SANDBOX_BROKER_IPC_ADDRESS', 'CODEBUDDY_SANDBOX_BROKER_TIMEOUT_MS', 'CODEBUDDY_NODE_BIN', 'CODEBUDDY_SAFE_DELETE_REPORT_PATH', 'CODEBUDDY_SAFE_DELETE_BULK_GUARD', 'CODEBUDDY_SAFE_DELETE_BULK_STATE_DIR', 'CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD', 'CODEBUDDY_SAFE_DELETE_BROKER_DELETE', 'CODEBUDDY_SAFE_DELETE_BULK_REPLAY_FILE', 'CODEBUDDY_TOOL_CALL_ID', 'CODEBUDDY_FILE_BACKUP_ENABLED', 'CODEBUDDY_CONFIG_DIR', 'WORKBUDDY_CONFIG_DIR', 'LOCALAPPDATA']) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  if (/^--require="[^"]+\/node-language-shim\.cjs"$/.test(source.NODE_OPTIONS || '')) env.NODE_OPTIONS = source.NODE_OPTIONS;
  return Object.assign(env, {
    NODE_ENV: 'test', TZ: 'Asia/Shanghai', LOG_TO_FILES: 'false', DOTENV_CONFIG_PATH: os.devNull,
    DATABASE_URL: 'postgresql://fixture:fixture@127.0.0.1:9/tuhui_agent_verify_unit',
    REDIS_URL: 'redis://127.0.0.1:9/15',
    JWT_SECRET: randomBytes(32).toString('hex'), API_CONFIG_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    PRISMA_GENERATE_SKIP_AUTOINSTALL: 'true',
  });
}
function summarize(modules, unhandled = []) {
  const tests = modules.flatMap(module => [...module.children.allTests()]);
  const states = tests.map(test => test.result().state);
  return {
    modules: modules.length, failedModules: modules.filter(module => module.state() === 'failed').length,
    pendingModules: modules.filter(module => ['queued', 'pending'].includes(module.state())).length,
    total: tests.length, passed: states.filter(state => state === 'passed').length,
    failed: states.filter(state => state === 'failed').length, skipped: states.filter(state => state === 'skipped').length,
    pending: states.filter(state => state === 'pending').length, unhandled: unhandled.length,
  };
}
function isFailure(result, requireNoSkipped = false) {
  return !result.total || !result.passed || result.failedModules > 0 || result.pendingModules > 0
    || result.failed > 0 || result.pending > 0 || result.unhandled > 0 || (requireNoSkipped && result.skipped > 0);
}
function testPool(platform = process.platform) { return platform === 'win32' ? 'threads' : 'forks'; }
function requiresForkIsolation(side, filters = [], platform = process.platform) {
  if (platform !== 'win32' || side !== 'backend' || !Array.isArray(filters) || !filters.length) return false;
  return filters.some(file => {
    try {
      return /\bsharp\b|imageStorage|imagePostProcessor|imageReferenceBoard/.test(fs.readFileSync(file, 'utf8'));
    } catch {
      return false;
    }
  });
}
function validateSummary(result) {
  for (const key of ['modules', 'failedModules', 'pendingModules', 'total', 'passed', 'failed', 'skipped', 'pending', 'unhandled']) {
    if (!Number.isSafeInteger(result?.[key]) || result[key] < 0) throw new Error('子进程未返回完整真实测试摘要');
  }
  return result;
}
function mergeBatchSummary(total, result, expectedModules, requireNoSkipped = false) {
  validateSummary(result);
  if (result.modules !== expectedModules) throw new Error('批次实际模块数与发现文件数不一致');
  for (const key of ['modules', 'failedModules', 'pendingModules', 'total', 'passed', 'failed', 'skipped', 'pending', 'unhandled']) total[key] += result[key];
  total.failedBatches = (total.failedBatches || 0) + (isFailure(result, requireNoSkipped) ? 1 : 0);
  return total;
}
async function execute(side, filters, options) {
  const root = path.join(project, side);
  process.chdir(root);
  const { startVitest } = await import(pathToFileURL(path.join(root, 'node_modules/vitest/dist/node.js')).href);
  let context;
  try {
    context = await startVitest('test', filters, {
      root, config: path.join(root, 'vitest.config.ts'), configLoader: 'runner', watch: false, run: true, cache: false,
      pool: requiresForkIsolation(side, filters) ? 'forks' : testPool(), fileParallelism: false,
    }, { envDir: false, optimizeDeps: { noDiscovery: true, include: [] } });
    if (!context) throw new Error('Vitest 未初始化，不能视为通过');
    const result = summarize(context.state.getTestModules(), context.state.getUnhandledErrors());
    console.log(JSON.stringify({ suite: side, ...result }));
    process.send?.({ type: 'safe-test-summary', result });
    if (isFailure(result, options.requireNoSkipped)) process.exitCode = 1;
    return result;
  } finally { await context?.close(); }
}
async function runTests(side, filters = [], options = {}) {
  if (!['backend', 'frontend'].includes(side)) throw new Error('测试目标只能是 backend 或 frontend');
  if (process.platform === 'win32' && side === 'backend' && filters.length === 0 && !options.singleBatch) {
    const testsRoot = path.join(project, 'backend/tests');
    const files = fs.readdirSync(testsRoot, { recursive: true }).filter(name => name.endsWith('.test.ts')).sort()
      .map(name => path.join(testsRoot, name));
    if (!files.length) throw new Error('完整测试未发现用例文件');
    const total = { modules: 0, failedModules: 0, pendingModules: 0, total: 0, passed: 0, failed: 0, skipped: 0, pending: 0, unhandled: 0 };
    const missing = [];
    for (let offset = 0; offset < files.length; offset += 8) {
      const batch = files.slice(offset, offset + 8);
      try {
        const result = await runTests(side, batch, { ...options, singleBatch: true });
        mergeBatchSummary(total, result, batch.length, options.requireNoSkipped);
      } catch (error) { missing.push(...batch); console.error(error.message); }
    }
    console.log(JSON.stringify({ suite: side, ...total, discoveredFiles: files.length, missingSummaryFiles: missing }));
    if (missing.length || total.modules !== files.length || total.failedBatches || isFailure(total, options.requireNoSkipped)) process.exitCode = 1;
    return total;
  }
  const env = isolatedEnvironment();
  if (options.foundationDirectory) env.PROJECT_INTEGRATION_DIR = require('./fixture-path.cjs').fixtureDirectory(options.foundationDirectory);
  return new Promise((resolve, reject) => {
    let summary;
    const child = fork(__filename, ['--child', side, JSON.stringify(options), ...filters], {
      cwd: path.join(project, side), env, execArgv: [], stdio: ['inherit', 'inherit', 'inherit', 'ipc'], windowsHide: true,
    });
    child.on('message', message => { if (message?.type === 'safe-test-summary') summary = message.result; });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      try {
        validateSummary(summary);
        if (code !== 0 || signal || isFailure(summary, options.requireNoSkipped)) process.exitCode = code || 1;
        resolve(summary);
      } catch (error) { process.exitCode = 1; reject(new Error(`测试子进程失败 code=${code} signal=${signal}: ${error.message}`)); }
    });
  });
}
module.exports = { isolatedEnvironment, summarize, isFailure, testPool, validateSummary, mergeBatchSummary, runTests };
if (require.main === module) {
  const child = process.argv[2] === '--child';
  const side = child ? process.argv[3] : (process.argv[2] || 'backend');
  const work = child ? execute(side, process.argv.slice(5), JSON.parse(process.argv[4])) : runTests(side, process.argv.slice(3));
  work.catch(error => { console.error(error); process.exitCode = 1; });
}
