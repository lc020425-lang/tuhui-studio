/* Real concurrent Prisma dispatch/CAS and crash recovery. Run under unshare -n.
 * The barrier is INSIDE compareAndSet: all eight OS processes must already have
 * read the same prepared journal before ANY process is allowed to claim it.
 * This proves the DB primitive; tests/release-worker-crash.sh tests BullMQ. */
'use strict';
const assert = require('node:assert/strict');
const { fork, execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const wait = ms => new Promise(r => setTimeout(r, ms));
const rev = 'b'.repeat(64);
async function fixture(mode, taskId) {
  const { PrismaClient } = require('@prisma/client');
  const { PostgresDispatchStore } = require('../dist/services/paidDispatchStore');
  const { dispatchPaidRequest, DispatchHeldError } = require('../dist/services/paidDispatch');
  const db = new PrismaClient();
  const store = new PostgresDispatchStore(db);
  const cas = store.compareAndSet.bind(store);
  if (mode === 'race') store.compareAndSet = async (before, after) => {
    if (after.state === 'sending') {
      assert.equal(before.state,'prepared');
      await new Promise(resolve => { process.once('message', resolve); process.send({ready:true}); });
    }
    return cas(before, after);
  };
  try {
    await dispatchPaidRequest({ identity:{taskId,requestHash:'a'.repeat(64),channelRevision:rev},store,
      send: async requestId => {
        if (mode === 'crash') process.kill(process.pid,'SIGKILL');
        await db.$executeRaw`INSERT INTO fixture_calls (task,req) VALUES (${taskId},${requestId})`;
      }, classifyFailure:()=>({kind:'unknown'}) });
    process.send({result:'sent'});
  } catch(e) {
    if (!(e instanceof DispatchHeldError)) throw e;
    process.send({result:e.reason});
  } finally { await db.$disconnect(); process.disconnect(); }
}
async function main() {
  const id = 'draw-fixture-cas-'+randomUUID().slice(0,10);
  const sock = fs.mkdtempSync(path.join(os.tmpdir(),'draw-cas-')); fs.chmodSync(sock,0o755);
  const docker = (...args) => execFileSync('docker',args,{encoding:'utf8',timeout:45000}).trim();
  const sql = text => execFileSync('docker',['exec','-i',id,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','fixture'],{input:text,encoding:'utf8',timeout:25000}).trim();
  const children = new Set();
  async function ready(checkInit) {
    for(let i=0;i<100;i++){ if((!checkInit || docker('logs',id).includes('PostgreSQL init process complete')) && spawnSync('docker',['exec',id,'pg_isready','-U','postgres','-d','fixture']).status===0) return; await wait(300); }
    throw Error('fixture PG unavailable');
  }
  async function group(modes,task) {
    let readyCount=0; const participants=[];
    const promises=modes.map(mode=>new Promise((resolve,reject)=>{
      const child=fork(__filename,['--child',mode,task],{env:{PATH:process.env.PATH,HOME:os.tmpdir(),NODE_ENV:'test',RAYON_NUM_THREADS:'1',TOKIO_WORKER_THREADS:'1',UV_THREADPOOL_SIZE:'1',DATABASE_URL:`postgresql://postgres@localhost/fixture?host=${sock}&connection_limit=1`},stdio:['ignore','ignore','inherit','ipc']});
      participants.push(child); children.add(child); let result;
      child.on('message',msg=>{ if(msg.ready && ++readyCount===modes.length) for(const c of participants)c.send('claim'); if(msg.result)result=msg.result; });
      const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('CAS fixture timed out'));},35000);
      child.once('error',reject); child.once('exit',(code,signal)=>{clearTimeout(timer); children.delete(child);
        if(mode==='crash' && signal==='SIGKILL')resolve('killed');else if(code===0 && result)resolve(result);else reject(Error(`child exited ${code}/${signal}`)); });
    }));
    const results=await Promise.all(promises); if(modes[0]==='race')assert.equal(readyCount,8); return results;
  }
  try {
    docker('run','-d','--pull=never','--name',id,'--network','none','--memory','256m','--cpus','0.5','--pids-limit','64','--mount',`type=bind,src=${sock},dst=/var/run/postgresql`,'-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=fixture','postgres:16-alpine','-c','listen_addresses=','-c','max_connections=32');
    await ready(true);
    sql('CREATE TABLE "GeneratedImage"(id text primary key,status text not null default \'pending\');CREATE TABLE "GeneratedVideo"(id text primary key);CREATE TABLE fixture_calls(task text,req text);');
    sql(fs.readFileSync(path.join(__dirname,'../prisma/migrations/20261114090000_paid_protection_and_channel_pins/migration.sql'),'utf8'));
    sql(`INSERT INTO "GenerationChannelSnapshot"(revision,"keyId",ciphertext) VALUES ('${rev}','test','fixture'); INSERT INTO "GeneratedImage"(id) VALUES ('race'),('crash');`);
    const race=await group(Array(8).fill('race'),'race');
    assert.equal(race.filter(s=>s==='sent').length,1);assert.equal(race.filter(s=>s==='ownership_lost').length,7);
    assert.equal(sql(`SELECT count(*) FROM fixture_calls c JOIN "PaidImageDispatch" d ON c.req=d."requestId" WHERE c.task='race' AND d.state='accepted'`),'1');
    assert.deepEqual(await group(['crash'],'crash'),['killed']);
    for (const restart of [false,true]) {
      if(restart){docker('restart',id);await ready(false);}
      assert.equal(sql(`SELECT state FROM "PaidImageDispatch" WHERE "taskId"='crash'`),'sending');
      assert.deepEqual(await group(['replacement'],'crash'),['outcome_unknown']);
      assert.equal(sql(`SELECT count(*) FROM fixture_calls WHERE task='crash'`),'0');
    }
    console.log(JSON.stringify({passed:true,simultaneousPrepared:8,sent:1,casLosers:7,kill:'SIGKILL',replacementCalls:0,afterPgRestartCalls:0}));
  } finally { for(const c of children)c.kill('SIGKILL');spawnSync('docker',['rm','-fv',id]);fs.rmSync(sock,{recursive:true,force:true}); }
}
(process.argv[2]==='--child'?fixture(...process.argv.slice(3)):main()).catch(e=>{console.error(e);process.exitCode=1;if(process.connected)process.disconnect();});
