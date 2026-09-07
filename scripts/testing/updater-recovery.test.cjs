'use strict';

const {
  test
} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
  createUpdater
} = require('../../deploy/updater/engine.cjs');
const {
  createStore
} = require('../../deploy/updater/store.cjs');
const repo = 'ghcr.io/lc020425-lang/ai-drawing-platform',
  oldId = 'a'.repeat(32),
  newId = 'b'.repeat(32);
const release = version => ({
  format: 1,
  version,
  revision: 'c'.repeat(40),
  schemaFingerprint: 'd'.repeat(64),
  dataEpoch: 1,
  builtAt: '2026-09-07T00:00:00Z',
  image: repo + '@sha256:' + version.replaceAll('.', '').padEnd(64, '0')
});
function fixture(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aip-recovery-proof-'));
  const store = createStore(dir);
  store.write({
    format: 1,
    current: release('1.1.0'),
    previous: release('1.0.0'),
    schemaFingerprint: 'd'.repeat(64),
    dataEpoch: 1,
    needsRecovery: false,
    ...extra
  });
  return {
    dir,
    store
  };
}
const effects = () => ({
  pull: async () => {},
  verify: async () => {},
  drain: async () => {},
  backup: async () => {},
  preflight: async () => {},
  replace: async () => {},
  healthy: async () => {}
});
test('failed ordinary rollback pull preserves recorded prior target and permits exact retry', async () => {
  const f = fixture(),
    io = effects();
  let pulls = 0;
  io.pull = async () => {
    if (++pulls === 1) throw Error('transient');
  };
  const updater = createUpdater({
    store: f.store,
    effects: io,
    imageRepository: repo
  });
  await updater.start('rollback', '1.0.0');
  await updater.idle();
  assert.equal(f.store.read().previous.version, '1.0.0');
  assert.equal(updater.status().rollback.version, '1.0.0');
  await updater.start('rollback', '1.0.0');
  await updater.idle();
  assert.equal(f.store.read().current.version, '1.0.0');
  assert.equal(f.store.read().previous.version, '1.1.0');
});
test('restart before recovery lock transfer adopts only durably recorded old owner', () => {
  const source = release('1.1.0'),
    f = fixture({
      needsRecovery: true,
      holdOwner: oldId,
      recoveryTarget: source,
      operation: {
        id: newId,
        source,
        target: source,
        kind: 'rollback',
        phase: 'pulling',
        active: true,
        startedAt: 'now',
        updatedAt: 'now',
        targetVersion: '1.1.0',
        logs: []
      }
    });
  f.store.hold(oldId);
  const restarted = createUpdater({
    store: f.store,
    effects: {},
    imageRepository: repo
  });
  assert.equal(restarted.status().operation.phase, 'interrupted');
  assert.equal(f.store.read().holdOwner, newId);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir, 'maintenance.lock'), 'utf8')).operationId, newId);
});
test('failed recovery pull and another process restart do not strand maintenance owner', async () => {
  const source = release('1.1.0'),
    f = fixture({
      needsRecovery: true,
      holdOwner: oldId,
      recoveryTarget: source,
      operation: {
        id: oldId,
        source,
        target: release('1.2.0'),
        kind: 'upgrade',
        phase: 'failed',
        active: false,
        startedAt: 'now',
        updatedAt: 'now',
        targetVersion: '1.2.0',
        logs: []
      }
    });
  f.store.hold(oldId);
  const io = effects();
  io.pull = async () => {
    throw Error('transient');
  };
  const first = createUpdater({
    store: f.store,
    effects: io,
    imageRepository: repo
  });
  await first.start('rollback', '1.1.0');
  await first.idle();
  assert.equal(f.store.read().holdOwner, oldId);
  const second = createUpdater({
    store: f.store,
    effects: effects(),
    imageRepository: repo
  });
  await second.start('rollback', '1.1.0');
  await second.idle();
  assert.equal(second.status().operation.phase, 'completed');
  assert.ok(!fs.existsSync(path.join(f.dir, 'maintenance.lock')));
});
test('restart after lock rename but before final journal save accepts pending transfer identity', () => {
  const source = release('1.1.0'),
    f = fixture({
      needsRecovery: true,
      holdOwner: oldId,
      pendingHold: {
        from: oldId,
        to: newId
      },
      recoveryTarget: source,
      operation: {
        id: newId,
        source,
        target: source,
        kind: 'rollback',
        phase: 'validating',
        active: true,
        startedAt: 'now',
        updatedAt: 'now',
        targetVersion: '1.1.0',
        logs: []
      }
    });
  f.store.hold(newId);
  const next = createUpdater({
    store: f.store,
    effects: {},
    imageRepository: repo
  });
  assert.equal(next.status().operation.phase, 'interrupted');
  assert.equal(f.store.read().holdOwner, newId);
  assert.equal(f.store.read().pendingHold, undefined);
});

test('caught post-rename failure is reconciled before a second recovery operation is admitted',async()=>{const source=release('1.1.0'),f=fixture({needsRecovery:true,holdOwner:oldId,recoveryTarget:source,operation:{id:oldId,source,target:release('1.2.0'),kind:'upgrade',phase:'failed',active:false,startedAt:'now',updatedAt:'now',targetVersion:'1.2.0',logs:[]}});f.store.hold(oldId);let injected=false;const actualHold=f.store.hold;const faulty={...f.store,hold(id,options){actualHold(id,options);if(id!==oldId&&!injected){injected=true;throw Error('post rename I/O failure')}}};const updater=createUpdater({store:faulty,effects:effects(),imageRepository:repo});await updater.start('rollback','1.1.0');await updater.idle();assert.equal(updater.status().operation.phase,'failed');assert.ok(f.store.read().pendingHold);await updater.start('rollback','1.1.0');await updater.idle();assert.equal(updater.status().operation.phase,'completed');assert.ok(!fs.existsSync(path.join(f.dir,'maintenance.lock')));assert.doesNotThrow(()=>createUpdater({store:f.store,effects:{},imageRepository:repo}));});
test('successful same-image recovery retains useful prior release rather than overwriting it with itself',async()=>{const source=release('1.1.0'),f=fixture({needsRecovery:true,holdOwner:oldId,recoveryTarget:source,operation:{id:oldId,source,target:release('1.2.0'),kind:'upgrade',phase:'failed',active:false,startedAt:'now',updatedAt:'now',targetVersion:'1.2.0',logs:[]}});f.store.hold(oldId);const updater=createUpdater({store:f.store,effects:effects(),imageRepository:repo});await updater.start('rollback','1.1.0');await updater.idle();assert.equal(updater.status().operation.phase,'completed');assert.equal(f.store.read().previous.version,'1.0.0');assert.equal(updater.status().rollback.version,'1.0.0');});
