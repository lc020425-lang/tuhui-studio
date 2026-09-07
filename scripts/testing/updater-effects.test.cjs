'use strict';

const {
  test
} = require('node:test');
const assert = require('node:assert/strict');
const {
  createEffects
} = require('../../deploy/updater/effects.cjs');
const current = {
  version: '1.0.0',
  revision: 'a'.repeat(40),
  schemaFingerprint: 'b'.repeat(64),
  dataEpoch: 1
};
const healthy = {
  current,
  storageSafe: true,
  maintenance: {
    enabled: true,
    drained: true,
    uncertain: false,
    requests: 0,
    jobs: 0
  },
  blockingJobs: 0,
  queuedJobs: 3
};
function make(info) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    effects: createEffects({
      commands: {
        assertSingleUpdater: async () => {},
        appStopped: async () => false
      },
      releases: {},
      token: 'test',
      timeoutMs: 15,
      wait: async () => new Promise(r => setTimeout(r, 5)),
      fetch: async () => {
        calls++;
        return new Response(JSON.stringify(info));
      }
    })
  };
}
test('drain preserves queued never-started jobs but rejects active or uncertain work', async () => {
  await make(healthy).effects.drain(current, 'id');
  for (const info of [{
    ...healthy,
    blockingJobs: 1
  }, {
    ...healthy,
    maintenance: {
      ...healthy.maintenance,
      uncertain: true
    }
  }, {
    ...healthy,
    maintenance: {
      ...healthy.maintenance,
      jobs: 1
    }
  }, {
    ...healthy,
    maintenance: {
      ...healthy.maintenance,
      enabled: false
    }
  }]) await assert.rejects(make(info).effects.drain(current, 'id'));
});
test('drain fails closed for outside persistent storage or unrecognized runtime version', async () => {
  for (const info of [{
    ...healthy,
    storageSafe: false
  }, {
    ...healthy,
    storageSafe: undefined
  }, {
    ...healthy,
    current: {
      ...current,
      revision: 'c'.repeat(40)
    }
  }, {
    ...healthy,
    blockingJobs: undefined
  }]) {
    const f = make(info);
    await assert.rejects(f.effects.drain(current, 'id'));
    assert.equal(f.calls, 1);
  }
});
test('unreachable app only permits recovery when exact project app is already stopped', async () => {
  let stopped = 0;
  const effects = createEffects({
    commands: {
      assertSingleUpdater: async () => {},
      appStopped: async () => {
        stopped++;
        return true;
      }
    },
    releases: {},
    token: 'test',
    timeoutMs: 10,
    wait: async () => {},
    fetch: async () => {
      throw Error('unreachable');
    }
  });
  await effects.drain(current, 'id', {
    recovery: true
  });
  assert.equal(stopped, 1);
});
