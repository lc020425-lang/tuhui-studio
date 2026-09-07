'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  loadRun,
  saveRun
} = require('./host.cjs');
const {
  helper
} = require('./provision.cjs');
const {
  baselineUnchanged
} = require('./exercise.cjs');
function finalize(run) {
  assert.equal(run.exerciseStarted, true);
  assert.equal(run.testServicesStopped, true);
  assert.equal(run.acceptancePassed, false);
  assert.equal(run.checks.length, 7);
  assert.ok(run.checks.every(x => x.passed));
  const evidence = {
    ...JSON.parse(helper(run, 'evidence', [], {
      capture: true
    })),
    ...JSON.parse(helper(run, 'evidence-data', [], {
      capture: true
    }))
  };
  assert.equal(evidence.current.version, '0.0.4');
  assert.equal(evidence.current.schemaFingerprint, run.releases.find(x => x.version === '0.0.4').schemaFingerprint);
  assert.equal(evidence.operation.phase, 'completed');
  assert.equal(evidence.operation.active, false);
  assert.equal(evidence.maintenance, false);
  assert.equal(evidence.permissions.token.mode, '440');
  assert.equal(evidence.permissions.token.uid, 1000);
  assert.equal(evidence.permissions.token.gid, 1000);
  assert.ok(evidence.backups.length >= 6);
  baselineUnchanged(run);
  fs.writeFileSync(path.join(run.directory, 'updater-evidence.json'), JSON.stringify(evidence, null, 2));
  run.acceptanceDiagnostics = [...(run.acceptanceDiagnostics || []), {
    stage: 'evidence-helper',
    resolved: true,
    reason: 'Control files read as UID0/GID1000; backup names read separately as UID1000 without broad DAC capabilities.'
  }];
  run.previousFailure = run.failure;
  delete run.failure;
  run.acceptancePassed = true;
  run.finishedAt = new Date().toISOString();
  saveRun(run);
  console.log('PASS: complete retained Linux update/rollback evidence, six snapshots, correct token ownership, original containers unchanged.');
}
if (require.main === module) {
  try {
    finalize(loadRun(process.argv[2]));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
module.exports = {
  finalize
};
