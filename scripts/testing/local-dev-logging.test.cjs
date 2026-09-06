'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Readable}=require('node:stream');
const modulePath=path.resolve(__dirname,'../local-dev-logging.cjs');
test('local launcher has a process-owned log sink rather than a PowerShell redirect reader',()=>{
 assert.ok(fs.existsSync(modulePath),'A process-owned log sink is missing');
 const script=fs.readFileSync(path.resolve(__dirname,'../local-dev.ps1'),'utf8');
 assert.ok(!script.includes('-RedirectStandardOutput'),'PowerShell redirection dies with its starting session');
});
test('redacts secrets split across chunks while preserving UTF-8 and final lines',async()=>{
 if(!fs.existsSync(modulePath)) return;
 const {createLogRedactor}=require(modulePath);const secret='synthetic-local-secret-value';const stream=createLogRedactor(()=>[secret]);let result='';
 stream.on('data',chunk=>{result+=chunk.toString()});
 const done=new Promise((resolve,reject)=>{stream.on('end',resolve);stream.on('error',reject)});
 const input=Buffer.from('测试 '+secret+'\nready '+secret+' completed');
 Readable.from([...input].map(byte=>Buffer.from([byte]))).pipe(stream);await done;
 assert.equal(result,'测试 [REDACTED]\nready [REDACTED] completed');
});
test('bounds incomplete lines without leaking boundary-spanning secrets',async()=>{
 if(!fs.existsSync(modulePath)) return;
 const {createLogRedactor}=require(modulePath);const secret='a-long-synthetic-secret-abcdef';let result='';const stream=createLogRedactor(()=>[secret]);stream.on('data',chunk=>result+=chunk.toString());
 const done=new Promise((resolve,reject)=>{stream.on('end',resolve);stream.on('error',reject)});
 const value='x'.repeat(8190)+secret+'y'.repeat(20000)+secret;
 Readable.from(Array.from({length:Math.ceil(value.length/19)},(_,i)=>value.slice(i*19,i*19+19))).pipe(stream);await done;
 assert.equal(result,value.split(secret).join('[REDACTED]'));
});
test('rejects logs outside the project-local log directory',()=>{
 if(!fs.existsSync(modulePath)) return;
 const {createLocalLogs}=require(modulePath);const root=fs.mkdtempSync(path.join(os.tmpdir(),'drawing-log-test-'));
 assert.throws(()=>createLocalLogs(root,'backend',path.join(root,'outside.log'),path.join(root,'.local/logs/err.log')),/local log/);
 assert.ok(!fs.existsSync(path.join(root,'outside.log')));
});
