/* Runs ONLY inside the disposable --internal Docker fixture. Real API router,
 * Prisma/PostgreSQL, Redis/BullMQ, two OS worker processes, real HTTP fake provider.
 * No monkeypatches to production modules and no external provider credentials. */
'use strict';
const assert=require('node:assert/strict');
const http=require('node:http');
const {fork}=require('node:child_process');
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
if(process.env.RELEASE_FIXTURE!=='true'||!process.env.DATABASE_URL.includes('@fixture-db:'))throw Error('isolated fixture only');
const {prisma}=require('/app/backend/dist/utils/prisma');
const {encryptApiKey}=require('/app/backend/dist/utils/apiKeyCrypto');
const {createApp}=require('/app/backend/dist/app');
const queue=require('/app/backend/dist/queue/generationQueue');
const {getLiveGenerationWorkerSchemas}=require('/app/backend/dist/queue/workerHeartbeat');
const {localDayBounds}=require('/app/backend/dist/services/generationQuota');
const jwt=require('/app/backend/node_modules/jsonwebtoken');
const sharp=require('/app/backend/node_modules/sharp');
const workers=new Set();const calls=[];const results=[];let fixture,api;
const wait=async(fn,label,ms=95000)=>{const end=Date.now()+ms;do{const value=await fn();if(value)return value;await sleep(300);}while(Date.now()<end);throw Error('deadline: '+label)};
function worker(protectedMode=true){
 const child=fork('/app/backend/dist/worker.js',[],{cwd:'/app/backend',env:{...process.env,PAID_IMAGE_PROTECTION:String(protectedMode),GENERATION_WORKER_ID:randomUUID(),LOG_TO_FILES:'false',RAYON_NUM_THREADS:'1',UV_THREADPOOL_SIZE:'1'},stdio:['ignore','ignore','inherit','ipc']});
 workers.add(child);child.once('exit',()=>workers.delete(child));return child;
}
async function stop(child,signal='SIGTERM'){if(child.exitCode!==null||child.signalCode)return;const exit=new Promise(r=>child.once('exit',r));child.kill(signal);await exit;}
async function main(){
 const png=await sharp({create:{width:8,height:8,channels:3,background:'#75b2de'}}).png().toBuffer();
 fixture=http.createServer(async(req,res)=>{
  if(req.method!=='POST'||req.url!=='/v1/images/generations'){res.writeHead(404).end();return;}
  let text='';for await(const chunk of req)text+=chunk;
  const body=JSON.parse(text);calls.push({prompt:body.prompt,auth:req.headers.authorization,key:req.headers['idempotency-key']});
  if(body.prompt.includes('crash-after-send'))return; // upstream accepted; no answer until process dies
  if(body.prompt.includes('ambiguous-503')){res.writeHead(503,{'content-type':'application/json'}).end(JSON.stringify({error:'fixture ambiguous'}));return;}
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({data:[{b64_json:png.toString('base64')}]}));
 });
 await new Promise(r=>fixture.listen(5555,'127.0.0.1',r));
 const user=await prisma.user.create({data:{username:'fixture-'+randomUUID(),password:'fixture-only',dailyGenerationQuota:1000}});
 const provider='custom-'+randomUUID();const originalKey='fixture-original-key';const model='fixture-image';
 const config=await prisma.apiConfig.create({data:{provider,model:undefined,models:JSON.stringify([model]),apiProtocol:'openai-images',apiKey:encryptApiKey(originalKey,provider),baseUrl:'http://127.0.0.1:5555/v1',isActive:true,capabilities:JSON.stringify({[model]:{textToImage:true,imageToImage:true}})}});
 await prisma.siteConfig.createMany({data:[{key:'max_daily_gen',value:'1000'},{key:'ai_concurrency_limit',value:'2'}],skipDuplicates:true});
 api=createApp().listen(3001,'127.0.0.1');await new Promise(r=>api.once('listening',r));
 const token=jwt.sign({userId:user.id,tokenVersion:0,tokenType:'user'},process.env.JWT_SECRET,{expiresIn:'1h'});
 const headers={authorization:'Bearer '+token,'content-type':'application/json'};
 async function submit(prompt,key=randomUUID()){
  const res=await fetch('http://127.0.0.1:3001/api/generate',{method:'POST',headers,body:JSON.stringify({prompt,provider,model,width:1024,height:1024,idempotencyKey:key})});const body=await res.json();assert.equal(res.status,200,JSON.stringify(body));return body;
 }
 async function state(id,status){return wait(()=>prisma.generatedImage.findUnique({where:{id}}).then(r=>r?.status===status&&r),status);}
 const current=worker();await wait(async()=> (await getLiveGenerationWorkerSchemas()).some(x=>x.version===2),'worker v2');
 // Config changes while queued cannot change endpoint/key/protocol for old work.
 await queue.getGenerationQueue().pause();const first=await submit('pinned-fixture');
 const durable=await prisma.generatedImage.findUniqueOrThrow({where:{id:first.id}});
 assert.equal(durable.schemaVersion,2);assert.match(JSON.parse(durable.jobPayload).channelRevision,/^[a-f0-9]{64}$/);assert(!durable.jobPayload.includes(originalKey));
 await prisma.apiConfig.update({where:{id:config.id},data:{isActive:false,baseUrl:'http://127.0.0.1:1/changed',apiKey:encryptApiKey('replacement-key',provider)}});
 await queue.getGenerationQueue().resume();const completed=await state(first.id,'completed');
 assert(completed.imageUrl.startsWith('/uploads/'));assert.equal(calls.length,1);assert.equal(calls[0].auth,'Bearer '+originalKey);
 const j=await prisma.paidImageDispatch.findUniqueOrThrow({where:{taskId:first.id}});assert.equal(j.state,'accepted');assert.equal(j.requestId,calls[0].key);
 const {claimImageForHardDeletion}=require('/app/backend/dist/services/paidCleanupGuard');
 await assert.rejects(()=>claimImageForHardDeletion(prisma,first.id),e=>e.statusCode===409);
 assert(fs.existsSync('/data'+completed.imageUrl));assert.equal((await prisma.generatedImage.findUniqueOrThrow({where:{id:first.id}})).status,'completed');
 results.push('API -> durable v2 -> worker -> original pinned HTTP credentials -> stored image; hard-delete preserves evidence/files');
 await prisma.apiConfig.update({where:{id:config.id},data:{isActive:true,baseUrl:'http://127.0.0.1:5555/v1',apiKey:encryptApiKey(originalKey,provider)}});
 const second=worker();await wait(async()=> (await getLiveGenerationWorkerSchemas()).filter(x=>x.version===2).length===2,'second worker');
 const idem=randomUUID();const same=await Promise.all([submit('idempotent-race',idem),submit('idempotent-race',idem)]);assert.equal(same[0].id,same[1].id);await state(same[0].id,'completed');assert.equal(calls.filter(c=>c.prompt.includes('idempotent-race')).length,1);
 const ambiguous=await submit('ambiguous-503');await state(ambiguous.id,'needs_review');await sleep(7000);assert.equal(calls.filter(c=>c.prompt.includes('ambiguous-503')).length,1);
 const day=localDayBounds().date;const reserved=async()=> (await prisma.userDailyGenerationQuota.findUniqueOrThrow({where:{userId_date:{userId:user.id,date:day}}})).count;
 assert.equal(await reserved(),3);results.push('two real workers; duplicate API submissions reserve/send once; HTTP503 stays review with quota intact');
 await stop(second);await sleep(500);
 // Kill the only worker after the fake provider has observed the POST.
 const killed=await submit('crash-after-send');await wait(()=>calls.some(c=>c.prompt.includes('crash-after-send')),'upstream observed POST');
 await stop(current,'SIGKILL');assert.equal((await prisma.paidImageDispatch.findUniqueOrThrow({where:{taskId:killed.id}})).state,'sending');
 const replacement=worker();await state(killed.id,'needs_review');await sleep(4000);
 assert.equal(calls.filter(c=>c.prompt.includes('crash-after-send')).length,1);assert.equal(await reserved(),4);
 assert.equal((await prisma.paidImageDispatch.findUniqueOrThrow({where:{taskId:killed.id}})).state,'sending');
 results.push('SIGKILL after upstream accepted -> actual BullMQ stalled recovery -> review, zero replay/refund');
 // Manually reviewed no-charge task releases quota exactly once and survives user deletion.
 const {resolvePaidImageReview}=require('/app/backend/dist/services/paidImageReview');
 const input={taskId:ambiguous.id,adminId:'fixture-admin',decision:'confirmed_no_charge',evidence:'fixture billing explicitly confirms no charge'};
 const reviews=await Promise.allSettled([resolvePaidImageReview(prisma,input),resolvePaidImageReview(prisma,input)]);assert.equal(reviews.filter(r=>r.status==='fulfilled').length,1);assert.equal(await reserved(),3);
 await resolvePaidImageReview(prisma,{...input,taskId:killed.id,decision:'confirmed_charged_unrecoverable'});assert.equal(await reserved(),3);
 const {deleteAccount}=require('/app/backend/dist/services/accountDeletion');await deleteAccount(user.id);
 assert.equal(await prisma.paidImageReview.count({where:{taskId:{in:[ambiguous.id,killed.id]}}}),2);assert.equal(await prisma.paidImageDispatch.count(),4);
 results.push('real PostgreSQL review race refunds once; charged outcome no refund; account deletion keeps journal');
 await stop(replacement);
 console.log('FIXTURE_RESULT '+JSON.stringify({passed:true,results,realUpstreamCalls:0}));
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{await Promise.all([...workers].map(c=>stop(c,'SIGKILL')));api?.closeAllConnections();api?.close();fixture?.closeAllConnections();fixture?.close();await prisma.$disconnect();await queue.closeGenerationQueue();setTimeout(()=>process.exit(process.exitCode||0),100).unref();});
