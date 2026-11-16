'use strict';
// Invoked by tests/migration-postgres.py --with-video-archive. Only a disposable
// socket DB and loopback HTTP. Two independent Node processes compete on the
// real Prisma claim with the same pre-claim snapshot. No production credentials.
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const url = new URL(process.env.DATABASE_URL || 'file:/');
assert.equal(url.pathname, '/offline'); assert.equal(url.hostname, 'localhost');
const socketDir = url.searchParams.get('host') || '';
assert.match(socketDir, /^\/tmp\/draw-offline-pg-[\w-]+\/socket$/);
const socketRoot = fs.lstatSync(path.dirname(socketDir));
assert(socketRoot.isDirectory() && socketRoot.uid === process.getuid() && (socketRoot.mode & 0o077) === 0,
  'the socket must be inside the fixture user’s private directory');
assert(Object.values(os.networkInterfaces()).flat().every(addr => addr.internal), 'use loopback-only unshare -n');
assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.VIDEO_CHANNEL_PINNING, 'true');
assert.equal(process.env.DOTENV_CONFIG_PATH, os.devNull);
const { prisma } = require('../../dist/utils/prisma');
const { videoRouter, reconcileExistingVideo } = require('../../dist/routes/video');
const { recoveryWhere } = require('../../dist/services/videoRecovery');
const { imageChannelVault } = require('../../dist/services/paidImageRuntime');
const { localDayBounds } = require('../../dist/services/generationQuota');
const jwt = require('jsonwebtoken'), express = require('express');

async function fixtureWorker(id) {
  const row = await prisma.generatedVideo.findUniqueOrThrow({ where: {id} });
  const go = once(process, 'message'); process.send({ ready: true, attempts: row.archiveAttempts });
  await go;
  const after = await reconcileExistingVideo(row);
  process.send({ finished: true, attempts: after.archiveAttempts });
}
const children = new Set();
function replica(id) {
  const c = fork(__filename,['--replica',id],{stdio:['ignore','ignore','inherit','ipc']}); children.add(c);
  const ready = once(c,'message').then(([m])=>{assert(m.ready);return m.attempts});
  const exit = once(c,'exit').then(([code,signal])=>{children.delete(c);return {code,signal}});
  return {go:()=>c.send('go'),kill:()=>c.kill('SIGKILL'),ready,exit};
}
async function healthyExit(r) { assert.deepEqual(await r.exit,{code:0,signal:null}); }
const servers=[];
async function bind(s) { s.listen(0,'127.0.0.1'); await once(s,'listening'); servers.push(s); return 'http://127.0.0.1:'+s.address().port; }
async function proof() {
  const calls=[]; let crashSeen; const crashing=new Promise(r=>{crashSeen=r}); let respondTransient=false;
  const origin=await bind(http.createServer(async(req,res)=>{
    calls.push({method:req.method, path:req.url.split('?')[0], pinned:req.headers.authorization==='Bearer fixture-original'});
    if(req.url.startsWith('/asset/crash')) { crashSeen();return; }
    if(req.url.startsWith('/asset/lost')) { await sleep(400);res.writeHead(404).end();return; }
    if(req.url.startsWith('/asset/transient') && !respondTransient) {res.writeHead(503).end();return;}
    res.writeHead(200,{'content-type':'video/mp4'}).end('offline media bytes');
  }));
  const user=await prisma.user.create({data:{username:'archive-'+randomUUID(),password:'fixture-only'}});
  const other=await prisma.user.create({data:{username:'archive-'+randomUUID(),password:'fixture-only'}});
  const q=await prisma.userDailyGenerationQuota.create({data:{userId:user.id,date:localDayBounds().date,count:17}});
  const provider='custom-'+randomUUID(), model='fixture-video';
  const revision=await imageChannelVault().capture({provider,model,baseUrl:origin+'/v1',apiKey:'fixture-original',proxyUrl:null,protocol:'grok-video'});
  // Mutable config points elsewhere, disabled. A pinned archive must not consult it.
  await prisma.apiConfig.create({data:{provider,models:JSON.stringify([model]),apiKey:'fixture-replacement',baseUrl:'http://127.0.0.1:1/wrong',isActive:false,apiProtocol:'grok-video'}});
  const create=async(name,override={},pin=true)=>{
    const data={id:randomUUID(),userId:user.id,provider,model,prompt:'synthetic archive fixture',status:'completed',acceptanceState:'reconciled',remoteTaskId:randomUUID(),completedAt:new Date(),videoUrl:origin+'/asset/'+name+'?private=archive-fixture',...override};
    const row=await prisma.generatedVideo.create({data}); if(pin)await prisma.videoChannelPin.create({data:{videoId:row.id,revision}});return row;
  };
  const lost=await create('lost');const transient=await create('transient');
  const crash=await create('crash',{archiveAttempts:4});
  const held=await create('manual',{id:process.env.VIDEO_ARCHIVE_MANUAL_REVIEW_IDS},false);
  const queued=await create('queued',{id:process.env.VIDEO_MANUAL_REVIEW_IDS,status:'queued',acceptanceState:'accepted',completedAt:null,videoUrl:''},false);
  const legacy=await create('legacy',{createdAt:new Date('2018-11-01T00:00:00Z')},false);
  const count=await prisma.generatedVideo.count();
  const app=express();app.use('/api/videos',videoRouter);app.use((e,req,res,next)=>res.status(e.statusCode||500).json({error:'fixture error'}));
  const api=await bind(http.createServer(app));
  async function get(id='',who=user){
    const token=jwt.sign({userId:who.id,tokenVersion:who.tokenVersion,tokenType:'user'},process.env.JWT_SECRET,{expiresIn:'5m'});
    const res=await fetch(api+'/api/videos/'+id,{headers:{Authorization:'Bearer '+token}});const data=await res.json();
    if(res.ok)assert.equal(res.headers.get('cache-control'),'no-store');assert(!JSON.stringify(data).includes('archive-fixture'));
    return {status:res.status,data};
  }
  const read=id=>prisma.generatedVideo.findUniqueOrThrow({where:{id}});
  for(let i=0;i<3;i++){
    const list=await get();assert.equal(list.status,200);assert.equal(list.data.items.length,6);
    for(const v of [lost,held,queued]){const h=await get(v.id);assert.equal(h.status,200);assert.equal(h.data.videoUrl,'');assert(!('archiveSourceUrl' in h.data));}
  }
  assert.equal((await get(lost.id,other)).status,404);assert.equal(calls.length,0);
  for(const v of [lost,held,queued])assert.deepEqual(await read(v.id),v);
  const due=async()=> (await prisma.generatedVideo.findMany({where:recoveryWhere(),select:{id:true}})).map(x=>x.id);
  assert(!(await due()).includes(held.id));assert(!(await due()).includes(queued.id));
  await reconcileExistingVideo(held);assert.deepEqual(await read(held.id),held);
  await reconcileExistingVideo(legacy);assert.equal((await read(legacy.id)).archiveErrorCode,'CHANNEL_UNAVAILABLE');assert.equal(calls.length,0);
  const reps=[replica(lost.id),replica(lost.id)];assert.deepEqual(await Promise.all(reps.map(r=>r.ready)),[0,0]);reps.forEach(r=>r.go());await Promise.all(reps.map(healthyExit));
  assert.equal(calls.filter(c=>c.path==='/asset/lost').length,1);
  const l=await read(lost.id);assert.equal(l.archiveReviewRequired,true);assert.equal(l.archiveErrorCode,'HTTP_404');assert.equal(l.archiveAttempts,1);assert.equal(l.archiveNextAttemptAt,null);
  for(const k of ['status','acceptanceState','completedAt','remoteTaskId','videoUrl'])assert.deepEqual(l[k],lost[k]);
  const h=await get(lost.id);assert.equal(h.data.mediaState,'needs_review');assert.equal(h.data.videoUrl,'');
  assert(!(await due()).includes(lost.id));const restart=replica(lost.id);await restart.ready;restart.go();await healthyExit(restart);assert.equal(calls.length,1);
  await reconcileExistingVideo(transient);const t=await read(transient.id);assert.equal(t.archiveReviewRequired,false);assert.equal(t.archiveErrorCode,'HTTP_503');assert(t.archiveNextAttemptAt>new Date());
  await reconcileExistingVideo(t);assert.equal(calls.length,2);assert(!(await due()).includes(t.id));
  // Advance fixture eligibility only, never touch application/production timestamps.
  await prisma.generatedVideo.update({where:{id:t.id},data:{archiveNextAttemptAt:new Date(0)}});respondTransient=true;
  await reconcileExistingVideo(await read(t.id));const local=await read(t.id);assert.equal(local.archiveSourceUrl,transient.videoUrl);assert.equal(local.archiveAttempts,2);assert.equal(local.archiveErrorCode,null);assert(local.videoUrl.startsWith('/videos/'));assert.equal(fs.readFileSync(path.join(process.env.VIDEO_UPLOAD_DIR,path.basename(local.videoUrl)),'utf8'),'offline media bytes');
  const result=await get(t.id);assert.equal(result.data.mediaState,'available');assert(result.data.videoUrl.includes('access_token='));assert(!('archiveSourceUrl' in result.data));
  const dying=replica(crash.id);assert.equal(await dying.ready,4);dying.go();await crashing;dying.kill();assert.equal((await dying.exit).signal,'SIGKILL');
  assert.equal((await read(crash.id)).archiveAttempts,5);assert.equal(calls.length,4);
  await prisma.generatedVideo.update({where:{id:crash.id},data:{pollLeaseUntil:new Date(0)}});const next=replica(crash.id);await next.ready;next.go();await healthyExit(next);
  assert.equal(calls.length,4);assert(!(await due()).includes(crash.id));assert.equal((await get(crash.id)).data.mediaState,'needs_review');
  assert.equal(await prisma.generatedVideo.count(),count);assert.deepEqual(await prisma.userDailyGenerationQuota.findUniqueOrThrow({where:{id:q.id}}),q);
  assert.deepEqual(await read(queued.id),queued);assert.deepEqual(await read(held.id),held);assert(calls.every(c=>c.method==='GET'&&c.pinned));
  console.log(JSON.stringify({passed:true,scope:'isolated PostgreSQL + real routers/replicas + loopback fixture',historyDownloads:0,simultaneous404Claims:2,notFoundDownloads:1,afterRestartRetries:0,transientThenAvailable:true,finalAttemptCrashHeld:true,quotaUnchanged:true,realProviderCalls:0}));
}
(async()=>{
 const child=process.argv[2]==='--replica';
 const timeout=setTimeout(()=>{console.error('archive proof deadline');for(const c of children)c.kill('SIGKILL');process.exit(1)},60000);
 try { if(child)await fixtureWorker(process.argv[3]);else await proof(); }
 catch(e){console.error(e);process.exitCode=1;}
 finally { for(const c of children)c.kill('SIGKILL');for(const s of servers){s.closeAllConnections();s.close();}await prisma.$disconnect();if(process.connected)process.disconnect();clearTimeout(timeout); }
})();
