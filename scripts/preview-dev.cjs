// Local development preview with read-only sample data, optional live NewAPI image gateway, and Vite hot reload.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const projectRoot = path.resolve(__dirname, '..');
const envPath = path.join(projectRoot, '.env');
if (fs.existsSync(envPath)) {
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    if (key && process.env[key] === undefined) process.env[key] = val;
  }
}
const frontendRoot = path.join(projectRoot, 'frontend');
// Tailwind resolves its content globs from cwd, just like npm run dev.
process.chdir(frontendRoot);
const webPort = Number(process.env.PREVIEW_WEB_PORT || 5180);
process.env.PREVIEW_PORT = process.env.PREVIEW_API_PORT || '4319';
process.env.BACKEND_PORT = process.env.PREVIEW_PORT;
process.env.FRONTEND_PORT = String(webPort);
const { server: fixtures, profile, permissions, quota } = require('./ui-preview-fixtures.cjs');

async function main() {
  const { createServer } = await import(pathToFileURL(path.join(frontendRoot, 'node_modules/vite/dist/node/index.js')).href);
  const bootstrap = [
    ['ai-draw-user', { state: { token: 'preview-fixture-token', username: 'preview', userId: profile.id, permissions, quota }, version: 2 }],
    ['ai-draw-admin', { state: { token: 'preview-admin-fixture', username: 'preview' }, version: 0 }],
  ].map(([key, value]) => 'if(!sessionStorage.getItem(' + JSON.stringify(key) + '))sessionStorage.setItem(' + JSON.stringify(key) + ',' + JSON.stringify(JSON.stringify(value)) + ');').join('');
  const vite = await createServer({
    root: frontendRoot,
    configFile: path.join(frontendRoot, 'vite.config.ts'),
    server: { host: '127.0.0.1', port: webPort, strictPort: true },
    plugins: [{
      name: 'local-preview-session',
      transformIndexHtml(html) {
        return {
          html,
          tags: [{
            tag: 'script',
            children: bootstrap + 'sessionStorage.setItem("ai-draw-hello-seen:preview","1");localStorage.setItem("ai-draw:announcement:seen","preview-1");',
            injectTo: 'head-prepend',
          }],
        };
      },
    }],
  });
  const close = async () => { await vite.close(); fixtures.close(() => process.exit(0)); };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, close);
  await vite.listen();
  console.log('Read-only UI preview: http://127.0.0.1:' + webPort + '/model-design?preview=1');
}
main().catch(error => { console.error(error); fixtures.close(() => process.exit(1)); });
