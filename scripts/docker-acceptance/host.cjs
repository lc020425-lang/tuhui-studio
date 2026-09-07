'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const {
  snapshotSource,
  safeNamespace
} = require('./safety.cjs');
const root = path.resolve(__dirname, '../..');
function environment(run) {
  if (!['npipe:////./pipe/dockerDesktopLinuxEngine', 'unix:///var/run/docker.sock'].includes(run.endpoint)) throw Error('Refused nonlocal Docker endpoint');
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE']) if (process.env[key]) env[key] = process.env[key];
  return {
    ...env,
    DOCKER_HOST: run.endpoint,
    DOCKER_CONFIG: path.join(run.directory, 'docker-config'),
    BUILDX_NO_DEFAULT_ATTESTATIONS: '1'
  };
}
function docker(run, args, {
  timeout = 120000,
  log,
  input,
  combineOutput = false
} = {}) {
  let fd;
  let r;
  try {
    if (log) fd = fs.openSync(path.join(run.directory, log), 'w', 0o600);
    r = cp.spawnSync('docker', args, {
      env: environment(run),
      encoding: 'utf8',
      timeout,
      maxBuffer: 64 * 1024 * 1024,
      input,
      ...(fd !== undefined ? {
        stdio: ['pipe', fd, fd]
      } : {})
    });
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  if (r.status !== 0 || r.error) {
    const error = new Error('Acceptance Docker command failed: ' + args[0] + (log ? ' (see ' + log + ')' : ''));
    error.code = 'ACCEPTANCE_DOCKER_FAILURE';
    throw error;
  }
  return (combineOutput ? (r.stdout || '') + (r.stderr || '') : r.stdout || '').trim();
}
function loadRun(file) {
  const absolute = path.resolve(file),
    relative = path.relative(root, absolute).replace(/\\/g, '/');
  if (!/^\.local\/docker-acceptance\/(aip-accept-\d{8}-[a-f0-9]{12})\/run\.json$/.test(relative)) throw Error('Invalid acceptance receipt path');
  const run = JSON.parse(fs.readFileSync(absolute, 'utf8'));
  safeNamespace(run.id);
  if (path.basename(path.dirname(absolute)) !== run.id || fs.realpathSync(run.directory).toLowerCase() !== path.dirname(fs.realpathSync(absolute)).toLowerCase()) throw Error('Invalid acceptance receipt location');
  environment(run);
  return run;
}
function saveRun(run) {
  fs.writeFileSync(path.join(run.directory, 'run.json'), JSON.stringify(run, null, 2));
}
function prepare() {
  const id = 'aip-accept-' + new Date().toISOString().slice(0, 10).replaceAll('-', '') + '-' + crypto.randomBytes(6).toString('hex');
  safeNamespace(id);
  const directory = path.join(root, '.local/docker-acceptance', id);
  fs.mkdirSync(directory, {
    recursive: true
  });
  fs.mkdirSync(path.join(directory, 'docker-config'));
  const pluginDirs = [];
  if (process.platform === 'win32') {
    const exe = cp.execFileSync('where.exe', ['docker.exe'], {
      encoding: 'utf8'
    }).trim().split(/\r?\n/)[0];
    const plugins = path.resolve(path.dirname(exe), '../cli-plugins');
    if (fs.existsSync(path.join(plugins, 'docker-buildx.exe'))) pluginDirs.push(plugins);
  }
  fs.writeFileSync(path.join(directory, 'docker-config/config.json'), JSON.stringify({
    cliPluginsExtraDirs: pluginDirs
  }));
  const context = cp.execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {
    encoding: 'utf8',
    timeout: 10000
  }).trim();
  if (!['npipe:////./pipe/dockerDesktopLinuxEngine', 'unix:///var/run/docker.sock'].includes(context)) throw Error('Acceptance requires the verified local Linux engine, not a remote/default unknown daemon');
  const run = {
    id,
    directory,
    endpoint: context,
    fixtureRevision: '0'.repeat(40),
    builtAt: new Date().toISOString(),
    localImagePrefix: id,
    createdAt: new Date().toISOString(),
    steps: []
  };
  const info = JSON.parse(docker(run, ['version', '--format', '{{json .Server}}']));
  if (info.Os !== 'linux' || info.Arch !== 'amd64') throw Error('Current acceptance build targets linux/amd64');
  run.engine = {
    version: info.Version,
    os: info.Os,
    arch: info.Arch
  };
  const ids = docker(run, ['ps', '-aq', '--no-trunc']).split(/\s+/).filter(Boolean);
  run.baseline = ids.map(id => JSON.parse(docker(run, ['inspect', '--format', '{"Id":{{json .Id}},"Name":{{json .Name}},"Image":{{json .Image}},"State":{{json .State.Status}},"StartedAt":{{json .State.StartedAt}},"FinishedAt":{{json .State.FinishedAt}}}', id])));
  const candidates = cp.execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: root,
    encoding: 'utf8'
  }).split('\0').filter(Boolean);
  const snapshot = snapshotSource(root, path.join(directory, 'context'), candidates);
  fs.writeFileSync(path.join(directory, 'source-snapshot.json'), JSON.stringify(snapshot, null, 2));
  run.snapshotDigest = snapshot.digest;
  saveRun(run);
  return run;
}
if (require.main === module) {
  try {
    const run = prepare();
    console.log('Acceptance receipt:', path.join(run.directory, 'run.json'));
    console.log('Original containers recorded:', run.baseline.length);
    console.log('Source snapshot created without real environment or database files.');
  } catch {
    console.error('Acceptance preflight refused or failed; no existing resources were modified.');
    process.exitCode = 1;
  }
}
module.exports = {
  root,
  environment,
  docker,
  loadRun,
  saveRun,
  prepare
};
