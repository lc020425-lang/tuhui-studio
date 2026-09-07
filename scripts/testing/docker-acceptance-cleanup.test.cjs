'use strict';

const {
  test
} = require('node:test');
const assert = require('node:assert/strict');
const {
  captureAndStop
} = require('../docker-acceptance/exercise.cjs');
test('logging failure cannot prevent verified test services from stopping', () => {
  const calls = [],
    run = {
      id: 'aip-accept-20260907-abcdef123456',
      directory: 'ignored',
      baseline: []
    };
  let listed = 0;
  const io = {
    docker: (_r, args) => {
      calls.push(args);
      if (args[0] === 'ps') return listed++ === 0 ? 'app\nupdater' : '';
      if (args[0] === 'logs') throw Error('private diagnostic must not leak');
      return '';
    },
    inspect: (_r, id) => ({
      Id: id,
      Name: '/' + id,
      Config: {
        Labels: {
          'com.docker.compose.service': id
        }
      }
    }),
    writeLog: () => {},
    baseline: () => [],
    persist: () => {}
  };
  captureAndStop(run, [], io);
  assert.deepEqual(calls.filter(x => x[0] === 'stop').map(x => x[1]), ['updater', 'app']);
  assert.equal(run.testServicesStopped, true);
  assert.equal(run.cleanupDiagnostics.filter(x => x.stage === 'logs').length, 2);
  assert.ok(!JSON.stringify(run).includes('private diagnostic'));
});
