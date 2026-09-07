'use strict';

// No npm, Docker, third-party modules, network, real environment, or disk fixtures.
// The build helper runs against an in-memory filesystem and a recording child stub.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const helper = path.join(root, 'docker/build-dependency-policy.cjs');
const helperTarget = '/usr/local/lib/docker-build-dependency-policy.cjs';
const docker = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8').replace(/\r\n/g, '\n');
const locks = Object.fromEntries(['frontend', 'backend'].map((scope) => [
  scope, JSON.parse(fs.readFileSync(path.join(root, scope, 'package-lock.json'), 'utf8')),
]));
const reviewed = {
  frontend: {
    esbuild: { version: '0.25.12', scripts: { postinstall: 'node install.js' } },
  },
  backend: {
    '@prisma/client': { version: '5.22.0', scripts: { postinstall: 'node scripts/postinstall.js' } },
    '@prisma/engines': { version: '5.22.0', scripts: { postinstall: 'node scripts/postinstall.js' } },
    prisma: { version: '5.22.0', scripts: { preinstall: 'node scripts/preinstall-entry.js' } },
    sharp: { version: '0.35.3', scripts: {} },
  },
};

function stage(name) {
  const sections = docker.split(/(?=^FROM )/m);
  const section = sections.find((text) => new RegExp(`^FROM .+ AS ${name}$`, 'm').test(text));
  assert.ok(section, `missing Docker stage ${name}`);
  return section;
}

function instructions(text) {
  return text.replace(/\\\n\s*/g, ' ').split('\n').map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

function fixture(scope = 'backend', overrides = {}) {
  const cwd = `/src/${scope}`;
  const lock = structuredClone(locks[scope]);
  const files = new Map();
  const events = [];
  const calls = [];
  const arch = overrides.arch || 'x64';
  const manifest = (name) => `${cwd}/node_modules/${name}/package.json`;
  const setJSON = (file, value) => files.set(file, JSON.stringify(value));
  setJSON(`${cwd}/package.json`, {
    name: `ai-drawing-platform-${scope}`,
    scripts: { preinstall: 'DO_NOT_RUN', install: 'DO_NOT_RUN', postinstall: 'DO_NOT_RUN', prepare: 'DO_NOT_RUN' },
  });
  for (const [name, info] of Object.entries(reviewed[scope])) {
    setJSON(manifest(name), { name, ...info });
  }
  if (scope === 'frontend') {
    const native = `@esbuild/linux-${arch}`;
    setJSON(manifest(native), { name: native, version: '0.25.12' });
    files.set(`${cwd}/node_modules/${native}/bin/esbuild`, 'never executed');
  } else {
    files.set(`${cwd}/node_modules/@prisma/engines/scripts/postinstall.js`, 'never executed');
    files.set(`${cwd}/node_modules/prisma/build/index.js`, 'never executed');
  }
  const environment = { npm_config_ignore_scripts: 'false', FIXTURE_ONLY: 'not-a-secret', ...overrides.env };
  return {
    cwd, lock, files, events, calls, manifest, setJSON,
    run() {
      setJSON(`${cwd}/package-lock.json`, lock);
      const source = fs.readFileSync(helper, 'utf8');
      const fakeFs = {
        readFileSync(file, encoding) {
          assert.equal(encoding, 'utf8');
          const key = String(file);
          events.push({ kind: 'read', path: key });
          if (!files.has(key)) throw new Error(`ENOENT fixture: ${key}`);
          return files.get(key);
        },
        existsSync(file) { return files.has(String(file)); },
      };
      const fakeChild = {
        execFileSync(command, args, options) {
          const call = JSON.parse(JSON.stringify({ command, args, options }));
          calls.push(call);
          events.push({ kind: 'exec', command });
          if (overrides.failAt === calls.length) throw new Error('fixture child failed');
          return overrides.binaryVersion === undefined ? '0.25.12\n' : overrides.binaryVersion;
        },
      };
      const modules = { 'node:assert/strict': assert, 'node:fs': fakeFs, 'node:path': path.posix, 'node:child_process': fakeChild };
      vm.runInNewContext(source, {
        require(name) {
          assert.ok(Object.hasOwn(modules, name), `unapproved helper import: ${name}`);
          return modules[name];
        },
        process: {
          argv: ['/usr/local/bin/node', helperTarget, overrides.mode || scope, ...(overrides.extraArgs || [])],
          execPath: '/usr/local/bin/node',
          versions: { node: overrides.nodeVersion || '22.0.0' },
          platform: overrides.platform || 'linux',
          arch,
          cwd: () => cwd,
          env: environment,
        },
      }, { filename: helper, timeout: 1000 });
    },
  };
}

function rejectsBeforeExecution(f, pattern) {
  assert.throws(() => f.run(), pattern);
  assert.deepEqual(f.calls, [], 'policy must validate everything before running any package code');
}

test('Docker keeps Node 22 and reviewed base/runtime stages including release metadata and ops helpers', () => {
  assert.match(docker, /^ARG NODE_IMAGE=node:22-bookworm-slim$/m);
  const digest = (text) => createHash('sha256').update(text).digest('hex');
  assert.equal(digest(stage('backend-base')), 'caee071fed94eef20fc9cad358c767c9e73294783ce6ac1a1456021af363dac6');
  assert.equal(digest(stage('runtime')), 'a750d5208e95994d58376a5359f6a1d174e4f0f931664af4a78303d2e3366acb');
});

for (const scope of ['frontend', 'backend']) {
  test(`${scope} install explicitly disables scripts and retains dev/native optional packages`, () => {
    const runs = instructions(stage(`${scope}-build`)).filter((line) => /^RUN /.test(line) && /\bnpm ci\b/.test(line));
    assert.equal(runs.length, 1);
    assert.match(runs[0], /\bnpm ci\b[^&;]*--ignore-scripts(?:\s|$)/);
    assert.match(runs[0], /\bnpm ci\b[^&;]*--include=dev(?:\s|$)/);
    assert.match(runs[0], /\bnpm ci\b[^&;]*--include=optional(?:\s|$)/);
  });

  test(`${scope} build defaults to ignored lifecycle scripts and runs only its build helper after ci`, () => {
    const lines = instructions(stage(`${scope}-build`));
    const envIndex = lines.findIndex((line) => /^ENV npm_config_ignore_scripts=true$/.test(line));
    const copyIndex = lines.indexOf(`COPY docker/build-dependency-policy.cjs ${helperTarget}`);
    const ciIndex = lines.findIndex((line) => /^RUN npm ci\b/.test(line));
    assert.ok(envIndex >= 0 && envIndex < ciIndex, 'default script policy must precede npm');
    assert.ok(copyIndex >= 0 && copyIndex < ciIndex, 'helper must be copied before use');
    assert.match(lines[ciIndex], new RegExp(`&& node ${helperTarget.replace(/\./g, '\\.')} ${scope}$`));
    assert.ok(!stage('runtime').includes(helperTarget), 'helper must not ship in runtime');
  });

  test(`${scope} lock install-hook inventory is explicitly reviewed, including skipped Darwin fsevents`, () => {
    const expected = Object.fromEntries(Object.entries(reviewed[scope])
      .filter(([, value]) => Object.keys(value.scripts).length)
      .map(([name, value]) => [`node_modules/${name}`, value.version]));
    expected['node_modules/fsevents'] = '2.3.3';
    const actual = Object.fromEntries(Object.entries(locks[scope].packages)
      .filter(([, value]) => value.hasInstallScript).map(([name, value]) => [name, value.version]));
    assert.deepEqual(actual, expected);
    assert.equal(locks[scope].packages['node_modules/fsevents'].optional, true);
    assert.deepEqual(locks[scope].packages['node_modules/fsevents'].os, ['darwin']);
  });
}

test('production prune keeps scripts disabled; no npm rebuild, auto-installing npx, or policy opt-out', () => {
  const lines = instructions(docker).filter((line) => /^RUN /.test(line));
  const prune = lines.filter((line) => /\bnpm prune\b/.test(line));
  assert.equal(prune.length, 1);
  assert.match(prune[0], /\bnpm prune\b[^&;]*--omit=dev\b[^&;]*--ignore-scripts(?:\s|$)/);
  assert.doesNotMatch(lines.join('\n'), /\bnpx\b|\bnpm\s+(?:install|i|rebuild|exec)\b|ignore[-_]scripts\s*(?:=|\s)\s*false|--no-ignore-scripts/);
  for (const line of lines) {
    for (const command of line.matchAll(/\bnpm\s+([\w-]+)/g)) {
      assert.ok(['ci', 'run', 'prune', 'cache'].includes(command[1]), `unexpected npm command: ${command[1]}`);
    }
  }
});

for (const arch of ['x64', 'arm64']) {
  test(`frontend ${arch} only checks the locked local binary; does not run the esbuild installer`, () => {
    const f = fixture('frontend', { arch });
    f.run();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].command, `${f.cwd}/node_modules/@esbuild/linux-${arch}/bin/esbuild`);
    assert.deepEqual(f.calls[0].args, ['--version']);
    assert.equal(f.calls[0].options.shell, false);
    assert.equal(f.calls[0].options.env.npm_config_ignore_scripts, 'true');
  });
}

test('backend runs just reviewed engines preparation then explicit local Prisma generation', () => {
  const f = fixture('backend');
  f.run();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls.map(({ command, args }) => ({ command, args })), [
    { command: '/usr/local/bin/node', args: [`${f.cwd}/node_modules/@prisma/engines/scripts/postinstall.js`] },
    { command: '/usr/local/bin/node', args: [`${f.cwd}/node_modules/prisma/build/index.js`, 'generate', '--schema', 'prisma/schema.prisma'] },
  ]);
  for (const call of f.calls) {
    assert.equal(call.options.shell, false);
    assert.equal(call.options.env.npm_config_ignore_scripts, 'true');
    assert.equal(call.options.env.PRISMA_GENERATE_SKIP_AUTOINSTALL, 'true');
    assert.equal(call.options.env.PRISMA_SKIP_POSTINSTALL_GENERATE, 'true');
  }
  assert.equal(f.calls[0].options.cwd, `${f.cwd}/node_modules/@prisma/engines`);
  assert.equal(f.calls[1].options.cwd, f.cwd);
  const firstExec = f.events.findIndex((event) => event.kind === 'exec');
  for (const name of Object.keys(reviewed.backend)) {
    assert.ok(f.events.findIndex((event) => event.path === f.manifest(name)) < firstExec);
  }
  assert.ok(f.events.every((event) => event.kind !== 'read' || event.path.endsWith('package.json') || event.path.endsWith('package-lock.json')));
});

for (const scope of ['frontend', 'backend']) {
  for (const [name, info] of Object.entries(reviewed[scope])) {
    test(`${scope} rejects installed ${name} version drift before any execution`, () => {
      const f = fixture(scope);
      f.setJSON(f.manifest(name), { name, ...info, version: '999.0.0' });
      rejectsBeforeExecution(f, /version|review|expected/i);
    });
    test(`${scope} rejects locked ${name} version drift before any execution`, () => {
      const f = fixture(scope);
      f.lock.packages[`node_modules/${name}`].version = '999.0.0';
      rejectsBeforeExecution(f, /version|review|expected/i);
    });
    test(`${scope} rejects unexpected lifecycle hooks on ${name}`, () => {
      const f = fixture(scope);
      f.setJSON(f.manifest(name), { name, ...info, scripts: { ...info.scripts, prepare: 'DO_NOT_RUN' } });
      rejectsBeforeExecution(f, /hook|script|review/i);
    });
  }

  test(`${scope} rejects new or nested lifecycle packages in lock`, () => {
    const f = fixture(scope);
    f.lock.packages['node_modules/unreviewed/node_modules/esbuild'] = { version: '0.25.12', hasInstallScript: true };
    rejectsBeforeExecution(f, /hook|script|review/i);
  });

  test(`${scope} rejects fsevents if no longer Darwin-only optional`, () => {
    const f = fixture(scope);
    f.lock.packages['node_modules/fsevents'].os = ['linux'];
    rejectsBeforeExecution(f, /fsevents|darwin|review/i);
  });

  test(`${scope} rejects unsupported lockfile format`, () => {
    const f = fixture(scope);
    f.lock.lockfileVersion = 1;
    rejectsBeforeExecution(f, /lockfile|version/i);
  });
}

for (const overrides of [
  { mode: 'runtime' }, { extraArgs: ['arbitrary-command'] },
  { nodeVersion: '24.18.0' }, { platform: 'win32' },
]) {
  test(`helper rejects unintended invocation ${JSON.stringify(overrides)}`, () => {
    rejectsBeforeExecution(fixture('backend', overrides), /usage|frontend|backend|Node|Linux|linux|22/);
  });
}

test('frontend rejects a missing platform binary instead of installer/download fallback', () => {
  const f = fixture('frontend');
  f.files.delete(`${f.cwd}/node_modules/@esbuild/linux-x64/bin/esbuild`);
  rejectsBeforeExecution(f, /binary|esbuild|missing/i);
});

test('frontend rejects a platform package version mismatch', () => {
  const f = fixture('frontend');
  f.setJSON(f.manifest('@esbuild/linux-x64'), { name: '@esbuild/linux-x64', version: '0.0.0' });
  rejectsBeforeExecution(f, /version|review|expected/i);
});

test('frontend rejects a binary version mismatch', () => {
  const f = fixture('frontend', { binaryVersion: '0.0.0\n' });
  assert.throws(() => f.run(), /version|esbuild|expected/i);
  assert.equal(f.calls.length, 1);
});

test('frontend rejects an external esbuild binary override', () => {
  rejectsBeforeExecution(fixture('frontend', { env: { ESBUILD_BINARY_PATH: '/fixture/unreviewed' } }), /ESBUILD_BINARY_PATH|override/i);
});

test('backend checks the local CLI is present before executing engine preparation', () => {
  const f = fixture('backend');
  f.files.delete(`${f.cwd}/node_modules/prisma/build/index.js`);
  rejectsBeforeExecution(f, /prisma|missing|CLI/i);
});

test('an explicit child failure propagates and prevents any subsequent step', () => {
  for (const [scope, failAt] of [['frontend', 1], ['backend', 1], ['backend', 2]]) {
    const f = fixture(scope, { failAt });
    assert.throws(() => f.run(), /fixture child failed/);
    assert.equal(f.calls.length, failAt);
  }
});
