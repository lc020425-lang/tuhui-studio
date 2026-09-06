'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');

const initializerPath = path.resolve(__dirname, '../init-local.cjs');
const starterPath = path.resolve(__dirname, '../local-dev-service.cjs');
// Retained intentionally: no cleanup, real checkout config, database, or service access.
const fixtureParent = fs.mkdtempSync(path.join(os.tmpdir(), 'init-local-tests-'));
console.log(`Retained initializer fixtures: ${fixtureParent}`);

function assertFixture(filename) {
  const relative = path.relative(fixtureParent, path.resolve(filename));
  assert.ok(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative), 'test access must stay in newly created fixtures');
}

function fixture(label = 'fresh') {
  const root = fs.mkdtempSync(path.join(fixtureParent, `${label}-`));
  for (const name of ['backend', 'frontend', 'scripts']) {
    fs.mkdirSync(path.join(root, name));
  }
  for (const name of ['backend', 'frontend']) {
    put(root, `${name}/package.json`, JSON.stringify({ name: `ai-drawing-platform-${name}` }));
  }
  put(root, 'scripts/local-dev-service.cjs', fs.readFileSync(starterPath));
  return root;
}

function put(root, relative, content = 'fixture sentinel\n') {
  const filename = path.join(root, relative);
  assertFixture(filename);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, content, { flag: 'wx', mode: 0o600 });
  return filename;
}

function initialize(root) {
  assertFixture(root);
  // A missing implementation is an assertion failure in the initial RED run.
  const api = fs.existsSync(initializerPath) ? require(initializerPath) : {};
  assert.equal(typeof api.initializeLocalEnvironment, 'function', 'initializer seam is required');
  return api.initializeLocalEnvironment(root);
}

function tree(root) {
  assertFixture(root);
  const result = {};
  function visit(directory) {
    for (const entry of fs.readdirSync(directory)) {
      const filename = path.join(directory, entry);
      const stat = fs.lstatSync(filename);
      const relative = path.relative(root, filename);
      if (stat.isSymbolicLink()) result[relative] = 'link';
      else if (stat.isDirectory()) { result[relative] = 'directory'; visit(filename); }
      else result[relative] = crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
    }
  }
  visit(root);
  return result;
}

function read(root, relative) {
  const filename = path.join(root, relative);
  assertFixture(filename);
  return fs.readFileSync(filename, 'utf8');
}

function parseEnvironment(text) {
  const result = {};
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    const match = /^([A-Z_]+)=(.*)$/.exec(line);
    assert.ok(Boolean(match), 'generated env must contain only assignments');
    let value = match[2];
    if (value.startsWith('"')) {
      assert.ok(value.endsWith('"'), 'quoted value must terminate');
      value = value.slice(1, -1).replace(/\\n/g, '\n').replace(/\\r/g, '\r');
    } else value = value.split('#')[0].trim();
    result[match[1]] = value;
  }
  return result;
}

function rejectUnchanged(root, input = root) {
  const before = tree(root);
  assert.throws(() => initialize(input), error => /^LOCAL_INIT_/.test(error.code || ''));
  assert.deepEqual(tree(root), before, 'refusal must precede every write');
}

function copyCli(root) {
  assert.ok(fs.existsSync(initializerPath), 'initializer CLI is required');
  return put(root, 'scripts/init-local.cjs', fs.readFileSync(initializerPath));
}

function childEnvironment(extra = {}) {
  const result = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP']) {
    if (process.env[key]) result[key] = process.env[key];
  }
  return { ...result, ...extra };
}

function cli(root, args = [], options = {}) {
  assertFixture(root);
  return spawnSync(process.execPath, [path.join(root, 'scripts/init-local.cjs'), ...args], {
    cwd: root, env: childEnvironment(), encoding: 'utf8', windowsHide: true, timeout: 15000,
    ...options,
  });
}

test('creates only local configuration, never a database, with starter-compatible paths', () => {
  const root = fixture("space # and ' quote");
  const result = initialize(root);
  const backend = parseEnvironment(read(root, 'backend/.env'));
  const frontend = parseEnvironment(read(root, 'frontend/.env.local'));
  const manifest = JSON.parse(read(root, '.local/environment-created.json'));
  const database = path.join(root, '.local/data/local-dev.db');
  assert.equal(result.root, fs.realpathSync(root));
  assert.equal(result.adminUsername, 'local-admin');
  assert.equal(result.database, database);
  assert.equal(manifest.root, result.root);
  assert.equal(manifest.database, database);
  assert.equal(manifest.adminUsername, backend.ADMIN_USERNAME);
  assert.equal(manifest.databaseInitialized, false);
  assert.ok(Number.isFinite(Date.parse(manifest.createdAt)));
  assert.equal(backend.DATABASE_URL, `file:${database.replace(/\\/g, '/')}`);
  assert.equal(backend.NODE_ENV, 'development');
  assert.equal(backend.BACKEND_HOST, '127.0.0.1');
  assert.equal(backend.PORT, '3001');
  assert.equal(backend.FRONTEND_PORT, '5173');
  assert.equal(backend.TRUST_PROXY, 'loopback');
  assert.equal(backend.CORS_ORIGINS, 'http://127.0.0.1:5173,http://localhost:5173');
  assert.equal(backend.PUBLIC_APP_URL, 'http://127.0.0.1:5173');
  assert.equal(frontend.VITE_HOST, '127.0.0.1');
  assert.equal(frontend.FRONTEND_PORT, '5173');
  assert.equal(frontend.BACKEND_PORT, '3001');
  assert.equal(frontend.VITE_ALLOWED_HOSTS, '127.0.0.1,localhost');
  for (const [key, relative] of Object.entries({
    UPLOAD_DIR: '.local/uploads', VIDEO_UPLOAD_DIR: '.local/videos', LOG_DIR: '.local/logs',
  })) {
    assert.equal(backend[key], path.join(root, relative).replace(/\\/g, '/'));
    assert.ok(fs.statSync(path.join(root, relative)).isDirectory());
  }
  assert.equal(backend.LOG_TO_FILES, 'true');
  assert.equal(fs.existsSync(database), false);
  assert.deepEqual(fs.readdirSync(path.join(root, '.local/data')), []);
  for (const name of ['backend', 'frontend']) {
    assert.equal(read(root, `${name}/.npmrc`), 'ignore-scripts=true\n');
  }
  const artifacts = Object.keys(tree(root)).filter(name => ![
    'backend', 'frontend', 'scripts', 'backend/package.json', 'frontend/package.json',
    'scripts/local-dev-service.cjs',
  ].includes(name.replace(/\\/g, '/'))).map(name => name.replace(/\\/g, '/')).sort();
  assert.deepEqual(artifacts, [
    '.local', '.local/data', '.local/environment-created.json', '.local/logs',
    '.local/uploads', '.local/videos', 'backend/.env', 'backend/.npmrc',
    'frontend/.env.local', 'frontend/.npmrc',
  ].sort());
});

test('generates independent strong secrets without returning them or putting them in public artifacts', () => {
  const secrets = [];
  for (let i = 0; i < 2; i++) {
    const root = fixture('random');
    const result = initialize(root);
    const backend = parseEnvironment(read(root, 'backend/.env'));
    const publicText = JSON.stringify(result) + read(root, 'frontend/.env.local')
      + read(root, '.local/environment-created.json');
    for (const key of ['JWT_SECRET', 'API_CONFIG_ENCRYPTION_KEY', 'ADMIN_PASSWORD']) {
      const value = backend[key];
      assert.ok(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'secret needs 256 random bits');
      assert.ok(!publicText.includes(value), 'secret must stay in the private backend env');
      secrets.push(value);
    }
    assert.ok(Buffer.byteLength(backend.ADMIN_PASSWORD) <= 72, 'password must fit bcrypt');
  }
  assert.equal(new Set(secrets).size, 6, 'secrets must be independent within and across clones');
});

for (const target of ['backend/.env', 'frontend/.env.local', '.local/environment-created.json',
  '.local/data/local-dev.db', '.local/data/local-dev.db-wal', '.local/data/old-development.db']) {
  test(`refuses existing ${target} before changing any file or directory`, () => {
    const root = fixture('occupied');
    put(root, target);
    rejectUnchanged(root);
  });
}

test('refuses even an empty existing .local reservation', () => {
  const root = fixture('reservation');
  fs.mkdirSync(path.join(root, '.local'));
  rejectUnchanged(root);
});

test('a second initialization refuses without partial overwrite or secret rotation', () => {
  const root = fixture('repeat');
  initialize(root);
  rejectUnchanged(root);
});

test('preserves existing npm config unread and only creates missing package config', t => {
  const root = fixture('npmrc');
  const config = put(root, 'backend/.npmrc', 'ignore-scripts=false\n# fixture-only sentinel\n');
  const originalRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', function (filename, ...args) {
    assert.ok(filename !== config, 'existing npm config must not be read');
    return originalRead.call(this, filename, ...args);
  });
  const result = initialize(root);
  assert.equal(originalRead(config, 'utf8'), 'ignore-scripts=false\n# fixture-only sentinel\n');
  assert.equal(read(root, 'frontend/.npmrc'), 'ignore-scripts=true\n');
  assert.deepEqual(result.npmrc, { created: [path.join(root, 'frontend/.npmrc')], preserved: [config] });
});

for (const name of ['backend', 'frontend']) {
  test(`refuses a mismatched ${name} package root`, () => {
    const root = fixture('wrong-package');
    fs.writeFileSync(path.join(root, name, 'package.json'), '{"name":"different-project"}');
    rejectUnchanged(root);
  });
}

test('rejects noncanonical, nested and missing roots with no writes', () => {
  const root = fixture('roots');
  rejectUnchanged(root, `${root}${path.sep}..${path.sep}${path.basename(root)}`);
  rejectUnchanged(root, path.join(root, 'backend'));
  rejectUnchanged(root, path.join(root, 'missing'));
  const api = require(initializerPath);
  for (const invalid of [undefined, '', '.', 123, 'C:relative', '\\\\server\\share', `${root}\nINJECT=value`]) {
    const before = tree(root);
    assert.throws(() => api.initializeLocalEnvironment(invalid), error => error.code === 'LOCAL_INIT_ROOT');
    assert.deepEqual(tree(root), before);
  }
});

for (const target of ['backend', 'frontend', 'scripts', '.local', '.local/data']) {
  test(`rejects junction/symlink parent ${target} without following or writing through it`, () => {
    // Build the link-bearing root from scratch: no deleting or moving any fixture directories.
    const root = fs.mkdtempSync(path.join(fixtureParent, 'linked-parent-'));
    const outside = fs.mkdtempSync(path.join(fixtureParent, 'link-destination-'));
    const top = target.split('/')[0];
    for (const name of ['backend', 'frontend', 'scripts']) {
      if (name === top) continue;
      fs.mkdirSync(path.join(root, name));
    }
    const link = path.join(root, target);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    for (const name of ['backend', 'frontend']) {
      put(root, `${name}/package.json`, JSON.stringify({ name: `ai-drawing-platform-${name}` }));
    }
    put(root, 'scripts/local-dev-service.cjs', '// fixture starter');
    const outsideBefore = tree(outside);
    rejectUnchanged(root);
    assert.deepEqual(tree(outside), outsideBefore);
  });
}

test('rejects root and ancestor junctions even when they point to a valid fixture', () => {
  const root = fixture('real-root');
  const alias = path.join(fixtureParent, 'root-alias');
  fs.symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const before = tree(root);
  assert.throws(() => initialize(alias), error => /^LOCAL_INIT_/.test(error.code || ''));
  const ancestorAlias = path.join(fixtureParent, 'ancestor-alias');
  const container = fs.mkdtempSync(path.join(fixtureParent, 'container-'));
  fs.symlinkSync(container, ancestorAlias, process.platform === 'win32' ? 'junction' : 'dir');
  const nested = path.join(container, 'clone');
  fs.mkdirSync(nested);
  assert.throws(() => initialize(path.join(ancestorAlias, 'clone')), error => /^LOCAL_INIT_/.test(error.code || ''));
  assert.deepEqual(tree(root), before);
  assert.deepEqual(tree(nested), {});
});

for (const target of ['backend/.env', 'frontend/.env.local', 'backend/.npmrc', 'frontend/.npmrc']) {
  test(`refuses non-regular target ${target} before writing`, () => {
    const root = fixture('nonregular');
    fs.mkdirSync(path.join(root, target));
    rejectUnchanged(root);
  });
}

test('requests exclusive private files and private directories, and verifies supported mode bits', t => {
  const root = fixture('permissions');
  const opened = [];
  const directories = [];
  const originalOpen = fs.openSync;
  const originalMkdir = fs.mkdirSync;
  t.mock.method(fs, 'openSync', function (filename, flags, mode) {
    if (String(flags).includes('w')) opened.push({ filename, flags, mode });
    return originalOpen.call(this, filename, flags, mode);
  });
  t.mock.method(fs, 'mkdirSync', function (filename, options) {
    directories.push({ filename, options });
    return originalMkdir.call(this, filename, options);
  });
  initialize(root);
  assert.equal(opened.length, 5);
  for (const entry of opened) {
    assert.equal(entry.flags, 'wx');
    assert.equal(entry.mode, 0o600);
    if (process.platform !== 'win32') assert.equal(fs.statSync(entry.filename).mode & 0o077, 0);
  }
  assert.equal(directories.length, 5);
  for (const entry of directories) {
    assert.equal(entry.options.mode, 0o700);
    assert.ok(!entry.options.recursive, 'parent checks must not be bypassed by recursive mkdir');
    if (process.platform !== 'win32') assert.equal(fs.statSync(entry.filename).mode & 0o077, 0);
  }
});

test('entropy failure is redacted and precedes every write', t => {
  const root = fixture('entropy');
  t.mock.method(crypto, 'randomBytes', () => { throw new Error('DO_NOT_PRINT_ENTROPY_DETAILS'); });
  const before = tree(root);
  assert.throws(() => initialize(root), error => error.code === 'LOCAL_INIT_IO'
    && !String(error.stack).includes('DO_NOT_PRINT_ENTROPY_DETAILS') && !error.cause);
  assert.deepEqual(tree(root), before);
});

test('an exclusive-create race never overwrites the winner or publishes a manifest', t => {
  const root = fixture('file-race');
  const target = path.join(root, 'backend/.env');
  const originalOpen = fs.openSync;
  let injected = false;
  t.mock.method(fs, 'openSync', function (filename, flags, mode) {
    if (!injected && filename === target && flags === 'wx') {
      injected = true;
      const fd = originalOpen(target, 'wx', 0o600);
      fs.writeFileSync(fd, 'racing fixture owner\n');
      fs.closeSync(fd);
    }
    return originalOpen.call(this, filename, flags, mode);
  });
  assert.throws(() => initialize(root), error => /^LOCAL_INIT_/.test(error.code || ''));
  assert.equal(read(root, 'backend/.env'), 'racing fixture owner\n');
  assert.equal(fs.existsSync(path.join(root, 'frontend/.env.local')), false);
  assert.equal(fs.existsSync(path.join(root, '.local/environment-created.json')), false);
});

test('mid-write errors are redacted, retain incomplete private artifacts and refuse retry', t => {
  const root = fixture('write-failure');
  const originalOpen = fs.openSync;
  t.mock.method(fs, 'openSync', function (filename, flags, mode) {
    if (filename === path.join(root, 'frontend/.env.local') && flags === 'wx') {
      throw new Error('DO_NOT_PRINT_FILESYSTEM_DETAILS');
    }
    return originalOpen.call(this, filename, flags, mode);
  });
  assert.throws(() => initialize(root), error => error.code === 'LOCAL_INIT_IO'
    && !String(error.stack).includes('DO_NOT_PRINT_FILESYSTEM_DETAILS') && !error.cause);
  assert.ok(fs.existsSync(path.join(root, 'backend/.env')));
  assert.equal(fs.existsSync(path.join(root, '.local/environment-created.json')), false);
  rejectUnchanged(root);
});

test('importing a fixture copy has no filesystem initialization or output', () => {
  const root = fixture('import');
  const filename = copyCli(root);
  const before = tree(root);
  const child = spawnSync(process.execPath, ['-e', 'require(process.argv[1])', filename], {
    cwd: root, env: childEnvironment(), encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
  assert.equal(child.status, 0, 'fixture module import must succeed');
  assert.equal(child.stdout, '');
  assert.equal(child.stderr, '');
  assert.deepEqual(tree(root), before);
});

test('CLI fixes root to its own clone, ignores inherited config and prints no secrets', () => {
  const root = fixture('cli');
  const other = fixture('unrelated-cwd');
  copyCli(root);
  const otherBefore = tree(other);
  const poison = 'DO_NOT_IMPORT_ENVIRONMENT_CONFIG';
  const child = cli(root, [], {
    cwd: other,
    env: childEnvironment(Object.fromEntries([
      'NODE_ENV', 'DATABASE_URL', 'JWT_SECRET', 'API_CONFIG_ENCRYPTION_KEY', 'ADMIN_PASSWORD',
      'BACKEND_HOST', 'PORT', 'FRONTEND_PORT', 'UPLOAD_DIR', 'VIDEO_UPLOAD_DIR', 'LOG_DIR',
      'DOTENV_CONFIG_PATH', 'INIT_LOCAL_ROOT', 'CORS_ORIGINS', 'TRUST_PROXY',
    ].map(key => [key, poison]))),
  });
  assert.equal(child.status, 0, 'fixture CLI must succeed from unrelated cwd');
  assert.equal(child.stderr, '');
  assert.deepEqual(tree(other), otherBefore);
  const backend = parseEnvironment(read(root, 'backend/.env'));
  const output = child.stdout + child.stderr;
  const artifacts = read(root, 'backend/.env') + read(root, 'frontend/.env.local')
    + read(root, '.local/environment-created.json');
  assert.ok(!output.includes(poison) && !artifacts.includes(poison), 'inherited config must be ignored');
  for (const key of ['JWT_SECRET', 'API_CONFIG_ENCRYPTION_KEY', 'ADMIN_PASSWORD']) {
    assert.ok(!output.includes(backend[key]), 'CLI must never print a secret');
  }
  assert.ok(output.includes(root) && output.includes('local-admin'));
  assert.ok(/not (created|initialized)/i.test(output), 'CLI must disclose absent database');
  assert.ok(output.includes('--ignore-scripts') && output.includes('local-dev-service.cjs'));
  const before = tree(root);
  const repeat = cli(root);
  assert.equal(repeat.status, 1);
  assert.deepEqual(tree(root), before);
  for (const key of ['JWT_SECRET', 'API_CONFIG_ENCRYPTION_KEY', 'ADMIN_PASSWORD']) {
    assert.ok(!(repeat.stdout + repeat.stderr).includes(backend[key]), 'refusal must not disclose secrets');
  }
});

test('CLI refuses root overrides before writing either fixture', () => {
  const root = fixture('fixed-cli');
  const other = fixture('override');
  copyCli(root);
  const before = tree(root);
  const otherBefore = tree(other);
  for (const args of [[other], ['--root', other], ['--force']]) {
    const child = cli(root, args);
    assert.equal(child.status, 1);
    assert.deepEqual(tree(root), before);
    assert.deepEqual(tree(other), otherBefore);
  }
});

test('concurrent fixture CLIs have exactly one winner and keep a consistent configuration', async () => {
  const root = fixture('concurrent');
  copyCli(root);
  function run() {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(root, 'scripts/init-local.cjs')], {
        cwd: root, env: childEnvironment(), windowsHide: true, stdio: 'pipe', timeout: 15000,
      });
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { output += chunk; });
      child.once('error', reject);
      child.once('close', code => resolve({ code, output }));
    });
  }
  const results = await Promise.all([run(), run()]);
  assert.deepEqual(results.map(result => result.code).sort(), [0, 1]);
  const backend = parseEnvironment(read(root, 'backend/.env'));
  const manifest = JSON.parse(read(root, '.local/environment-created.json'));
  assert.equal(backend.DATABASE_URL, `file:${manifest.database.replace(/\\/g, '/')}`);
  for (const result of results) {
    for (const key of ['JWT_SECRET', 'API_CONFIG_ENCRYPTION_KEY', 'ADMIN_PASSWORD']) {
      assert.ok(!result.output.includes(backend[key]), 'concurrent output must be secret-free');
    }
  }
});

test('existing starter accepts generated config once a future DB exists (no service or DB is started)', () => {
  const root = fixture('starter-contract');
  const result = initialize(root);
  for (const service of ['backend', 'frontend']) {
    let launched;
    const fixtureFs = {
      readFileSync(filename, ...args) { assertFixture(filename); return fs.readFileSync(filename, ...args); },
      existsSync(filename) {
        assertFixture(filename);
        return filename === result.database || fs.existsSync(filename); // Future DB existence only.
      },
      mkdirSync(filename, options) { assertFixture(filename); return fs.mkdirSync(filename, options); },
    };
    vm.runInNewContext(read(root, 'scripts/local-dev-service.cjs'), {
      __dirname: path.join(root, 'scripts'),
      process: { argv: ['node', 'starter', service], env: {}, execPath: process.execPath },
      console: { error() { assert.fail('starter must accept the generated config'); } },
      require(name) {
        if (name === 'node:fs') return fixtureFs;
        if (name === 'node:path') return path;
        if (name === path.join(root, 'backend/node_modules/dotenv')) return { parse: parseEnvironment };
        if (name === 'node:child_process') return {
          spawn(executable, args, options) { launched = { executable, args, options }; return new EventEmitter(); },
        };
        assert.fail('starter attempted an unexpected dependency');
      },
    });
    assert.ok(launched, 'starter must reach its spawn boundary');
    assert.equal(launched.options.cwd, path.join(root, service));
    assert.equal(launched.options.env.NODE_ENV, 'development');
    assert.equal(launched.options.env.FRONTEND_PORT, '5173');
    if (service === 'backend') assert.equal(launched.options.env.BACKEND_HOST, '127.0.0.1');
    else assert.equal(launched.options.env.VITE_HOST, '127.0.0.1');
  }
  assert.equal(fs.existsSync(result.database), false, 'no actual database may be created by this test');
});
