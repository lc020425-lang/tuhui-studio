'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { runRetention } = require('./image-retention.cjs');
test('legacy CLI uses the same reviewed preview and execution paths; defaults never delete', async () => {
  const calls = [];
  const svc = {
    previewMediaCleanup: async (s) => calls.push(['preview', s]),
    executeMediaCleanup: async (o) => calls.push(['execute', o]),
  };
  await runRetention({}, svc);
  await runRetention({ all: true }, svc);
  await runRetention({ apply: true }, svc);
  await runRetention({ apply: true, all: true }, svc);
  assert.deepEqual(calls, [
    ['preview', 'policy'],
    ['preview', 'all_unkept'],
    ['execute', { scope: 'policy', trigger: 'auto' }],
    ['execute', { scope: 'all_unkept', trigger: 'manual' }],
  ]);
});
