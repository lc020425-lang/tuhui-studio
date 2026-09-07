'use strict';

const {
  test
} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  writeInstallation
} = require('../../deploy/setup.cjs');
const repository = 'lc020425-lang/ai-drawing-platform';
const manifest = {
  format: 1,
  version: '1.2.3',
  dataEpoch: 1,
  revision: 'b'.repeat(40),
  builtAt: '2026-09-07T00:00:00Z',
  schemaFingerprint: 'c'.repeat(64),
  image: 'ghcr.io/' + repository + '@sha256:' + 'a'.repeat(64),
  updaterImage: 'ghcr.io/' + repository + '-updater@sha256:' + 'd'.repeat(64)
};
test('fresh install generates private secrets and durable paths, never overwrites an existing directory', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'aip-install-test-'));
  const destination = path.join(parent, 'new-install');
  const info = writeInstallation({
    destination,
    installDirectory: '/opt/ai-drawing-test',
    repository,
    manifest,
    changeOwner: false
  });
  assert.equal(info.directory, destination);
  const secrets = fs.readFileSync(path.join(destination, 'secrets/app.env'), 'utf8');
  for (const name of ['JWT_SECRET', 'API_CONFIG_ENCRYPTION_KEY', 'ADMIN_PASSWORD']) assert.match(secrets, new RegExp(name + '=[A-Za-z0-9_-]{32,}'));
  assert.ok(!JSON.stringify(info).includes(secrets.split('JWT_SECRET=')[1].split('\n')[0]));
  const compose = fs.readFileSync(path.join(destination, 'compose.yaml'), 'utf8');
  assert.match(compose, /127\.0\.0\.1/);
  const app = compose.split('  updater:')[0];
  assert.ok(!app.includes('docker.sock'));
  assert.match(compose, /stop_grace_period: 90s/);
  assert.ok(fs.readFileSync(path.join(destination, 'install.env'), 'utf8').includes(manifest.updaterImage));
  assert.throws(() => writeInstallation({
    destination,
    installDirectory: '/opt/ai-drawing-test',
    repository,
    manifest,
    changeOwner: false
  }));
  assert.equal(fs.readFileSync(path.join(destination, 'secrets/app.env'), 'utf8'), secrets);
});
test('bootstrap requires both configured repository digests, not floating updater or external image', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'aip-install-reject-'));
  for (const patch of [{
    updaterImage: undefined
  }, {
    updaterImage: 'docker.io/evil/updater:latest'
  }, {
    image: 'ghcr.io/other/app@sha256:' + 'a'.repeat(64)
  }]) assert.throws(() => writeInstallation({
    destination: path.join(parent, 'rejected'),
    installDirectory: '/opt/ai-drawing-test',
    repository,
    manifest: {
      ...manifest,
      ...patch
    },
    changeOwner: false
  }));
  assert.ok(!fs.existsSync(path.join(parent, 'rejected')));
});


// Windows cannot enforce Linux ownership/capabilities. Run the real installer against
// disposable files and a POSIX permission model; the separate POSIX test checks modes
// on a real filesystem when available. No host identity or ownership is changed here.
function linuxInstaller(filesystem = fs, uid = 0) {
  const filename = path.resolve(__dirname, '../../deploy/setup.cjs');
  const localRequire = require('node:module').createRequire(filename);
  const module = { exports: {} };
  require('node:vm').runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module,
    require: name => name === 'node:fs' ? filesystem : localRequire(name),
    __dirname: path.dirname(filename),
    process: { platform: 'linux', getuid: () => uid },
    console
  }, { filename });
  return module.exports;
}

test('CLI refuses UID 1000 before processing installation arguments or files', () => {
  assert.throws(() => linuxInstaller(fs, 1000).main([]), { code: 'OWNER_REQUIRED' });
  assert.throws(() => linuxInstaller(fs, 0).main([]), { code: 'INVALID_INPUT' });
});

test('Compose assigns updater the token reader group without host capabilities', () => {
  const compose = fs.readFileSync(path.resolve(__dirname, '../../deploy/compose.release.yaml'), 'utf8');
  const updater = compose.split('\n  updater:\n')[1].split('\nnetworks:')[0];
  const identity = updater.match(/^    user: ["']?(\d+):(\d+)["']?\s*$/m);
  assert.deepEqual(identity?.slice(1), ['0', '1000']);
  assert.match(updater, /^    cap_drop: \[ALL\]$/m);
  assert.doesNotMatch(updater, /^    (?:cap_add|privileged):/m);
});

for (const umask of [0o022, 0o077]) {
  test(`generated Linux ownership and access remain correct under umask ${umask.toString(8)}`, () => {
    const destination = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aip-permissions-test-')), 'install');
    const metadata = new Map();
    const remember = (filename, mode) => metadata.set(filename, { uid: 0, gid: 0, mode: mode & ~umask });
    const filesystem = {
      ...fs,
      mkdirSync(filename, options) {
        fs.mkdirSync(filename, options);
        remember(filename, options.mode);
      },
      writeFileSync(filename, value, options) {
        fs.writeFileSync(filename, value, options);
        remember(filename, options.mode);
      },
      chmodSync(filename, mode) { metadata.get(filename).mode = mode; },
      chownSync(filename, uid, gid) {
        const parent = metadata.get(path.dirname(filename));
        if (parent) {
          const canTraverse = parent.mode & (parent.uid === 0 ? 0o100 : parent.gid === 1000 ? 0o010 : 0o001);
          if (!canTraverse) throw Object.assign(new Error('Owner-only parent denies traversal without DAC_OVERRIDE'), { code: 'EACCES' });
        }
        Object.assign(metadata.get(filename), { uid, gid });
      }
    };
    linuxInstaller(filesystem).writeInstallation({ destination, installDirectory: '/opt/aip-permission-fixture', repository, manifest });
    const entry = name => metadata.get(path.join(destination, name));
    const canRead = (file, uid, gid) => !!(file.mode & (file.uid === uid ? 0o400 : file.gid === gid ? 0o040 : 0o004));
    assert.deepEqual(entry('secrets/update-token'), { uid: 1000, gid: 1000, mode: 0o440 });
    assert.equal(canRead(entry('secrets/update-token'), 1000, 1000), true, 'app must read its token');
    assert.equal(canRead(entry('secrets/update-token'), 0, 1000), true, 'updater must read without DAC_OVERRIDE');
    assert.equal(canRead(entry('secrets/update-token'), 2000, 2000), false, 'unrelated identity must not read token');
    for (const name of ['install.env', 'secrets/app.env', 'secrets/github-token', 'secrets/registry/config.json', 'control/current.json', 'control/image.override.json']) {
      assert.deepEqual(entry(name), { uid: 0, gid: 0, mode: 0o600 }, name);
      assert.equal(canRead(entry(name), 0, 1000), true, name + ' must be owner-readable by updater');
      assert.equal(canRead(entry(name), 1000, 1000), false, name + ' must stay private');
    }
    assert.deepEqual(entry('secrets'), { uid: 0, gid: 0, mode: 0o700 });
    assert.deepEqual(entry('secrets/registry'), { uid: 0, gid: 0, mode: 0o700 });
    assert.deepEqual(entry('control'), { uid: 0, gid: 0, mode: 0o755 }, 'app must traverse its read-only control mount');
    for (const name of ['data', 'data/uploads', 'data/videos', 'data/logs', 'data/backups']) {
      assert.deepEqual(entry(name), { uid: 1000, gid: 1000, mode: 0o700 }, name);
    }
  });
}

test('real POSIX modes preserve group token access and control traversal under umask 077', { skip: process.platform === 'win32' }, () => {
  const destination = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aip-posix-modes-')), 'install');
  const previous = process.umask(0o077);
  try {
    writeInstallation({ destination, installDirectory: '/opt/aip-posix-fixture', repository, manifest, changeOwner: false });
  } finally { process.umask(previous); }
  assert.equal(fs.statSync(path.join(destination, 'secrets/update-token')).mode & 0o777, 0o440);
  assert.equal(fs.statSync(path.join(destination, 'control')).mode & 0o777, 0o755);
  assert.equal(fs.statSync(path.join(destination, 'control/current.json')).mode & 0o777, 0o600);
});
