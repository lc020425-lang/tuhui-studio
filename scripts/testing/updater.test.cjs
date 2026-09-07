'use strict';

const {
  test
} = require('node:test');
const assert = require('node:assert/strict');
const {
  validateManifest,
  validateVersion,
  validateInstallPath
} = require('../../deploy/updater/contract.cjs');
const {
  createUpdater
} = require('../../deploy/updater/engine.cjs');
const repo = 'ghcr.io/lc020425-lang/ai-drawing-platform';
function release(version = '1.0.0', schema = 'a') {
  return {
    format: 1,
    dataEpoch: 1,
    version,
    revision: 'b'.repeat(40),
    builtAt: '2026-09-07T00:00:00.000Z',
    schemaFingerprint: schema.repeat(64),
    image: repo + '@sha256:' + version.replaceAll('.', '').padEnd(64, '0'),
    updaterImage: repo + '-updater@sha256:' + 'd'.repeat(64)
  };
}
function fixture(options = {}) {
  let saved = {
    format: 1,
    dataEpoch: 1,
    current: release(),
    schemaFingerprint: 'a'.repeat(64)
  };
  const calls = [];
  let hold = false;
  const store = {
    read: () => structuredClone(saved),
    write: s => {
      saved = structuredClone(s);
    },
    hold: id => {
      hold = true;
      calls.push('hold');
    },
    release: id => {
      hold = false;
      calls.push('release');
    }
  };
  const effects = {
    latest: async () => ({
      ...release('1.1.0', options.schema || 'a'),
      notes: 'notes',
      url: 'https://github.com/lc020425-lang/ai-drawing-platform/releases/tag/v1.1.0',
      publishedAt: '2026-09-07T00:00:00Z'
    }),
    pull: async () => {
      calls.push('pull');
      if (options.fail === 'pull') throw Error('SECRET_TOKEN');
    },
    verify: async () => {
      calls.push('verify');
    },
    drain: async () => {
      calls.push('drain');
      if (options.fail === 'drain') throw Error('SECRET_TOKEN');
    },
    backup: async () => {
      calls.push('backup');
    },
    preflight: async () => {
      calls.push('preflight');
      if (options.fail === 'preflight') throw Error('SECRET_TOKEN');
    },
    replace: async () => {
      calls.push('replace');
      if (options.fail === 'replace') throw Error('SECRET_TOKEN');
    },
    healthy: async () => {
      calls.push('healthy');
      if (options.fail === 'healthy') throw Error('SECRET_TOKEN');
    }
  };
  const updater = createUpdater({
    store,
    effects,
    imageRepository: repo
  });
  return {
    updater,
    calls,
    store,
    get saved() {
      return saved;
    },
    get hold() {
      return hold;
    }
  };
}
test('release trust only accepts stable exact digest in configured repository', () => {
  assert.equal(validateManifest(release(), repo).version, '1.0.0');
  for (const patch of [{
    image: 'docker.io/evil/a@sha256:' + 'a'.repeat(64)
  }, {
    image: repo + ':latest'
  }, {
    version: '1.0.0;rm -rf /'
  }, {
    version: '1.0.0-beta.1'
  }, {
    schemaFingerprint: 'unknown'
  }, {
    revision: 'abc'
  }, {
    builtAt: 'nonsense'
  }]) assert.throws(() => validateManifest({
    ...release(),
    ...patch
  }, repo));
  assert.throws(() => validateVersion('01.2.3'));
  assert.throws(() => validateInstallPath('/'));
  assert.throws(() => validateInstallPath('/opt/a/../sub2api'));
  assert.throws(() => validateInstallPath('/opt/a b'));
});
test('explicit checked release upgrades in safe order then permits compatible rollback', async () => {
  const f = fixture();
  await assert.rejects(f.updater.start('upgrade', '1.1.0'));
  await f.updater.check();
  const active = await f.updater.start('upgrade', '1.1.0');
  assert.equal(active.operation.active, true);
  await f.updater.idle();
  assert.deepEqual(f.calls, ['pull', 'verify', 'hold', 'drain', 'backup', 'preflight', 'replace', 'healthy', 'release']);
  assert.equal(f.hold, false);
  assert.equal(f.saved.current.version, '1.1.0');
  assert.equal(f.updater.status().rollback.version, '1.0.0');
  await f.updater.start('rollback', '1.0.0');
  await f.updater.idle();
  assert.equal(f.saved.current.version, '1.0.0');
  assert.equal(f.calls.filter(x => x === 'replace').length, 2);
});
test('failed pull never enters maintenance or touches app; failures never expose raw secrets', async () => {
  const f = fixture({
    fail: 'pull'
  });
  await f.updater.check();
  await f.updater.start('upgrade', '1.1.0');
  await f.updater.idle();
  assert.deepEqual(f.calls, ['pull']);
  assert.equal(f.hold, false);
  assert.equal(f.updater.status().operation.phase, 'failed');
  assert.ok(!JSON.stringify(f.updater.status()).includes('SECRET_TOKEN'));
});
test('failed preflight keeps current data and hold; offers only rollback to verified current schema', async () => {
  const f = fixture({
    fail: 'preflight',
    schema: 'c'
  });
  await f.updater.check();
  await f.updater.start('upgrade', '1.1.0');
  await f.updater.idle();
  assert.equal(f.hold, true);
  assert.ok(!f.calls.includes('replace'));
  assert.equal(f.updater.status().rollback.available, true);
  assert.equal(f.updater.status().rollback.version, '1.0.0');
  await assert.rejects(f.updater.start('upgrade', '1.1.0'));
});
test('schema-changing unhealthy upgrade refuses automatic or explicit old schema rollback', async () => {
  const f = fixture({
    fail: 'healthy',
    schema: 'c'
  });
  await f.updater.check();
  await f.updater.start('upgrade', '1.1.0');
  await f.updater.idle();
  assert.equal(f.hold, true);
  assert.equal(f.updater.status().rollback.available, false);
  await assert.rejects(f.updater.start('rollback', '1.0.0'));
  assert.equal(f.calls.filter(x => x === 'replace').length, 1);
});
test('concurrent starts/checks are rejected and not queued for later execution', async () => {
  const f = fixture();
  await f.updater.check();
  await Promise.all([f.updater.start('upgrade', '1.1.0'), assert.rejects(f.updater.start('upgrade', '1.1.0')), assert.rejects(f.updater.check())]);
  await f.updater.idle();
  assert.equal(f.calls.filter(x => x === 'replace').length, 1);
});
test('restart never replays interrupted work, reestablishes hold and only allows compatible recovery', () => {
  const f = fixture();
  f.store.write({
    ...f.saved,
    previous: release(),
    operation: {
      id: 'a'.repeat(32),
      kind: 'upgrade',
      phase: 'replacing',
      active: true,
      startedAt: 'now',
      updatedAt: 'now',
      targetVersion: '1.1.0',
      logs: []
    }
  });
  const next = createUpdater({
    store: f.store,
    effects: {},
    imageRepository: repo
  });
  assert.equal(next.status().operation.phase, 'interrupted');
  assert.equal(next.status().operation.active, false);
  assert.equal(f.hold, true);
  assert.deepEqual(f.calls, ['hold']);
});
test('identical SQL does not permit rollback across a declared incompatible data epoch', async () => {
  const f = fixture();
  f.store.write({
    ...f.saved,
    dataEpoch: 2,
    current: {
      ...release('1.2.0'),
      dataEpoch: 2
    },
    previous: release('1.1.0')
  });
  const next = createUpdater({
    store: f.store,
    effects: {},
    imageRepository: repo
  });
  assert.equal(next.status().rollback.available, false);
  await assert.rejects(next.start('rollback', '1.1.0'));
});
