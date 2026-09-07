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
  assertOwnedContainer
} = require('./safety.cjs');
const {
  helper
} = require('./provision.cjs');
const {
  login,
  createProof,
  verifyProof
} = require('./http-checks.cjs');
async function waitFor(work, label, timeout = 150000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const result = await work();
      if (result) return result;
    } catch (error) {
      if (error?.fatal) throw error;
    }
    await new Promise(r => setTimeout(r, 750));
  }
  throw Error('Timed out: ' + label);
}
function serviceId(run, service) {
  const ids = docker(run, ['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + run.project, '--filter', 'label=com.docker.compose.service=' + service]).split(/\s+/).filter(Boolean);
  assert.equal(ids.length, 1, 'Expected one fixture ' + service);
  return ids[0];
}
function inspectOwned(run, id) {
  const info = JSON.parse(docker(run, ['inspect', '--format', '{"Id":{{json .Id}},"Name":{{json .Name}},"Config":{"Labels":{{json .Config.Labels}},"User":{{json .Config.User}}},"Mounts":{{json .Mounts}},"Ports":{{json .NetworkSettings.Ports}},"CapDrop":{{json .HostConfig.CapDrop}}}', id]));
  assertOwnedContainer(info, run.id, run.baseline.map(x => x.Id));
  return info;
}
function baselineUnchanged(run) {
  const after = run.baseline.map(before => JSON.parse(docker(run, ['inspect', '--format', '{"Id":{{json .Id}},"Name":{{json .Name}},"Image":{{json .Image}},"State":{{json .State.Status}},"StartedAt":{{json .State.StartedAt}},"FinishedAt":{{json .State.FinishedAt}}}', before.Id])));
  assert.deepEqual(after, run.baseline, 'Original containers changed; do not try to repair their state');
  return after;
}
function captureAndStop(run, needles = [], io = {}) {
  const call = io.docker || docker,
    inspect = io.inspect || inspectOwned,
    write = io.writeLog || ((file, body) => fs.writeFileSync(file, body)),
    baseline = io.baseline || baselineUnchanged,
    persist = io.persist || saveRun;
  const diagnostics = [],
    owned = [];
  const ids = call(run, ['ps', '-aq', '--filter', 'label=com.ai-drawing.acceptance=' + run.id]).split(/\s+/).filter(Boolean);
  for (const id of ids) {
    try {
      owned.push(inspect(run, id));
    } catch {
      diagnostics.push({
        stage: 'ownership',
        id
      });
    }
  }
  owned.sort((a, b) => (a.Config.Labels['com.docker.compose.service'] === 'updater' ? -1 : 0) - (b.Config.Labels['com.docker.compose.service'] === 'updater' ? -1 : 0));
  for (const info of owned) {
    try {
      let raw = call(run, ['logs', '--tail', '500', info.Id], {
        timeout: 15000,
        combineOutput: true
      });
      for (const value of needles) if (value) raw = raw.split(value).join('[REDACTED]');
      raw = raw.replace(/(authorization|password|secret|api.?key)\s*[:=]\s*[^,\r\n]+/gi, '[REDACTED FIELD]');
      write(path.join(run.directory, info.Name.slice(1) + '.log'), raw);
    } catch {
      diagnostics.push({
        stage: 'logs',
        id: info.Id
      });
    }
    try {
      call(run, ['stop', info.Id], {
        timeout: 120000
      });
    } catch {
      diagnostics.push({
        stage: 'stop',
        id: info.Id
      });
    }
  }
  const running = call(run, ['ps', '-q', '--filter', 'label=com.ai-drawing.acceptance=' + run.id]);
  run.testServicesStopped = running === '';
  run.cleanupDiagnostics = diagnostics;
  run.originalContainersAfter = baseline(run);
  persist(run);
  if (!run.testServicesStopped || diagnostics.some(x => x.stage === 'ownership' || x.stage === 'stop')) throw Error('Some acceptance resources could not be safely stopped; see receipt');
}
async function exercise(run) {
  if (!run.provisioned || run.exerciseStarted) throw Error('Expected a provisioned, never-exercised fresh run');
  run.exerciseStarted = true;
  run.checks = [];
  saveRun(run);
  const base = 'http://127.0.0.1:' + run.appPort;
  let session, credential;
  const mark = (name, evidence) => {
    run.checks.push({
      name,
      passed: true,
      at: new Date().toISOString(),
      ...evidence
    });
    saveRun(run);
    console.log('PASS:', name);
  };
  try {
    await waitFor(async () => {
      const r = await fetch(base + '/api/health', {
        signal: AbortSignal.timeout(3000)
      });
      return r.ok && (await r.json()).version === '0.0.1';
    }, 'initial app health');
    credential = JSON.parse(helper(run, 'credentials', [], {
      capture: true
    }));
    session = await login(base, credential);
    async function api(route, method = 'GET', body) {
      const response = await fetch(base + route, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: 'Bearer ' + session.token,
          ...(body ? {
            'Content-Type': 'application/json'
          } : {})
        },
        ...(body ? {
          body: JSON.stringify(body)
        } : {})
      });
      const value = await response.json();
      if (response.status === 401 || response.status === 403) {
        const e = Error('Fixture session/administrator continuity failed');
        e.fatal = true;
        throw e;
      }
      return {
        code: response.status,
        value
      };
    }
    const status = async () => {
      const r = await api('/api/admin/updates');
      assert.equal(r.code, 200);
      return r.value;
    };
    await waitFor(async () => {
      const s = await status();
      return s.updater.available && s.current.version === '0.0.1' && s;
    }, 'updater bridge');
    const appBefore = inspectOwned(run, serviceId(run, 'app')),
      updaterBefore = inspectOwned(run, serviceId(run, 'updater'));
    assert.ok(!appBefore.Mounts.some(x => x.Source.includes('docker.sock')));
    assert.ok(Object.values(appBefore.Ports).flat().every(x => !x || x.HostIp === '127.0.0.1'));
    assert.ok(Object.values(updaterBefore.Ports).every(x => x === null));
    assert.equal(updaterBefore.Config.User, '0:1000');
    assert.ok(updaterBefore.CapDrop.includes('ALL'));
    mark('real Linux startup, isolated ports and updater permissions', {
      appId: appBefore.Id,
      updaterId: updaterBefore.Id
    });
    const proof = await createProof(base, session);
    run.proof = proof;
    saveRun(run);
    mark('real admin login and private asset creation', await verifyProof(base, session, proof));
    async function transition(kind, version) {
      const start = await api('/api/admin/updates/' + kind, 'POST', {
        version
      });
      assert.equal(start.code, 202);
      const id = start.value.operation.id;
      const done = await waitFor(async () => {
        const s = await status();
        if (s.operation?.id !== id || s.operation.active) return false;
        if (s.operation.phase !== 'completed') {
          const e = Error('Fixture update failed at ' + s.operation.phase);
          e.fatal = true;
          throw e;
        }
        return s;
      }, kind + ' ' + version);
      assert.equal(done.current.version, version);
      assert.equal(inspectOwned(run, serviceId(run, 'updater')).Id, updaterBefore.Id);
      return done;
    }
    assert.equal((await api('/api/admin/updates/check', 'POST', {})).code, 200);
    await transition('upgrade', '0.0.2');
    const second = inspectOwned(run, serviceId(run, 'app'));
    assert.notEqual(second.Id, appBefore.Id);
    assert.equal(await (await fetch(base + '/acceptance-version.txt')).text(), 'fixture-0.0.2');
    mark('upgrade replaces only app and preserves private data', await verifyProof(base, session, proof));
    await transition('rollback', '0.0.1');
    mark('compatible image rollback preserves DB and original bytes', await verifyProof(base, session, proof));
    await transition('upgrade', '0.0.2');
    helper(run, 'select', ['0.0.3']);
    await api('/api/admin/updates/check', 'POST', {});
    const faultStart = await api('/api/admin/updates/upgrade', 'POST', {
      version: '0.0.3'
    });
    assert.equal(faultStart.code, 202);
    await waitFor(async () => {
      const s = await status();
      return s.operation?.id === faultStart.value.operation.id && s.operation.phase === 'health' && s.operation.active;
    }, 'fault health gate');
    await waitFor(async () => {
      const s = await status();
      return s.current.version === '0.0.3';
    }, 'fault fixture ready');
    const faultApp = inspectOwned(run, serviceId(run, 'app'));
    assert.equal((await fetch(base + '/api/health')).status, 503);
    assert.equal((await api('/api/assets', 'POST', {})).code, 503);
    inspectOwned(run, updaterBefore.Id);
    docker(run, ['restart', updaterBefore.Id], {
      timeout: 60000
    });
    const interrupted = await waitFor(async () => {
      const s = await status();
      return s.operation?.phase === 'interrupted' && s.operation.recoveryRequired === true && s;
    }, 'durable interrupted state');
    assert.equal(inspectOwned(run, serviceId(run, 'app')).Id, faultApp.Id);
    assert.equal(interrupted.rollback.version, '0.0.2');
    mark('real unhealthy image, maintenance blocks writes and updater restart does not replay replacement');
    await transition('rollback', '0.0.2');
    mark('explicit recovery after updater restart preserves assets', await verifyProof(base, session, proof));
    helper(run, 'select', ['0.0.4']);
    await api('/api/admin/updates/check', 'POST', {});
    const fourth = await transition('upgrade', '0.0.4');
    assert.equal(fourth.rollback.available, false);
    const rejected = await api('/api/admin/updates/rollback', 'POST', {
      version: '0.0.2'
    });
    assert.equal(rejected.code, 409);
    assert.equal(rejected.value.code, 'ROLLBACK_UNSAFE');
    mark('real additional migration accepted, cross-schema rollback refused', await verifyProof(base, session, proof));
    const finalApp = inspectOwned(run, serviceId(run, 'app'));
    await waitFor(() => docker(run, ['inspect', finalApp.Id, '--format', '{{.State.Health.Status}}']) === 'healthy', 'final Docker HEALTHCHECK', 120000);
    run.dockerHealth = { verified: true, nodeVersion: docker(run, ['exec', finalApp.Id, 'node', '--version']), at: new Date().toISOString() };
    const evidence = {
      ...JSON.parse(helper(run, 'evidence', [], {
        capture: true
      })),
      ...JSON.parse(helper(run, 'evidence-data', [], {
        capture: true
      }))
    };
    assert.equal(evidence.permissions.token.mode, '440');
    assert.equal(evidence.permissions.token.uid, 1000);
    assert.equal(evidence.permissions.token.gid, 1000);
    assert.equal(evidence.maintenance, false);
    assert.ok(evidence.backups.length >= 6);
    fs.writeFileSync(path.join(run.directory, 'updater-evidence.json'), JSON.stringify(evidence, null, 2));
    baselineUnchanged(run);
    run.acceptancePassed = true;
    run.finishedAt = new Date().toISOString();
    saveRun(run);
  } catch (e) {
    run.acceptancePassed = false;
    run.failure = String(e.message).slice(0, 400);
    saveRun(run);
    throw e;
  } finally {
    captureAndStop(run, [credential?.password, session?.token]);
  }
  console.log('Real container acceptance finished. Original containers unchanged; test data/volumes retained and only test services stopped.');
}
if (require.main === module) {
  exercise(loadRun(process.argv[2])).catch(e => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
module.exports = {
  exercise,
  captureAndStop,
  baselineUnchanged,
  inspectOwned
};
