const { verifyDatabase, verifyRedis } = require('./verification-environment.cjs');
if (process.env.AGENT_VERIFY_ISOLATED !== 'true') throw new Error('必须显式确认隔离验收环境');
verifyDatabase(process.env.DATABASE_URL);
verifyRedis(process.env.REDIS_URL);
const http=require('node:http');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const jwt=require('jsonwebtoken');
const express=require('express');
const sharp=require('sharp');
const {prisma}=require('../../dist/utils/prisma');
const {encryptApiKey}=require('../../dist/utils/apiKeyCrypto');
const {agentRouter}=require('../../dist/routes/agent');
const {errorHandler}=require('../../dist/middleware/errorHandler');
const {setUploadDirectory}=require('../../dist/services/imageStorage');
const {createGenerationWorker}=require('../../dist/queue/generationWorker');
const queue=require('../../dist/queue/generationQueue');
const {startWorkerHeartbeat}=require('../../dist/queue/workerHeartbeat');
const events=require('../../dist/services/agent/events');
const {closeAgentStreams}=require('../../dist/services/agent/sse');
let api,upstream,worker,stopHeartbeat,directory;
let textCalls=0,imageCalls=0,releaseImage,releaseText,imageFailure=false;
let marker=false,slowText=false;
const results=[];
async function check(name,work){await work();results.push({name,passed:true});}
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port)));
const wait=async(work,limit=10000)=>{const until=Date.now()+limit;while(Date.now()<until){if(await work())return;await new Promise(r=>setTimeout(r,50));}throw new Error('Timed out waiting for workflow state');};
(async()=>{
 process.env.GENERATE_RATE_LIMIT='100';
 await prisma.apiConfig.updateMany({where:{displayName:{startsWith:'isolated '}},data:{isActive:false}});
 directory=await fs.mkdtemp(path.join(os.tmpdir(),'tuhui-agent-workflow-'));setUploadDirectory(directory);
 const image=await sharp({create:{width:64,height:64,channels:3,background:'#336699'}}).png().toBuffer();
 upstream=http.createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const input=JSON.parse(Buffer.concat(chunks).toString()||'{}');
  if(req.url.endsWith('/chat/completions')){
   textCalls++;res.writeHead(200,{'Content-Type':'text/event-stream'});
   if(slowText){res.write('data: '+JSON.stringify({choices:[{delta:{content:'部分正文'}}]})+'\n\n');await new Promise(resolve=>{releaseText=resolve;req.on('close',resolve);res.on('close',resolve);});}
   if(res.destroyed)return;
   const text=marker?'已提交图片。\n<<<IMAGE_GEN {"prompt":"fixture product on a clean background","count":1} >>>':'纯文字回答。';
   res.end('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\ndata: [DONE]\n\n');return;
  }
  if(req.url.endsWith('/images/generations')){
   imageCalls++;await new Promise(resolve=>{releaseImage=resolve;});
   res.writeHead(imageFailure?400:200,{'Content-Type':'application/json'});
   res.end(JSON.stringify(imageFailure?{error:{message:'fixture image rejected'}}:{data:[{b64_json:image.toString('base64')}]}));return;
  }
  res.writeHead(404);res.end();
 });
 const upstreamUrl=await listen(upstream);
 const model='fixture-text-'+randomUUID();const provider='custom-'+randomUUID();
 await prisma.apiConfig.create({data:{provider,displayName:'isolated text fixture',apiProtocol:'openai-messages',apiKey:encryptApiKey(randomUUID(),provider),isActive:true,baseUrl:upstreamUrl+'/v1',models:JSON.stringify([model]),capabilities:JSON.stringify({[model]:{text:true}})}});
 const user=await prisma.user.create({data:{username:'workflow-'+randomUUID(),password:'not-a-login-credential'}});
 const token=jwt.sign({userId:user.id,tokenVersion:user.tokenVersion,tokenType:'user'},process.env.JWT_SECRET);
 const app=express();app.use(express.json());app.use('/api/agent',agentRouter);app.use(errorHandler);api=http.createServer(app);const base=await listen(api);
 const call=(url,body,signal)=>fetch(base+'/api/agent'+url,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal});
 const session=await (await call('/sessions',{})).json();
 const post=async(content,requestId=randomUUID(),signal)=>{const response=await call('/sessions/'+session.id+'/messages',{content,requestId},signal);assert.equal(response.status,200);return {text:await response.text(),requestId};};
 const detail=()=>call('/sessions/'+session.id).then(r=>r.json());
 await events.startAgentEvents();
 await check('text-only works without any drawing provider',async()=>{const out=await post('text');assert.match(out.text,/纯文字回答/);assert.equal((await detail()).messages.at(-1).status,'completed');assert.equal(imageCalls,0);});
 await check('drawing configuration failure retains completed assistant text',async()=>{marker=true;const out=await post('needs image');assert.match(out.text,/model_unavailable/);const m=(await detail()).messages.at(-1);assert.equal(m.status,'completed');assert.match(m.content,/绘图模型/);});
 const imageProvider='custom-'+randomUUID(),imageModel='fixture-image-'+randomUUID();
 await prisma.apiConfig.create({data:{provider:imageProvider,displayName:'isolated image fixture',apiProtocol:'openai-images',apiKey:encryptApiKey(randomUUID(),imageProvider),isActive:true,baseUrl:upstreamUrl+'/v1',models:JSON.stringify([imageModel]),capabilities:JSON.stringify({[imageModel]:{textToImage:true}})}});
 await queue.waitForGenerationQueueReady();await queue.setGenerationGlobalConcurrency(1);worker=createGenerationWorker(1);await worker.waitUntilReady();
 // Match the real worker's advertised job schema; an unversioned fixture is correctly rejected by the API.
 stopHeartbeat=await startWorkerHeartbeat(async()=>{if(!worker.isRunning())throw new Error('Worker not running');},queue.generationJobSchemaVersion());
 await queue.assertGenerationAvailable();
 let imageTurn,requestId,sseBody='';const eventAbort=new AbortController();
 const eventRead=call('/sessions/'+session.id+'/events',undefined,eventAbort.signal).then(async response=>{assert.equal(response.status,200);const reader=response.body.getReader();try{for(;;){const item=await reader.read();if(item.done)break;sseBody+=new TextDecoder().decode(item.value);}}catch(error){if(!eventAbort.signal.aborted)throw error;}});
 await check('text POST completes before the slow real queue image task',async()=>{const out=await post('draw image');requestId=out.requestId;const state=await detail();imageTurn=state.messages.at(-1);assert.equal(imageTurn.status,'completed');assert.equal(imageTurn.images.length,1);assert.notEqual(imageTurn.images[0].status,'completed');await wait(()=>Boolean(releaseImage));});
 await check('retry with same request id does not resubmit text/image or quota',async()=>{const count=await prisma.agentChatMessage.count({where:{sessionId:session.id}}),calls=textCalls;const response=await post('draw image',requestId);assert.match(response.text,/event: done/);assert.equal(await prisma.agentChatMessage.count({where:{sessionId:session.id}}),count);assert.equal(textCalls,calls);assert.equal(imageCalls,1);});
 await check('disconnect/re-enter recovers a kept image and worker event',async()=>{eventAbort.abort();await eventRead;releaseImage();await wait(async()=>{const m=(await detail()).messages.find(m=>m.id===imageTurn.id);return m?.images[0]?.status==='completed';});const completed=(await detail()).messages.find(m=>m.id===imageTurn.id);assert.ok(completed.images[0].imageUrl);const generated=await prisma.generatedImage.findUnique({where:{id:completed.images[0].generationId}});assert.equal(generated.lifecycle,'kept');const reconnectAbort=new AbortController();const response=await call('/sessions/'+session.id+'/events',undefined,reconnectAbort.signal);const reader=response.body.getReader();let raw='';try{await wait(async()=>{const data=await reader.read();raw+=new TextDecoder().decode(data.value);return raw.includes(completed.images[0].id)&&raw.includes('completed');});}finally{reconnectAbort.abort();await reader.cancel().catch(()=>undefined);}assert.match(raw,/eventId/);});
 await check('enqueue/link interruption is repaired without a new task',async()=>{const row=imageTurn.images[0];await prisma.agentChatImage.update({where:{id:row.id},data:{generationId:null,status:'pending'}});const count=await prisma.generatedImage.count();const repaired=(await detail()).messages.find(m=>m.id===imageTurn.id).images[0];assert.equal(repaired.generationId,row.generationId);assert.equal(repaired.status,'completed');assert.equal(await prisma.generatedImage.count(),count);});
 await check('explicit cancellation preserves terminal state after late upstream output',async()=>{marker=false;slowText=true;const waiting=post('cancel me');await wait(()=>Boolean(releaseText));const current=(await detail()).messages.at(-1);const canceled=await call('/sessions/'+session.id+'/messages/'+current.id+'/cancel',{});assert.equal(canceled.status,200);releaseText();await waiting;const final=(await detail()).messages.find(m=>m.id===current.id);assert.equal(final.status,'cancelled');slowText=false;});
 await check('permanent worker failure releases reserved daily quota',async()=>{
  marker=true;imageFailure=true;releaseImage=undefined;
  const before=await prisma.userDailyGenerationQuota.findMany({where:{userId:user.id}});
  await post('image expected failure');await wait(()=>Boolean(releaseImage));releaseImage();
  await wait(async()=>{const m=(await detail()).messages.at(-1);return m.images[0]?.status==='failed';});
  const after=await prisma.userDailyGenerationQuota.findMany({where:{userId:user.id}});
  assert.deepEqual(after.map(q=>q.count),before.map(q=>q.count));imageFailure=false;
 });
 await check('exhausted quota keeps text and does not call the image provider',async()=>{
  const counts=await prisma.userDailyGenerationQuota.findMany({where:{userId:user.id}});const used=counts.reduce((n,q)=>n+q.count,0);
  await prisma.user.update({where:{id:user.id},data:{dailyGenerationQuota:used}});
  const calls=imageCalls,tasks=await prisma.generatedImage.count({where:{userId:user.id}});
  const response=await post('quota exhausted');assert.match(response.text,/quota_exhausted/);assert.equal((await detail()).messages.at(-1).status,'completed');assert.equal(imageCalls,calls);assert.equal(await prisma.generatedImage.count({where:{userId:user.id}}),tasks);
 });
 await fs.writeFile(process.env.AGENT_VERIFY_REPORT.replace('stage-c-integration','stage-d-workflow'),JSON.stringify({postgresql:true,redis:true,bullmqWorker:true,upstream:'isolated HTTP fixture, no paid provider',results},null,2)+'\n');console.log(JSON.stringify({passed:results.length,failed:0,textCalls,imageCalls}));
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{releaseImage?.();releaseText?.();closeAgentStreams();await stopHeartbeat?.();if(worker)await worker.close(true);await queue.closeGenerationQueue();await events.stopAgentEvents();await prisma.$disconnect();for(const server of [api,upstream])if(server){server.closeAllConnections?.();await new Promise(r=>server.close(r));}if(directory){const real=await fs.realpath(directory);assert.equal(path.dirname(real).toLowerCase(),(await fs.realpath(os.tmpdir())).toLowerCase());assert.ok(path.basename(real).startsWith('tuhui-agent-workflow-'));assert.equal((await fs.lstat(directory)).isSymbolicLink(),false);await fs.rm(real,{recursive:true});}});
