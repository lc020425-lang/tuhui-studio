'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
test('an explicitly missing test does not get masked by another matching test',()=>{
 const result=spawnSync(process.execPath,[path.join(root,'scripts/test-local.cjs'),'frontend','tests/workflowRecovery.test.ts','tests/definitely-missing-fixture.test.ts'],{cwd:root,encoding:'utf8',timeout:15000});
 assert.notEqual(result.status,0,'missing requested file must fail before tests execute');
 assert.match(result.stderr,/Requested test file is missing or unsafe/);
});

test('failed suites expose the diagnostic before the stack tail while keeping fixture secrets redacted',()=>{
 const fs=require('node:fs'),os=require('node:os');
 const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'aip-runner-output-'));
 fs.mkdirSync(path.join(fixture,'scripts/testing'),{recursive:true});
 fs.mkdirSync(path.join(fixture,'backend/node_modules/vitest'),{recursive:true});
 for(const name of ['test-local.cjs','testing/process-environment.cjs','testing/offline-network.cjs']) {
  fs.copyFileSync(path.join(root,'scripts',name),path.join(fixture,'scripts',name),fs.constants.COPYFILE_EXCL);
 }
 fs.writeFileSync(path.join(fixture,'backend/node_modules/vitest/vitest.mjs'),`
  console.error('DIAGNOSTIC: transaction failed before its final stack frames');
  for(const key of ['JWT_SECRET','API_CONFIG_ENCRYPTION_KEY','ADMIN_PASSWORD']) console.error(key+'='+process.env[key]);
  for(let i=0;i<30;i++) console.error('stack frame '+i);
  process.exitCode=1;
 `,{flag:'wx'});
 const result=spawnSync(process.execPath,[path.join(fixture,'scripts/test-local.cjs'),'backend'],{cwd:fixture,encoding:'utf8',timeout:15000});
 assert.equal(result.status,1);
 assert.match(result.stdout,/DIAGNOSTIC: transaction failed/);
 for(const key of ['JWT_SECRET','API_CONFIG_ENCRYPTION_KEY','ADMIN_PASSWORD']) assert.match(result.stdout,new RegExp(key+'=\\[REDACTED\\]'));
 assert.doesNotMatch(result.stdout,/(?:JWT_SECRET|API_CONFIG_ENCRYPTION_KEY|ADMIN_PASSWORD)=(?!\[REDACTED\])[^\s]+/);
 const run=fs.readdirSync(path.join(fixture,'.local/test-runs'))[0];
 const log=fs.readFileSync(path.join(fixture,'.local/test-runs',run,'backend.log'),'utf8');
 assert.match(log,/DIAGNOSTIC: transaction failed/);
 assert.doesNotMatch(log,/(?:JWT_SECRET|API_CONFIG_ENCRYPTION_KEY|ADMIN_PASSWORD)=(?!\[REDACTED\])[^\s]+/);
});
