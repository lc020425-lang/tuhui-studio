'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  docker,
  loadRun,
  saveRun
} = require('./host.cjs');
const {
  helper
} = require('./provision.cjs');
const {
  inspectOwned,
  captureAndStop,
  baselineUnchanged
} = require('./exercise.cjs');
const {
  login,
  verifyProof
} = require('./http-checks.cjs');
async function main(run, keepForBrowser = false) {
  assert.equal(run.functionalFlowPassed, true);
  assert.equal(run.testServicesStopped, true);
  assert.ok(run.checks.every(x => x.passed));
  helper(run, 'refresh-test-code');
  const ids = {};
  for (const service of ['app', 'updater']) {
    const id = docker(run, ['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + run.project, '--filter', 'label=com.docker.compose.service=' + service]);
    assert.ok(id && !id.includes('\n'));
    inspectOwned(run, id);
    ids[service] = id;
  }
  let credentials, session;
  try {
    docker(run, ['start', ids.app, ids.updater]);
    run.testServicesStopped = false;
    saveRun(run);
    const deadline = Date.now() + 150000;
    let healthy = false;
    while (Date.now() < deadline) {
      if (docker(run, ['inspect', ids.app, '--format', '{{.State.Health.Status}}']) === 'healthy') {
        healthy = true;
        break;
      }
      await new Promise(r => setTimeout(r, 1500));
    }
    assert.equal(healthy, true, 'Real Docker HEALTHCHECK must become healthy');
    credentials = JSON.parse(helper(run, 'credentials', [], {
      capture: true
    }));
    const url = 'http://127.0.0.1:' + run.appPort;
    session = await login(url, credentials);
    const proof = await verifyProof(url, session, run.proof);
    assert.equal(proof.current.version, '0.0.4');
    const nodeVersion = docker(run, ['exec', ids.app, 'node', '--version']);
    run.dockerHealth = {
      verified: true,
      nodeVersion,
      at: new Date().toISOString(),
      proof
    };
    baselineUnchanged(run);
    run.acceptancePassed = true;
    delete run.remainingCheck;
    run.finishedAt = new Date().toISOString();
    saveRun(run);
    console.log('PASS: real Docker HEALTHCHECK healthy and version4 private data verified after restart. Node ' + nodeVersion);
  } finally {
    if (!keepForBrowser || !run.acceptancePassed) captureAndStop(run, [credentials?.password, session?.token]);else {
      run.browserCheckPending = true;
      saveRun(run);
    }
  }
}
if (require.main === module) main(loadRun(process.argv[2]), process.argv[3] === 'keep-for-browser').catch(e => {
  console.error(e.message);
  process.exitCode = 1;
});
