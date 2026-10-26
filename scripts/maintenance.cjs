#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const root = path.resolve(__dirname, '..');
const marker = path.join(root, '.aiproject', 'maintenance.lock');
const pidFile = path.join(root, '.aiproject', 'ai_drawing_platform.pid');
const command = process.argv[2];
const offline = process.argv.includes('--offline');
const port = Number(process.env.BACKEND_PORT || 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid BACKEND_PORT');
function status() {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/maintenance-status', timeout: 5000 }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; if (body.length > 8192) req.destroy(new Error('Response too large')); });
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) throw new Error('Maintenance endpoint unavailable; refusing legacy shutdown');
          const data = JSON.parse(body);
          if (data.scope !== 'local-process-only' || typeof data.drained !== 'boolean') throw new Error('Invalid maintenance response');
          resolve(data);
        } catch (error) { reject(error); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Status request timed out')));
    req.on('error', reject);
  });
}
function checkDirectory() {
  const dir = path.dirname(marker);
  if (fs.realpathSync(dir) !== dir || !fs.statSync(dir).isDirectory()) throw new Error('Unsafe maintenance directory');
}
function managedProcessRunning() {
  if (!fs.existsSync(pidFile)) return false;
  const stat = fs.lstatSync(pidFile);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe managed PID file');
  const pid = fs.readFileSync(pidFile, 'utf8').trim();
  if (!/^[1-9][0-9]*$/.test(pid)) throw new Error('Invalid managed PID');
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}
function removeMarker() {
  checkDirectory();
  if (!fs.existsSync(marker)) return false;
  const stat = fs.lstatSync(marker);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== 0) throw new Error('Unsafe marker');
  fs.unlinkSync(marker);
  return true;
}
async function main() {
  if (command === 'status') { console.log(JSON.stringify(await status())); return; }
  if (command === 'on') {
    await status(); // Never claim an old server can observe this marker.
    checkDirectory();
    try { fs.closeSync(fs.openSync(marker, 'wx', 0o600)); }
    catch (error) { if (error.code !== 'EEXIST') throw error; if (!fs.lstatSync(marker).isFile() || fs.lstatSync(marker).isSymbolicLink()) throw new Error('Unsafe marker'); }
    const current = await status();
    if (!current.enabled) throw new Error('Server did not enter maintenance');
    console.log(JSON.stringify(current));
    return;
  }
  if (command === 'off') {
    if (offline) {
      if (managedProcessRunning()) throw new Error('Managed backend is still running; stop it before clearing maintenance offline');
      const removed = removeMarker();
      console.log(JSON.stringify({ enabled: false, offline: true, removed }));
      return;
    }
    removeMarker();
    const current = await status();
    if (current.enabled) throw new Error('Process is draining after a signal; maintenance cannot be cleared by removing the marker');
    console.log(JSON.stringify(current));
    return;
  }
  if (command === 'wait') {
    const deadline = Date.now() + 60000;
    do {
      const current = await status();
      if (!current.enabled || current.uncertain) throw new Error('Maintenance is disabled or work is uncertain; refusing shutdown');
      if (current.drained) { console.log(JSON.stringify(current)); return; }
      await new Promise(resolve => setTimeout(resolve, 1000));
    } while (Date.now() < deadline);
    throw new Error('Drain timeout; service remains running and maintenance stays enabled');
  }
  throw new Error('Usage: node scripts/maintenance.cjs on|off|status|wait');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
