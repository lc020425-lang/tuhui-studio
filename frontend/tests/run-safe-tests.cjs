'use strict';
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const root = fs.realpathSync.native(path.resolve(__dirname, '..'));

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
    DATABASE_URL: 'postgresql://fixture:fixture@127.0.0.1:9/tuhui_agent_verify_unit', REDIS_URL: 'redis://127.0.0.1:9/15',
    JWT_SECRET: randomBytes(32).toString('hex'), API_CONFIG_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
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
function isFailure(result) {
  return !result.total || !result.passed || result.failedModules > 0 || result.pendingModules > 0
    || result.failed > 0 || result.pending > 0 || result.unhandled > 0;
}
function testPool(platform = process.platform) { return platform === 'win32' ? 'threads' : 'forks'; }
function validateSummary(result) {
  for (const key of ['modules', 'failedModules', 'pendingModules', 'total', 'passed', 'failed', 'skipped', 'pending', 'unhandled']) {
    if (!Number.isSafeInteger(result?.[key]) || result[key] < 0) throw new Error('子进程未返回完整真实测试摘要');
  }
  return result;
}
async function execute(filters) {
  process.chdir(root);
  const { startVitest } = await import(pathToFileURL(path.join(root, 'node_modules/vitest/dist/node.js')).href);
  let context;
  try {
    context = await startVitest('test', filters, {
      root, config: path.join(root, 'vitest.config.ts'), configLoader: 'runner', watch: false, run: true, cache: false,
      pool: testPool(), fileParallelism: false,
    }, { envDir: false, optimizeDeps: { noDiscovery: true, include: [] } });
    if (!context) throw new Error('Vitest 未初始化，不能视为通过');
    const result = summarize(context.state.getTestModules(), context.state.getUnhandledErrors());
    console.log(JSON.stringify({ suite: 'frontend', ...result }));
    process.send?.({ type: 'safe-test-summary', result });
    if (isFailure(result)) process.exitCode = 1;
    return result;
  } finally { await context?.close(); }
}
async function runTests(filters = []) {
  return new Promise((resolve, reject) => {
    let summary;
    const child = fork(__filename, ['--child', ...filters], {
      cwd: root, env: isolatedEnvironment(), execArgv: [], stdio: ['inherit', 'inherit', 'inherit', 'ipc'], windowsHide: true,
    });
    child.on('message', message => { if (message?.type === 'safe-test-summary') summary = message.result; });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      try {
        validateSummary(summary);
        if (code !== 0 || signal || isFailure(summary)) process.exitCode = code || 1;
        resolve(summary);
      } catch (error) { process.exitCode = 1; reject(new Error(`测试子进程失败 code=${code} signal=${signal}: ${error.message}`)); }
    });
  });
}
module.exports = { isolatedEnvironment, summarize, isFailure, testPool, validateSummary, runTests };
if (require.main === module) {
  const work = process.argv[2] === '--child' ? execute(process.argv.slice(3)) : runTests(process.argv.slice(2));
  work.catch(error => { console.error(error); process.exitCode = 1; });
}
