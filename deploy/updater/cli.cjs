'use strict';

const http = require('node:http');
const { readFile } = require('node:fs/promises');
const { performance } = require('node:perf_hooks');

const ORIGIN = 'http://updater:8090';
const TOKEN_FILE = '/run/secrets/update-token';
const MAX_RESPONSE_BYTES = 256 * 1024;
const WAIT_MS = 30 * 60 * 1000;
const POLL_MS = 1000;
const phases = Object.freeze({
  queued: 'Operation queued.',
  pulling: 'Pulling the pinned image; the application has not been stopped.',
  validating: 'Verifying the image against the release manifest.',
  draining: 'Maintenance is active; waiting for active and uncertain tasks.',
  backup: 'Creating a consistent database snapshot without overwriting backups.',
  preflight: 'Checking migration history and rehearsing migrations in isolation.',
  replacing: 'Replacing only this project application; maintenance remains active.',
  health: 'Checking the exact application version and database health.',
  resuming: 'Health checks passed; preparing to release maintenance.',
  completed: 'Operation completed; application access has resumed.',
  failed: 'Operation failed; inspect recovery requirements. No database was automatically restored.',
  interrupted: 'Operation interrupted; inspect recovery requirements. No mutation will be replayed.',
});
const FAILURE = 'Updater state requires attention; inspect status and recovery requirements.\n';
const UNAVAILABLE = 'Updater request or response could not be safely verified. Inspect the installation and updater status.\n';
const UNCERTAIN = 'Operation outcome is uncertain. No mutation was replayed. Inspect status and recovery requirements before taking further action.\n';
const USAGE = 'Usage: --help | help | status | logs | check [--target] | target rollback | update --version X.Y.Z --yes | rollback --version X.Y.Z --yes\n';

function valid(condition) {
  if (!condition) throw new Error('Invalid updater protocol');
}
function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function stableVersion(value) {
  return typeof value === 'string' && !/\s/.test(value)
    && /^(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})$/.test(value);
}
function newer(a, b) {
  const left = a.split('.').map(Number), right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i];
  return false;
}
function hex(value, length) {
  return typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);
}
function timestamp(value) {
  if (typeof value !== 'string' || /\s/.test(value)) return false;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  return !!match && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === `${match[1]}.${(match[2] || '').padEnd(3, '0')}Z`;
}
function parseArgs(args) {
  if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) return;
  const [command, ...flags] = args;
  if (['--help', 'help'].includes(command) && flags.length === 0) return { command: 'help' };
  if (['status', 'logs', 'check'].includes(command) && flags.length === 0) return { command };
  if (command === 'check' && flags.length === 1 && flags[0] === '--target') return { command, target: true };
  if (command === 'target' && flags.length === 1 && flags[0] === 'rollback') return { command: 'status', target: 'rollback' };
  if (!['update', 'rollback'].includes(command)) return;
  let version, yes = false;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] === '--yes' && !yes) yes = true;
    else if (flags[i] === '--version' && version === undefined && stableVersion(flags[i + 1])) version = flags[++i];
    else return;
  }
  if (yes && version !== undefined) return { command: command === 'update' ? 'upgrade' : command, version };
}

// Project only validated public metadata and identifiers. In particular, notes, URLs,
// images, arbitrary errors, reasons and log messages are never copied to output.
function projectBuild(value) {
  valid(record(value) && stableVersion(value.version) && hex(value.revision, 40)
    && hex(value.schemaFingerprint, 64) && timestamp(value.builtAt)
    && Number.isSafeInteger(value.dataEpoch) && value.dataEpoch > 0);
  return {
    version: value.version, revision: value.revision, builtAt: value.builtAt,
    schemaFingerprint: value.schemaFingerprint, dataEpoch: value.dataEpoch,
  };
}
function terminal(phase) {
  return ['completed', 'failed', 'interrupted'].includes(phase);
}
function projectOperation(op) {
  valid(record(op) && hex(op.id, 32) && ['upgrade', 'rollback'].includes(op.kind)
    && typeof op.phase === 'string' && Object.hasOwn(phases, op.phase)
    && typeof op.active === 'boolean' && op.active === !terminal(op.phase)
    && timestamp(op.startedAt) && timestamp(op.updatedAt) && Date.parse(op.updatedAt) >= Date.parse(op.startedAt)
    && stableVersion(op.targetVersion) && typeof op.recoveryRequired === 'boolean'
    && Array.isArray(op.logs) && op.logs.length <= 128);
  const logs = op.logs.map(log => {
    valid(record(log) && timestamp(log.at) && ['info', 'error'].includes(log.level));
    const known = typeof log.phase === 'string' && Object.hasOwn(phases, log.phase);
    return {
      at: log.at, level: log.level,
      ...(known ? { phase: log.phase } : {}),
      message: known ? phases[log.phase] : log.level === 'error'
        ? 'Operation progress requires attention; inspect recovery requirements.'
        : 'Progress recorded; inspect the current operation status.',
    };
  });
  return {
    id: op.id, kind: op.kind, phase: op.phase, active: op.active,
    startedAt: op.startedAt, updatedAt: op.updatedAt, targetVersion: op.targetVersion,
    recoveryRequired: op.recoveryRequired, logs,
    ...(op.error !== undefined ? { error: 'Operation did not safely complete; inspect recovery requirements.' } : {}),
  };
}
function projectStatus(value, token) {
  // Check even discarded fields and JSON-escaped reflections before projecting.
  valid(!JSON.stringify(value).includes(token));
  valid(record(value) && record(value.updater) && typeof value.updater.configured === 'boolean'
    && typeof value.updater.available === 'boolean' && record(value.rollback)
    && typeof value.rollback.available === 'boolean');
  const result = {
    current: projectBuild(value.current),
    updater: { configured: value.updater.configured, available: value.updater.available },
    rollback: { available: value.rollback.available },
  };
  if (!result.updater.configured || !result.updater.available) result.updater.reason = 'Updater is not ready.';
  if (value.rollback.available) {
    valid(stableVersion(value.rollback.version));
    result.rollback.version = value.rollback.version;
  } else result.rollback.reason = 'No compatible rollback is currently available.';
  if (value.release !== undefined) {
    result.release = projectBuild(value.release);
    if (value.release.publishedAt !== undefined) {
      valid(timestamp(value.release.publishedAt));
      result.release.publishedAt = value.release.publishedAt;
    }
  }
  if (value.operation !== undefined) result.operation = projectOperation(value.operation);
  return result;
}
function ready(status) {
  return status.updater.configured && status.updater.available;
}
function failed(status) {
  const op = status.operation;
  return !ready(status) || !!op && (['failed', 'interrupted'].includes(op.phase) || op.recoveryRequired || op.error !== undefined);
}
function canSelectUpdateTarget(status) {
  const op = status.operation;
  // Historical failure is still reported, but a fresh explicit attempt is safe
  // when the updater is idle and affirmatively says recovery is not required.
  return ready(status) && (!op || (op.active === false && op.recoveryRequired === false));
}
function logsText(status) {
  const op = status.operation;
  if (!op) return 'No updater operation has been recorded.\n';
  const lines = op.logs.map(log => `${log.at} ${log.level} [${log.phase || 'progress'}] ${log.message}`);
  if (op.logs.at(-1)?.phase !== op.phase) lines.push(`${op.updatedAt} [${op.phase}] ${phases[op.phase]}`);
  return lines.join('\n') + '\n';
}

// The injected transport has node:http.request's signature. It receives only
// fixed routes; no environment, CLI URL, redirects, proxy, or retries are used.
function exchange(command, version, token, timeoutMs, io) {
  return new Promise((resolve, reject) => {
    const path = command === 'logs' ? 'status' : command;
    const serialized = path === 'status' ? undefined : JSON.stringify(version === undefined ? {} : { version });
    let req, res, done = false, timer;
    const expiresAt = io.now() + timeoutMs;
    const stop = () => {
      try { res?.destroy(); } catch { /* Never surface transport exceptions. */ }
      try { req?.destroy(); } catch { /* Never surface transport exceptions. */ }
    };
    const fail = () => {
      if (done) return;
      done = true;
      io.clearTimeout(timer);
      reject(new Error('Updater exchange failed'));
      stop();
    };
    timer = io.setTimeout(fail, timeoutMs);
    try {
      req = io.request(new URL(`/v1/${path}`, ORIGIN), {
        method: path === 'status' ? 'GET' : 'POST', agent: false, maxHeaderSize: 8192,
        headers: {
          Authorization: 'Bearer ' + token, Accept: 'application/json',
          ...(serialized === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(serialized) }),
        },
      }, response => {
        res = response;
        res.on('error', fail);
        res.on('aborted', fail);
        res.on('close', () => { if (!done) fail(); });
        if (done) { stop(); return; }
        if (JSON.stringify([res.headers, res.rawHeaders]).includes(token)) { fail(); return; }
        const expectedStatus = ['upgrade', 'rollback'].includes(path) ? 202 : 200;
        const contentType = res.headers['content-type'];
        if (io.now() >= expiresAt || res.statusCode !== expectedStatus || typeof contentType !== 'string'
            || !/^application\/json(?:;|$)/i.test(contentType)
            || (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) { fail(); return; }
        const length = res.headers['content-length'];
        if (length !== undefined && (typeof length !== 'string' || !/^[0-9]+$/.test(length) || Number(length) > MAX_RESPONSE_BYTES)) { fail(); return; }
        const chunks = [];
        let size = 0;
        res.on('data', chunk => {
          if (done) return;
          try {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += buffer.length;
            if (size > MAX_RESPONSE_BYTES || io.now() >= expiresAt) { fail(); return; }
            chunks.push(buffer);
          } catch { fail(); }
        });
        res.on('end', () => {
          if (done) return;
          try {
            valid(io.now() < expiresAt && res.complete !== false && (length === undefined || Number(length) === size));
            const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
            valid(!raw.includes(token));
            const result = projectStatus(JSON.parse(raw), token);
            valid(io.now() < expiresAt);
            done = true;
            io.clearTimeout(timer);
            resolve(result);
          } catch { fail(); }
        });
      });
      req.on('error', fail);
      req.on('close', () => { if (!res && !done) fail(); });
      if (done) stop();
      else req.end(serialized);
    } catch { fail(); }
  });
}

/**
 * Importing is inert. runCli(argv, dependencies) writes safe output and returns
 * 0 success, 1 failure/uncertainty, 2 usage, or 3 no newer check --target version.
 * Inject readFile, request, stdout/stderr, now, setTimeout and clearTimeout for
 * offline execution. waitMs/pollIntervalMs are test/embedding-only bounded knobs,
 * never CLI options. The controller must confirm before invoking a mutation.
 */
async function runCli(argv, dependencies = {}) {
  const io = {
    request: http.request, readFile, stdout: process.stdout, stderr: process.stderr,
    now: () => performance.now(), setTimeout, clearTimeout, ...dependencies,
  };
  const args = parseArgs(argv);
  if (!args) { io.stderr.write(USAGE); return 2; }
  if (args.command === 'help') { io.stdout.write(USAGE); return 0; }
  let attempted = false;
  const json = value => io.stdout.write(JSON.stringify(value, null, 2) + '\n');
  try {
    const file = await io.readFile(TOKEN_FILE, 'utf8');
    valid(typeof file === 'string' && Buffer.byteLength(file) <= 4096);
    const token = file.trim();
    valid(token.length >= 64 && token.length <= 128 && /^[a-f0-9]+$/.test(token));
    const query = (command, version, timeout = command === 'check' ? 65000 : 10000) => exchange(command, version, token, timeout, io);
    if (args.version === undefined) {
      const result = await query(args.command);
      if (args.target === 'rollback') {
        // Recovery-required is precisely when compatible rollback may be needed.
        valid(ready(result) && !result.operation?.active && result.rollback.available);
        io.stdout.write(result.rollback.version + '\n');
        return 0;
      }
      if (args.target) {
        valid(canSelectUpdateTarget(result) && result.release);
        if (!newer(result.release.version, result.current.version)) {
          io.stderr.write('No newer stable release is available.\n');
          return 3;
        }
        io.stdout.write(result.release.version + '\n');
        return 0;
      }
      if (args.command === 'check') valid(result.release);
      if (args.command === 'logs') io.stdout.write(logsText(result));
      else json(result);
      if (failed(result)) { io.stderr.write(FAILURE); return 1; }
      return 0;
    }
    const wait = Math.min(io.waitMs ?? WAIT_MS, WAIT_MS);
    const interval = Math.min(io.pollIntervalMs ?? POLL_MS, POLL_MS);
    valid(Number.isFinite(wait) && wait > 0 && Number.isFinite(interval) && interval > 0);
    const deadline = io.now() + wait;
    const remaining = () => {
      const time = deadline - io.now();
      valid(time > 0);
      return time;
    };
    attempted = true;
    let result = await query(args.command, args.version, Math.min(10000, remaining()));
    const identity = result.operation;
    valid(identity && identity.kind === args.command && identity.targetVersion === args.version);
    // The API exposes its current operation through GET /v1/status, not an ID
    // route. Never adopt a later operation, even if it targets the same version.
    for (;;) {
      remaining();
      const op = result.operation;
      valid(ready(result) && op && op.id === identity.id && op.kind === args.command
        && op.targetVersion === args.version && op.startedAt === identity.startedAt);
      if (terminal(op.phase)) {
        if (op.phase === 'completed') valid(result.current.version === args.version);
        json(result);
        if (failed(result)) { io.stderr.write(FAILURE); return 1; }
        return 0;
      }
      await new Promise(resolve => io.setTimeout(resolve, Math.min(interval, remaining())));
      result = await query('status', undefined, Math.min(10000, remaining()));
    }
  } catch {
    io.stderr.write(attempted ? UNCERTAIN : UNAVAILABLE);
    return 1;
  }
}

if (require.main === module) {
  runCli(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(() => {
    process.stderr.write(UNAVAILABLE);
    process.exitCode = 1;
  });
}
module.exports = { runCli };
