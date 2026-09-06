'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
test('an explicitly missing test does not get masked by another matching test',()=>{
 const result=spawnSync(process.execPath,[path.join(root,'scripts/test-local.cjs'),'frontend','tests/workflowRecovery.test.ts','tests/definitely-missing-fixture.test.ts'],{cwd:root,encoding:'utf8',timeout:15000});
 assert.notEqual(result.status,0,'missing requested file must fail before tests execute');
 assert.match(result.stderr,/Requested test file is missing or unsafe/);
});
