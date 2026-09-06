'use strict';

// Fresh-clone, local-only configuration bootstrap. Never loads dotenv, runs npm,
// starts a service, or creates/migrates/seeds a database. Importing is inert.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ERROR_MESSAGES = Object.freeze({
  LOCAL_INIT_ROOT: 'Expected the canonical absolute root of this repository, with matching packages and starter.',
  LOCAL_INIT_UNSAFE_PATH: 'Refusing an unsafe, linked, replaced, or non-regular filesystem path.',
  LOCAL_INIT_EXISTS: 'Fresh clone required: a local directory or configuration target already exists. Nothing will be overwritten.',
  LOCAL_INIT_IO: 'Local initialization failed. Any incomplete private artifacts are retained; inspect them manually, do not force or retry over them.',
  LOCAL_INIT_ARGS: 'No arguments are accepted. The CLI root is fixed to the repository containing this script.',
});

class LocalInitializationError extends Error {
  constructor(code) {
    super(ERROR_MESSAGES[code]);
    this.name = 'LocalInitializationError';
    this.code = code;
  }
}

function refuse(code) {
  throw new LocalInitializationError(code);
}

function samePath(left, right) {
  // Do not resolve here: doing so would hide dot-segment or alias inputs.
  const compare = value => process.platform === 'win32'
    ? value.replace(/\//g, '\\').toLowerCase() : value;
  return compare(left) === compare(right);
}

function validateRootInput(root) {
  if (typeof root !== 'string' || !root || /[\x00-\x1f\x7f"]/.test(root)
      || !path.isAbsolute(root) || !samePath(root, path.resolve(root))) {
    refuse('LOCAL_INIT_ROOT');
  }
  if (process.platform === 'win32') {
    // No UNC/device namespace, drive-relative path, ADS, or Win32 aliases. This
    // initializer is for a local disk, not a network filesystem's O_EXCL semantics.
    if (!/^[a-z]:[\\/]/i.test(root)) refuse('LOCAL_INIT_ROOT');
    const segments = root.slice(3).split(/[\\/]/);
    if (segments.some(segment => /[<>:"|?*]|[. ]$/.test(segment)
        || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment))) {
      refuse('LOCAL_INIT_ROOT');
    }
  } else if (root.includes('\\') || root.startsWith('//')) {
    // Backslashes would be reinterpreted by the existing starter's DB URL rule.
    refuse('LOCAL_INIT_ROOT');
  }
  return path.resolve(root);
}

function statOrMissing(filename) {
  return fs.lstatSync(filename, { throwIfNoEntry: false });
}

function sameIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function directoryGuard() {
  const pinned = new Map();
  return function check(directory, allowMissing = false) {
    const anchor = path.parse(directory).root;
    let current = anchor;
    const components = ['', ...directory.slice(anchor.length).split(path.sep).filter(Boolean)];
    for (const component of components) {
      if (component) current = path.join(current, component);
      const stat = statOrMissing(current);
      if (!stat) {
        if (allowMissing && !pinned.has(current)) return;
        refuse('LOCAL_INIT_ROOT');
      }
      if (stat.isSymbolicLink() || !stat.isDirectory()
          || !samePath(fs.realpathSync(current), current)) {
        refuse('LOCAL_INIT_UNSAFE_PATH');
      }
      const previous = pinned.get(current);
      if (previous && !sameIdentity(previous, stat)) refuse('LOCAL_INIT_UNSAFE_PATH');
      pinned.set(current, stat);
    }
  };
}

function regularFile(filename) {
  const stat = statOrMissing(filename);
  if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1
      || !samePath(fs.realpathSync(filename), filename)) {
    refuse('LOCAL_INIT_UNSAFE_PATH');
  }
  return stat;
}

function checkPackage(root, name, checkDirectory) {
  const directory = path.join(root, name);
  checkDirectory(directory);
  const filename = path.join(directory, 'package.json');
  const stat = regularFile(filename);
  // Only public package identity is read. Never inspect an existing .env,
  // manifest, npm config, or database, even when reporting a refusal.
  const fd = fs.openSync(filename, 'r');
  try {
    if (!sameIdentity(stat, fs.fstatSync(fd))) refuse('LOCAL_INIT_UNSAFE_PATH');
    let metadata;
    try { metadata = JSON.parse(fs.readFileSync(fd, 'utf8')); }
    catch { refuse('LOCAL_INIT_ROOT'); }
    if (metadata?.name !== `ai-drawing-platform-${name}`) refuse('LOCAL_INIT_ROOT');
  } finally {
    fs.closeSync(fd);
  }
}

function containedPath(root, relative) {
  const filename = path.join(root, relative);
  const within = path.relative(root, filename);
  if (!within || within === '..' || within.startsWith(`..${path.sep}`) || path.isAbsolute(within)) {
    refuse('LOCAL_INIT_ROOT');
  }
  return filename;
}

function serializeEnvironment(values) {
  // Root validation excludes quotes, control characters and literal POSIX
  // backslashes. Quoting preserves spaces, # and apostrophes in clone paths.
  return '# Generated local development configuration. Do not commit or share.\n'
    + Object.entries(values).map(([key, value]) => `${key}=${JSON.stringify(String(value))}`).join('\n') + '\n';
}

/**
 * Synchronous, explicitly rooted and import-safe test seam. The only argument is
 * a canonical absolute clone root; there are deliberately no force, secret,
 * path, port, process.env, or cwd overrides. Returns secret-free paths/metadata.
 *
 * Before any writes: validate public package identities and the starter, reject
 * linked/aliased ancestors, existing env targets and ANY existing .local, and
 * validate existing package .npmrc files without reading or changing them.
 *
 * .local is an exclusive mkdir reservation, so concurrent cooperating callers
 * cannot interleave. Every file uses wx/0600; new directories request 0700.
 * The completion manifest is written last. Errors/crashes retain partial new
 * artifacts, never roll back/delete another writer's files, and block retries.
 *
 * This is not a multi-file filesystem transaction. Run in a trusted, quiescent
 * local clone: Node does not offer a portable directory-handle-relative no-follow
 * transaction against hostile parent swaps. Checks are repeated before writes.
 * POSIX modes are requested, not a Windows ACL guarantee; keep the clone under a
 * private user-owned directory and review inherited Windows access permissions.
 */
function initializeLocalEnvironment(root) {
  try {
    root = validateRootInput(root);
    const checkDirectory = directoryGuard();
    checkDirectory(root);
    root = fs.realpathSync(root);
    for (const name of ['backend', 'frontend']) checkPackage(root, name, checkDirectory);
    checkDirectory(path.join(root, 'scripts'));
    regularFile(path.join(root, 'scripts/local-dev-service.cjs'));

    const paths = Object.fromEntries(Object.entries({
      backendEnv: 'backend/.env',
      frontendEnv: 'frontend/.env.local',
      local: '.local',
      data: '.local/data',
      database: '.local/data/local-dev.db',
      uploads: '.local/uploads',
      videos: '.local/videos',
      logs: '.local/logs',
      manifest: '.local/environment-created.json',
    }).map(([key, relative]) => [key, containedPath(root, relative)]));

    // The stricter .local absence rule also protects other DB names, SQLite
    // sidecars, old uploads/logs, and interrupted initializations without reads.
    function checkFresh() {
      for (const filename of [paths.backendEnv, paths.frontendEnv, paths.local,
        paths.database, paths.manifest]) {
        checkDirectory(path.dirname(filename), true);
        if (statOrMissing(filename)) refuse('LOCAL_INIT_EXISTS');
      }
    }
    checkFresh();
    const npmrc = { created: [], preserved: [] };
    for (const name of ['backend', 'frontend']) {
      const filename = containedPath(root, `${name}/.npmrc`);
      checkDirectory(path.dirname(filename));
      if (statOrMissing(filename)) {
        regularFile(filename);
        npmrc.preserved.push(filename);
      } else npmrc.created.push(filename);
    }

    const portable = filename => filename.replace(/\\/g, '/');
    const adminUsername = 'local-admin';
    // Independent draws, before reserving/writing anything. No secret is logged
    // or returned, and no entropy/configuration is taken from ambient env vars.
    const backend = serializeEnvironment({
      NODE_ENV: 'development', BACKEND_HOST: '127.0.0.1', PORT: 3001, FRONTEND_PORT: 5173,
      DATABASE_URL: `file:${portable(paths.database)}`,
      JWT_SECRET: crypto.randomBytes(32).toString('hex'),
      API_CONFIG_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
      ADMIN_USERNAME: adminUsername, ADMIN_PASSWORD: crypto.randomBytes(32).toString('hex'),
      JWT_EXPIRES_IN: '7d', TRUST_PROXY: 'loopback',
      CORS_ORIGINS: 'http://127.0.0.1:5173,http://localhost:5173',
      PUBLIC_APP_URL: 'http://127.0.0.1:5173',
      UPLOAD_DIR: portable(paths.uploads), VIDEO_UPLOAD_DIR: portable(paths.videos),
      LOG_DIR: portable(paths.logs), LOG_TO_FILES: 'true',
    });
    const frontend = serializeEnvironment({
      VITE_HOST: '127.0.0.1', FRONTEND_PORT: 5173, BACKEND_PORT: 3001,
      VITE_ALLOWED_HOSTS: '127.0.0.1,localhost',
    });
    const manifest = JSON.stringify({
      schemaVersion: 1, root, database: paths.database, databaseInitialized: false,
      adminUsername, createdAt: new Date().toISOString(),
    }, null, 2) + '\n';

    checkFresh();
    function makeDirectory(directory) {
      checkDirectory(path.dirname(directory));
      fs.mkdirSync(directory, { mode: 0o700 }); // Not recursive, not reusable.
      checkDirectory(directory);
    }
    makeDirectory(paths.local); // Atomic reservation; an EEXIST loser stops here.
    for (const directory of [paths.data, paths.uploads, paths.videos, paths.logs]) makeDirectory(directory);

    function writeExclusive(filename, content) {
      checkDirectory(path.dirname(filename));
      const fd = fs.openSync(filename, 'wx', 0o600);
      try {
        checkDirectory(path.dirname(filename));
        if (!sameIdentity(regularFile(filename), fs.fstatSync(fd))) refuse('LOCAL_INIT_UNSAFE_PATH');
        fs.writeFileSync(fd, content, { encoding: 'utf8' });
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    }
    writeExclusive(paths.backendEnv, backend);
    writeExclusive(paths.frontendEnv, frontend);
    for (const filename of npmrc.created) writeExclusive(filename, 'ignore-scripts=true\n');
    writeExclusive(paths.manifest, manifest);

    return {
      root, adminUsername, database: paths.database, databaseInitialized: false, paths, npmrc,
      nextSteps: [
        'Keep backend/.env private; obtain ADMIN_PASSWORD there without printing or sharing it. Review inherited Windows directory permissions.',
        'Review any preserved package .npmrc yourself; it was not read or changed. Install separately with npm --prefix backend ci --ignore-scripts and npm --prefix frontend ci --ignore-scripts.',
        'Review required dependency lifecycle steps separately. No dependency installation or lifecycle scripts were run.',
        'Database not initialized: separately review an isolated create/migrate/seed step targeting ONLY the reported new local-dev.db; never reset or reuse an existing database.',
        'Only after that separate database step, run node scripts/local-dev-service.cjs backend and node scripts/local-dev-service.cjs frontend in separate terminals from this root.',
      ],
    };
  } catch (error) {
    if (error instanceof LocalInitializationError) throw error;
    // Do not emit arbitrary fs/crypto errors (or causes/stacks containing their
    // messages), config contents, credentials, or inherited environment values.
    if (error?.code === 'EEXIST') refuse('LOCAL_INIT_EXISTS');
    refuse('LOCAL_INIT_IO');
  }
}

module.exports = { initializeLocalEnvironment };

if (require.main === module) {
  try {
    if (process.argv.length !== 2) refuse('LOCAL_INIT_ARGS');
    const result = initializeLocalEnvironment(path.resolve(__dirname, '..'));
    console.log('Local configuration created; database not initialized.');
    console.log(`Repository: ${result.root}`);
    for (const filename of [result.paths.backendEnv, result.paths.frontendEnv, result.paths.manifest]) {
      console.log(`Configuration: ${filename}`);
    }
    console.log(`New database target (not created): ${result.database}`);
    console.log(`Local admin username: ${result.adminUsername}`);
    for (const filename of result.npmrc.created) console.log(`Created npm config: ${filename}`);
    for (const filename of result.npmrc.preserved) console.log(`Preserved npm config (review required): ${filename}`);
    console.log('Next steps:');
    result.nextSteps.forEach((step, index) => console.log(`${index + 1}. ${step}`));
  } catch (error) {
    const code = error instanceof LocalInitializationError ? error.code : 'LOCAL_INIT_IO';
    console.error(`${code}: ${ERROR_MESSAGES[code]}`);
    process.exitCode = 1;
  }
}
