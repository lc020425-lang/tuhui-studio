'use strict';
// Windows local development only. Do not use this launcher for deployment.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const service = process.argv[2];
if (!['backend', 'frontend'].includes(service)) throw new Error('Expected backend or frontend');
const logs=process.argv.length>=5 ? require('./local-dev-logging.cjs').createLocalLogs(root,service,process.argv[3],process.argv[4]) : null;
if(logs) logs.info('Local '+service+' launcher started at '+new Date().toISOString());
try {
const parse = require(path.join(root, 'backend/node_modules/dotenv')).parse;
const backend = parse(fs.readFileSync(path.join(root, 'backend/.env')));
const frontend = parse(fs.readFileSync(path.join(root, 'frontend/.env.local')));
if(logs) logs.setSecrets([backend.JWT_SECRET,backend.API_CONFIG_ENCRYPTION_KEY,backend.ADMIN_PASSWORD]);
const marker = JSON.parse(fs.readFileSync(path.join(root, '.local/environment-created.json')));
const database = path.resolve(marker.database);
if (path.dirname(database) !== path.join(root, '.local/data')
    || backend.DATABASE_URL !== 'file:' + database.replace(/\\/g, '/')
    || !fs.existsSync(database)) throw new Error('Expected this project\'s initialized local SQLite database');
if (backend.NODE_ENV !== 'development' || backend.BACKEND_HOST !== '127.0.0.1'
    || frontend.VITE_HOST !== '127.0.0.1') throw new Error('Only loopback development is permitted');
for (const value of [backend.PORT, frontend.FRONTEND_PORT]) {
  if (!/^\d+$/.test(value || '') || +value < 1024 || +value > 65535) throw new Error('Invalid local port');
}
if (frontend.BACKEND_PORT !== backend.PORT || backend.FRONTEND_PORT !== frontend.FRONTEND_PORT) {
  throw new Error('Frontend/backend ports disagree');
}
// Do not inherit system model credentials, proxies, DATABASE_URL, NODE_OPTIONS or dotenv overrides.
const env = {};
for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT']) {
  if (process.env[key]) env[key] = process.env[key];
}
const tmp = path.join(root, '.local/tmp');
fs.mkdirSync(tmp, { recursive: true });
Object.assign(env, { TEMP: tmp, TMP: tmp, NODE_ENV: 'development', CHECKPOINT_DISABLE: '1', PRISMA_GENERATE_SKIP_AUTOINSTALL: 'true' });
const keys = service === 'backend'
  ? ['BACKEND_HOST', 'PORT', 'FRONTEND_PORT', 'DATABASE_URL', 'JWT_SECRET', 'API_CONFIG_ENCRYPTION_KEY', 'ADMIN_USERNAME', 'ADMIN_PASSWORD', 'JWT_EXPIRES_IN', 'TRUST_PROXY', 'CORS_ORIGINS', 'PUBLIC_APP_URL', 'UPLOAD_DIR', 'VIDEO_UPLOAD_DIR', 'LOG_DIR', 'LOG_TO_FILES']
  : ['VITE_HOST', 'FRONTEND_PORT', 'BACKEND_PORT', 'VITE_ALLOWED_HOSTS'];
const config = service === 'backend' ? backend : frontend;
for (const key of keys) if (config[key] !== undefined) env[key] = config[key];
const cwd = path.join(root, service);
const args = service === 'backend'
  ? [path.join(cwd, 'node_modules/ts-node-dev/lib/bin.js'), '--respawn', '--transpile-only', 'src/server.ts']
  : [path.join(cwd, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--strictPort'];
const child = spawn(process.execPath, args, { cwd, env, stdio: logs ? ['ignore','pipe','pipe'] : 'inherit', windowsHide: true });
if(logs) logs.attach(child);
child.once('error', () => { if(logs){logs.error('Local service failed to start');logs.close();}else console.error('Local service failed to start'); process.exitCode = 1; });
child.once('exit', code => { process.exitCode = code ?? 1; });

} catch(error) {
  const message='Local '+service+' initialization failed; inspect local configuration and project dependencies.';
  if(logs){logs.error(message);logs.close();}else console.error(message);
  process.exitCode=1;
}
