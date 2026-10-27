'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const root = path.resolve(__dirname, '..');
const backend = path.join(root, 'backend');
const frontend = path.join(root, 'frontend');
const runtime = path.join(root, '.aiproject', 'local');
const statePath = path.join(runtime, 'pids.json');
const dotenv = require(path.join(backend, 'node_modules', 'dotenv'));
const envFile = path.join(backend, '.env');
const rootEnvFile = path.join(root, '.env');
const composeArgs = ['compose', '--project-directory', root, '--env-file', rootEnvFile, '-f', path.join(root, 'compose.yaml')];
const endpoints = {
  api: 'http://127.0.0.1:3001/api/health',
  frontend: 'http://127.0.0.1:5173/',
  proxy: 'http://127.0.0.1:5173/api/health',
};
const workerId = `tuhui-local-dev-${crypto.randomUUID()}`;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const readEnvironment = () => dotenv.parse(fs.readFileSync(envFile));

function setup() {
  if (fs.existsSync(envFile) || fs.existsSync(rootEnvFile)) {
    if (!fs.existsSync(envFile) || !fs.existsSync(rootEnvFile)) {
      throw new Error('Only one environment file exists. Check root .env and backend/.env before setup; existing configuration was not changed.');
    }
    console.log('Existing development configuration retained.');
    return;
  }
  const password = crypto.randomBytes(24).toString('hex');
  const adminPassword = crypto.randomBytes(18).toString('base64url');
  const jwt = crypto.randomBytes(32).toString('hex');
  const encryption = crypto.randomBytes(32).toString('hex');
  const shared = [
    'APP_EDITION=team', 'TEAM_NAME=',
    `JWT_SECRET=${jwt}`, `API_CONFIG_ENCRYPTION_KEY=${encryption}`,
    'ADMIN_USERNAME=admin', `ADMIN_PASSWORD=${adminPassword}`, 'JWT_EXPIRES_IN=7d',
  ];
  fs.writeFileSync(rootEnvFile, [
    '# Local development only. Never commit this file.',
    'COMPOSE_PROJECT_NAME=tuhui-local-dev', 'APP_BIND_HOST=127.0.0.1', 'APP_PORT=3001',
    'APP_TIMEZONE=Asia/Shanghai', 'POSTGRES_USER=ai_drawing', `POSTGRES_PASSWORD=${password}`,
    'POSTGRES_DB=ai_drawing', 'POSTGRES_BIND_HOST=127.0.0.1', 'POSTGRES_PORT=5432',
    'POSTGRES_DATA_VOLUME=tuhui-local-dev-postgres',
    'REDIS_BIND_HOST=127.0.0.1', 'REDIS_PORT=6379', 'REDIS_DATA_VOLUME=tuhui-local-dev-redis',
    'APP_DATA_VOLUME=tuhui-local-dev-data', ...shared, '',
  ].join('\n'), { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(envFile, [
    '# Local development only. Never commit this file.',
    'NODE_ENV=development', 'TZ=Asia/Shanghai', 'BACKEND_HOST=127.0.0.1',
    'PORT=3001', 'FRONTEND_PORT=5173',
    `DATABASE_URL=postgresql://ai_drawing:${password}@127.0.0.1:5432/ai_drawing?schema=public`,
    'REDIS_URL=redis://127.0.0.1:6379', 'UPLOAD_DIR=./uploads', 'VIDEO_UPLOAD_DIR=./videos',
    'LOG_DIR=./logs', 'LOG_TO_FILES=false', ...shared,
    'CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173',
    'PUBLIC_APP_URL=http://127.0.0.1:5173', 'TRUST_PROXY=loopback',
    'LOGIN_RATE_LIMIT=5', 'GENERATE_RATE_LIMIT=20', 'IMAGE_REQUEST_TIMEOUT_SECONDS=600', '',
  ].join('\n'), { flag: 'wx', mode: 0o600 });
  console.log('Created root .env and backend/.env with independent random secrets. Read ADMIN_PASSWORD from backend/.env locally.');
}

async function run(executable, args, cwd, env = process.env) {
  await new Promise((resolve, reject) => {
    const child = cp.spawn(executable, args, { cwd, env, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${path.basename(executable)} exited with code ${code}`)));
  });
}

async function checks() {
  const results = Object.fromEntries(await Promise.all(Object.entries(endpoints).map(async ([name, url]) => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      await response.arrayBuffer();
      // The health route requires a session through the Vite proxy.
      return [name, response.ok || (name === 'proxy' && response.status === 401)];
    } catch { return [name, false]; }
  })));
  const running = pid => {
    try { if (!Number.isInteger(pid) || pid <= 0) return false; process.kill(pid, 0); return true; } catch { return false; }
  };
  let state;
  try {
    state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (state.root !== root || !running(state.supervisorPid)) throw new Error('Supervisor is not running');
    for (const name of ['api', 'frontend']) {
      results[name] = results[name] && running(state.processes.find(entry => entry.name === name)?.pid);
    }
    results.proxy = results.proxy && results.api && results.frontend;
  } catch { return { api: false, frontend: false, proxy: false, worker: false }; }
  let redis;
  try {
    if (!state.workerId || !running(state.processes.find(entry => entry.name === 'worker')?.pid)) throw new Error('Worker process is not running');
    const env = readEnvironment();
    const Redis = require(path.join(backend, 'node_modules', 'ioredis'));
    redis = new Redis(env.REDIS_URL, { lazyConnect: true, connectTimeout: 1500, commandTimeout: 2000, maxRetriesPerRequest: 0, retryStrategy: () => null });
    redis.on('error', () => {});
    let timer;
    try {
      results.worker = await Promise.race([
        (async () => {
          await redis.connect();
          const members = await redis.zrangebyscore('generation:workers:heartbeat', Date.now() + 1, '+inf');
          return members.some(member => member.startsWith(`${state.workerId}:`));
        })(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Worker health check timed out')), 4000); }),
      ]);
    } finally { clearTimeout(timer); }
  } catch { results.worker = false; }
  finally { redis?.disconnect(); }
  return results;
}

async function freePort(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(new Error(`Port ${port} is already in use. Stop the existing instance first.`)));
    server.listen(port, '127.0.0.1', () => server.close(resolve));
  });
}

async function prepare() {
  // Explicit file values win over a caller's unrelated Compose shell variables.
  const composeEnv = { ...process.env, ...dotenv.parse(fs.readFileSync(rootEnvFile)) };
  await run('docker', [...composeArgs, 'up', '-d', '--wait', '--wait-timeout', '120', 'postgres', 'redis'], root, composeEnv);
  const env = { ...process.env, ...readEnvironment() };
  const prismaCli = path.join(backend, 'node_modules', 'prisma', 'build', 'index.js');
  await run(process.execPath, [prismaCli, 'generate'], backend, env);
  await run(process.execPath, [prismaCli, 'migrate', 'deploy'], backend, env);
}

async function start() {
  if (!fs.existsSync(envFile) || !fs.existsSync(rootEnvFile)) setup();
  const configured = readEnvironment();
  if (configured.PORT !== '3001' || configured.FRONTEND_PORT !== '5173' || configured.BACKEND_HOST !== '127.0.0.1') {
    throw new Error('This local launcher requires PORT=3001, FRONTEND_PORT=5173 and BACKEND_HOST=127.0.0.1 in backend/.env.');
  }
  for (const port of [3001, 5173]) await freePort(port);
  await prepare();
  fs.mkdirSync(path.join(runtime, 'logs'), { recursive: true });
  const children = [];
  const processes = [];
  let stopping = false;
  const env = { ...process.env, ...readEnvironment() };
  const save = () => fs.writeFileSync(statePath, JSON.stringify({ root, supervisorPid: process.pid, workerId, startedAt: new Date().toISOString(), mode: 'development', processes }, null, 2));
  const stop = () => {
    if (stopping) return;
    stopping = true;
    for (const child of children) {
      if (child.exitCode !== null) continue;
      if (process.platform === 'win32') {
        try { cp.execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* Already exited. */ }
      } else { child.kill('SIGTERM'); }
    }
  };
  function spawn(name, script, cwd, args, extra = {}) {
    if (!fs.existsSync(script)) throw new Error(`Missing dependency: ${script}`);
    const log = fs.createWriteStream(path.join(runtime, 'logs', `${name}.log`), { flags: 'a' });
    const child = cp.spawn(process.execPath, [script, ...args], { cwd, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    children.push(child);
    for (const output of [child.stdout, child.stderr]) {
      output.pipe(log, { end: false });
      output.on('data', data => process.stdout.write(`[${name}] ${data}`));
    }
    child.once('error', () => { process.exitCode = 1; stop(); });
    child.once('exit', code => {
      log.end();
      if (!stopping) {
        console.error(`${name} exited unexpectedly (${code}). Stopping the development stack.`);
        process.exitCode = 1;
        stop();
      }
    });
    processes.push({ name, pid: child.pid, script, startedAt: new Date().toISOString() });
    save();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('exit', stop);
  try {
    const devCli = path.join(backend, 'node_modules', 'ts-node-dev', 'lib', 'bin.js');
    spawn('api', devCli, backend, ['--respawn', '--transpile-only', 'src/server.ts']);
    spawn('worker', devCli, backend, ['--respawn', '--transpile-only', 'src/worker.ts'], { GENERATION_WORKER_ID: workerId });
    spawn('frontend', path.join(frontend, 'node_modules', 'vite', 'bin', 'vite.js'), frontend,
      ['--host', '127.0.0.1', '--port', '5173', '--strictPort'], { BACKEND_PORT: '3001', FRONTEND_PORT: '5173' });
    for (let attempt = 0; attempt < 45; attempt++) {
      if (stopping) throw new Error('A development service exited before startup completed.');
      const result = await checks();
      if (Object.values(result).every(Boolean)) {
        console.log(JSON.stringify({ started: true, url: 'http://127.0.0.1:5173', checks: result, hotReload: true }));
        console.log('Keep this terminal running. Ctrl+C stops API, Worker and Vite; Docker data is retained.');
        return;
      }
      await delay(1000);
    }
    throw new Error('Local services did not become ready. See .aiproject/local/logs/.');
  } catch (error) { stop(); throw error; }
}

(async () => {
  const command = process.argv[2] || 'start';
  if (command === 'setup') { setup(); return; }
  if (command === 'status') { console.log(JSON.stringify({ checks: await checks(), runtime })); return; }
  if (command !== 'start') throw new Error('Usage: node scripts/local-runtime.cjs [setup|start|status]');
  await start();
})().catch(error => { console.error(error.message); process.exitCode = 1; });
