'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const guard = path.join(__dirname, 'offline-network.cjs');

test('guard binds fixtures to loopback and permits only their ports, without contacting external hosts', () => {
  const probe = `const net=require('node:net'),assert=require('node:assert/strict');
  net.Socket.prototype.connect=function(){throw new Error('OWNED_CONNECT_ALLOWED');};
  require(${JSON.stringify(guard)});
  assert.throws(()=>net.connect(443,'provider.invalid'),/OFFLINE_TEST_GUARD/);
  assert.throws(()=>net.connect(8787,'127.0.0.1'),/OFFLINE_TEST_GUARD/);
  const server=net.createServer();server.listen(0,()=>{
    assert.equal(server.address().address,'127.0.0.1');
    assert.throws(()=>net.connect(server.address().port,'127.0.0.1'),/OWNED_CONNECT_ALLOWED/);
    server.close(()=>console.log('guard verified'));
  });`;
  const result = spawnSync(process.execPath, ['-e', probe], { encoding: 'utf8', timeout: 10000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /guard verified/);
});
