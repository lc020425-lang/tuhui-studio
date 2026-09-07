import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./databaseFixture')).allocateDatabaseFixture());
import {PrismaClient} from '@prisma/client';
import {sqliteDatasourceUrl} from '../src/utils/sqliteConnection';
import {copyFileSync,constants} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createImageJobService} from '../src/imageJobs/service';
import {createImageScheduler} from '../src/imageJobs/scheduler';
import {runImageWorkerOnce} from '../src/imageJobs/worker';
let db:PrismaClient,other:PrismaClient,now:Date,admin:{userId:string;tokenVersion:number};
let service:ReturnType<typeof createImageJobService>,queue:ReturnType<typeof createImageScheduler>;
const descriptor = () => ({provider:'fixture-a',model:'fixture::image',prompt:'SYNTHETIC TEST ONLY',width:1024,height:1024,quality:'medium'});
beforeEach(async()=>{
 const file=path.join(fixture.fixture,'image-case-'+randomUUID()+'.db');copyFileSync(path.join(fixture.fixture,'fixture.db'),file,constants.COPYFILE_EXCL);
 db=new PrismaClient({datasources:{db:{url:sqliteDatasourceUrl('file:'+file.replace(/\\/g,'/'))}}});other=new PrismaClient({datasources:{db:{url:sqliteDatasourceUrl('file:'+file.replace(/\\/g,'/'))}}});
 now=new Date('2026-09-06T12:00:00Z');service=createImageJobService(db);queue=createImageScheduler(db,{now:()=>now});
 const u=await db.user.create({data:{username:'fixture-admin',password:'not-a-login',roles:{create:{role:'admin'}}}});admin={userId:u.id,tokenVersion:0};
 await queue.configure(admin,{global:2,provider:1,user:1,storage:2,leaseMs:2000,maxStorageAttempts:3});
});
afterEach(async()=>{await db.$disconnect();await other.$disconnect();});
async function context(){
 const user=await db.user.create({data:{username:'fixture-'+randomUUID(),password:'not-a-login'}});const actor={userId:user.id,tokenVersion:0};
 const platform=await db.commercePlatform.create({data:{name:'Fixture platform '+randomUUID()}});
 const project=await db.productProject.create({data:{sku:randomUUID(),name:'Fixture product',ownerId:user.id,createdById:user.id,visibility:'private'}});
 const scheme=await db.creationScheme.create({data:{name:'Fixture scheme',projectId:project.id,platformId:platform.id,ownerId:user.id,createdById:user.id,visibility:'private'}});
 await db.creationWorkspace.create({data:{schemeId:scheme.id,input:JSON.stringify({values:{requirements:'Fixture',productFacts:'Do not invent',references:[],skill:null,modelSelection:'fixture::vision'},materials:[],skill:null}),dependencyStamp:JSON.stringify({projectRevision:1,platformId:platform.id,platformRulesVersion:1})}});
 const run=await db.creationPlanningRun.create({data:{schemeId:scheme.id,inputRevision:1,requestKey:randomUUID(),requestFingerprint:'fixture',inputSnapshot:'{}',modelSelection:'fixture::vision',provider:'fixture',createdById:user.id,sessionVersion:0,status:'succeeded',output:'{}',leaseOwner:randomUUID(),leaseExpiresAt:now}});
 const choice=await db.creationDirectionChoice.create({data:{schemeId:scheme.id,runId:run.id,directionId:randomUUID(),inputRevision:1,content:JSON.stringify({title:'Fixture direction',prompt:'Preserve product'}),createdById:user.id}});
 await db.creationWorkspace.update({where:{schemeId:scheme.id},data:{selectedDirectionId:choice.id,stage:'samples'}});
 const request=(jobs=[descriptor()])=>({schemeId:scheme.id,inputRevision:1,requestKey:randomUUID(),jobs});
 return {actor,project,scheme,user,choice,request};
}
const receipt=()=>({key:randomUUID(),checksum:'a'.repeat(64),mime:'image/png' as const,bytes:100});
async function resultVersion(c:Awaited<ReturnType<typeof context>>){
 const a=await db.asset.create({data:{name:'SYNTHETIC TASK FIXTURE',ownerId:c.user.id,createdById:c.user.id,projectId:c.project.id,schemeId:c.scheme.id,visibility:'private'}});
 return (await db.assetVersion.create({data:{assetId:a.id,number:1,name:'Fixture version',mime:'image/png',width:1,height:1,bytes:100,checksum:'a'.repeat(64),storageKey:randomUUID(),previewKey:randomUUID(),createdById:c.user.id}})).id;
}
describe('durable image task foundation (no real model or storage calls)',()=>{
 it('commits all children once and replays the original immutable batch across clients',async()=>{
  const c=await context(),body=c.request([descriptor(),descriptor()]);
  const [a,b]=await Promise.all([service.submit(c.actor,body),createImageJobService(other).submit(c.actor,body)]);
  expect(a.id).toBe(b.id);expect(a.jobs).toHaveLength(2);expect(await db.imageJob.count()).toBe(2);
  await expect(service.submit(c.actor,{...body,jobs:[descriptor()]})).rejects.toMatchObject({statusCode:409});
  await expect(db.imageJobBatch.update({where:{id:a.id},data:{inputSnapshot:'{}'}})).rejects.toThrow();
 });
 it('rejects unknown fields, excessive samples and stale or foreign authority',async()=>{
  const a=await context(),b=await context();
  await expect(service.submit(b.actor,a.request())).rejects.toMatchObject({statusCode:404});
  await expect(service.submit(a.actor,{...a.request(),jobs:Array.from({length:5},descriptor)})).rejects.toMatchObject({statusCode:400});
  await expect(service.submit(a.actor,{...a.request(),role:'admin'})).rejects.toMatchObject({statusCode:400});
  await expect(service.submit(a.actor,{...a.request(),inputRevision:2})).rejects.toMatchObject({statusCode:409});
  expect(await db.imageJob.count()).toBe(0);
 });
 it('never exposes task payloads in global summaries or another member\'s private batch',async()=>{
  const a=await context(),b=await context();const batch=await service.submit(a.actor,a.request());
  await expect(service.get(b.actor,batch.id)).rejects.toMatchObject({statusCode:404});
  expect((await service.get(admin,batch.id)).jobs).toHaveLength(1);
  const summary=await service.summary(b.actor);expect(summary).toMatchObject({queued:1,generating:0,saving:0,mine:0});
  expect(JSON.stringify(summary)).not.toMatch(/SYNTHETIC|fixture::image|requestKey|inputSnapshot|leaseToken/);
  expect(JSON.stringify(batch)).not.toMatch(/inputSnapshot|requestFingerprint|leaseToken|stagingReceipt/);
 });
 it('uses one database policy and never double-claims across independent schedulers',async()=>{
  const a=await context();await service.submit(a.actor,a.request());const q2=createImageScheduler(other,{now:()=>now});
  const claims=await Promise.all([queue.claimModel(),q2.claimModel()]);expect(claims.filter(Boolean)).toHaveLength(1);
  expect(await queue.claimModel()).toBeNull();
  await expect(queue.configure(a.actor,{global:9,provider:9,user:9,storage:2,leaseMs:2000,maxStorageAttempts:3})).rejects.toMatchObject({statusCode:403});
 });
 it('enforces provider, personal and global limits without head-of-line blocking',async()=>{
  const a=await context(),b=await context(),c=await context();
  await service.submit(a.actor,a.request([descriptor(),{...descriptor(),provider:'fixture-b'}]));
  await service.submit(b.actor,b.request());await service.submit(c.actor,c.request([{...descriptor(),provider:'fixture-b'}]));
  const first=await queue.claimModel(),second=await queue.claimModel();expect(first!.ownerId).not.toBe(second!.ownerId);
  expect(first!.provider).not.toBe(second!.provider);expect(await queue.claimModel()).toBeNull();
 });
 it('recovers before-request leases but holds unknown outcomes instead of reissuing or overbooking',async()=>{
  const c=await context();await service.submit(c.actor,c.request());const before=await queue.claimModel();now=new Date(now.getTime()+2500);
  expect(await queue.recover()).toBe(1);const active=await queue.claimModel();expect(active!.id).toBe(before!.id);expect(active!.leaseToken).not.toBe(before!.leaseToken);
  await expect(queue.beginModel(before!)).rejects.toMatchObject({statusCode:409});await queue.beginModel(active!);now=new Date(now.getTime()+2500);
  await queue.recover();expect((await db.imageJob.findUniqueOrThrow({where:{id:active!.id}})).status).toBe('interrupted');
  expect(await queue.claimModel()).toBeNull();await expect(queue.acceptOutput(active!,receipt())).rejects.toMatchObject({statusCode:409});
  const otherUser=await context();await service.submit(otherUser.actor,otherUser.request());expect(await queue.claimModel()).toBeNull();
  await queue.resolveUnknown(admin,active!.id,'Provider checked manually; no result can be recovered.');
  expect(await queue.claimModel()).not.toBeNull();expect(await db.identityEvent.count({where:{type:'image-job-unknown-resolved'}})).toBe(1);
 });
 it('rechecks session and input authority immediately before model admission',async()=>{
  const a=await context();await service.submit(a.actor,a.request());const claimed=await queue.claimModel();
  await db.user.update({where:{id:a.user.id},data:{tokenVersion:{increment:1}}});
  await expect(queue.beginModel(claimed!)).rejects.toMatchObject({statusCode:401});
  expect((await db.imageJob.findUniqueOrThrow({where:{id:claimed!.id}})).modelAttempts).toBe(0);
 });
 it('renews a live lease but rejects expired or superseded renewals',async()=>{
  const c=await context();await service.submit(c.actor,c.request());const job=await queue.claimModel();now=new Date(now.getTime()+1000);await queue.renew(job!);
  now=new Date(now.getTime()+1500);await queue.beginModel(job!);now=new Date(now.getTime()+2500);await expect(queue.renew(job!)).rejects.toMatchObject({statusCode:409});
 });
 it('stores each success promptly and retries storage without calling the model again',async()=>{
  const c=await context();await service.submit(c.actor,c.request());const version=await resultVersion(c);let modelCalls=0,stores=0;
  const adapter={authorize:async()=>{},generateToStaging:async()=>{modelCalls++;return receipt();},store:async()=>{if(++stores===1)throw Error('SECRET_TEST_PROVIDER_FAILURE');return version;}};
  await runImageWorkerOnce(queue,adapter);expect(modelCalls).toBe(1);expect((await service.summary(c.actor)).saving).toBe(1);
  await runImageWorkerOnce(queue,adapter);now=new Date(now.getTime()+60000);await runImageWorkerOnce(queue,adapter);
  expect(modelCalls).toBe(1);expect(stores).toBe(2);const jobs=await db.imageJob.findMany();expect(jobs[0].status).toBe('succeeded');expect(jobs[0].resultAssetVersionId).toBe(version);
  expect(JSON.stringify(await service.get(c.actor,jobs[0].batchId))).not.toContain('SECRET_TEST_PROVIDER_FAILURE');
 });
 it('bounds storage failures, preserves its durable receipt and never automatically retries the model',async()=>{
  const c=await context();await service.submit(c.actor,c.request());let calls=0;
  const adapter={authorize:async()=>{},generateToStaging:async()=>{calls++;return receipt();},store:async():Promise<string>=>{throw Error('SECRET_TEST');}};
  await runImageWorkerOnce(queue,adapter);
  for(let i=0;i<5;i++){now=new Date(now.getTime()+60000);await runImageWorkerOnce(queue,adapter);}
  const job=(await db.imageJob.findMany())[0];expect(job.status).toBe('failed');expect(job.storageAttempts).toBe(3);expect(job.stagingReceipt).not.toBeNull();expect(calls).toBe(1);
 });
 it('requeues expired storage leases, fences stale completion and keeps successful siblings',async()=>{
  const c=await context();await service.submit(c.actor,c.request([descriptor(),descriptor()]));const job=await queue.claimModel();await queue.beginModel(job!);await queue.acceptOutput(job!,receipt());
  const saving=await queue.claimStorage();now=new Date(now.getTime()+2500);await queue.recover();const replacement=await queue.claimStorage();expect(replacement!.id).toBe(saving!.id);
  const v=await resultVersion(c);await expect(queue.complete(saving!,v)).rejects.toMatchObject({statusCode:409});await queue.complete(replacement!,v);
  const next=await queue.claimModel();await queue.beginModel(next!);await queue.interrupt(next!);
  const batch=await service.get(c.actor,job!.batchId);expect(batch.jobs.map(j=>j.status).sort()).toEqual(['interrupted','succeeded']);
 });
 it('never accepts a staging URL, path traversal or an unrelated result asset',async()=>{
  const a=await context(),b=await context();await service.submit(a.actor,a.request());const job=await queue.claimModel();await queue.beginModel(job!);
  await expect(queue.acceptOutput(job!,{...receipt(),key:'https://invalid.example/secret'})).rejects.toMatchObject({statusCode:400});
  await queue.acceptOutput(job!,receipt());const saving=await queue.claimStorage();await expect(queue.complete(saving!,await resultVersion(b))).rejects.toMatchObject({statusCode:409});
 });
 it('treats an exception after model admission as unknown and does not log supplier secrets',async()=>{
  const c=await context();const batch=await service.submit(c.actor,c.request());let calls=0;
  const adapter={authorize:async()=>{},generateToStaging:async():Promise<ReturnType<typeof receipt>>=>{calls++;throw Error('SECRET_TEST_SUPPLIER_TOKEN');},store:async()=>randomUUID()};
  await runImageWorkerOnce(queue,adapter);await runImageWorkerOnce(queue,adapter);expect(calls).toBe(1);
  const view=await service.get(c.actor,batch.id);expect(view.jobs[0].status).toBe('interrupted');expect(JSON.stringify(view)).not.toContain('SECRET_TEST_SUPPLIER_TOKEN');
 });
 it('rejects model work when mandatory source/provider authorization fails',async()=>{
  const c=await context();const batch=await service.submit(c.actor,c.request());const model=vi.fn(async()=>receipt());
  await runImageWorkerOnce(queue,{authorize:async()=>{throw Error('Source permission revoked');},generateToStaging:model,store:async()=>randomUUID()});
  expect(model).not.toHaveBeenCalled();expect((await service.get(c.actor,batch.id)).jobs[0].status).toBe('failed');
 });
 it('shares bounded capacity and rotates fairly across 30 synthetic accounts',async()=>{
  await queue.configure(admin,{global:3,provider:2,user:1,storage:2,leaseMs:2000,maxStorageAttempts:3});
  const users=await Promise.all(Array.from({length:30},()=>context()));
  for(let i=0;i<users.length;i++)await service.submit(users[i].actor,users[i].request([descriptor(),{...descriptor(),provider:'fixture-b'}]));
  const q2=createImageScheduler(other,{now:()=>now});const seen=new Set<string>();
  for(let round=0;round<10;round++){
   const claims=(await Promise.all([queue.claimModel(),q2.claimModel(),queue.claimModel(),q2.claimModel()])).filter(x=>x!==null);
   expect(claims.length).toBeLessThanOrEqual(3);expect(new Set(claims.map(x=>x.ownerId)).size).toBe(claims.length);
   for(const claim of claims){seen.add(claim.ownerId);await queue.beginModel(claim);await queue.acceptOutput(claim,receipt());}
  }
  expect(seen.size).toBe(30);expect((await service.summary(admin)).saving).toBe(30);
 },30000);
 it('preserves task history and output receipts instead of deleting or rewriting old rounds',async()=>{
  const c=await context();const batch=await service.submit(c.actor,c.request());const job=await queue.claimModel();await queue.beginModel(job!);await queue.acceptOutput(job!,receipt());
  await expect(db.imageJob.update({where:{id:job!.id},data:{stagingReceipt:JSON.stringify(receipt())}})).rejects.toThrow();
  await expect(db.imageJob.delete({where:{id:job!.id}})).rejects.toThrow();
  const saving=await queue.claimStorage();await queue.complete(saving!,await resultVersion(c));
  await expect(db.imageJob.update({where:{id:job!.id},data:{status:'queued',resultAssetVersionId:null}})).rejects.toThrow();
  expect((await service.get(c.actor,batch.id)).jobs[0].status).toBe('succeeded');
 });
 it('refuses a changed direction before model start and does not spend an attempt',async()=>{
  const c=await context();await service.submit(c.actor,c.request());const job=await queue.claimModel();
  await db.creationWorkspace.update({where:{schemeId:c.scheme.id},data:{selectedDirectionId:null,inputRevision:{increment:1}}});
  await expect(queue.beginModel(job!)).rejects.toMatchObject({statusCode:409});expect((await db.imageJob.findUniqueOrThrow({where:{id:job!.id}})).modelAttempts).toBe(0);
 });
 it('fails revoked/archived pending work without consuming another account capacity',async()=>{
  const a=await context(),b=await context();await service.submit(a.actor,a.request());await service.submit(b.actor,b.request());
  await db.productProject.update({where:{id:a.project.id},data:{archivedAt:now}});const claim=await queue.claimModel();expect(claim!.ownerId).toBe(b.user.id);
  expect((await db.imageJob.findFirstOrThrow({where:{ownerId:a.user.id}})).errorCode).toBe('SOURCE_OR_ACCOUNT_CHANGED');
 });
 it('does not admit the same model invocation twice even using the same valid lease',async()=>{
  const c=await context();await service.submit(c.actor,c.request());const claim=await queue.claimModel();await queue.beginModel(claim!);
  await expect(queue.beginModel(claim!)).rejects.toMatchObject({statusCode:409});expect((await db.imageJob.findUniqueOrThrow({where:{id:claim!.id}})).modelAttempts).toBe(1);
 });
 it('separately limits concurrent storage workers and retains result references',async()=>{
  const c=await context();await service.submit(c.actor,c.request([descriptor(),descriptor(),descriptor()]));
  for(let i=0;i<3;i++){const model=await queue.claimModel();await queue.beginModel(model!);await queue.acceptOutput(model!,receipt());}
  const second=createImageScheduler(other,{now:()=>now});const saves=await Promise.all([queue.claimStorage(),second.claimStorage(),queue.claimStorage()]);expect(saves.filter(Boolean)).toHaveLength(2);
  const version=await resultVersion(c);await queue.complete(saves.find(Boolean)!,version);
  expect(await db.assetReference.count({where:{assetVersionId:version,schemeId:c.scheme.id}})).toBe(1);expect(await queue.claimStorage()).not.toBeNull();
 });
 it('honors provider-specific shared overrides and capacity reductions without canceling in-flight work',async()=>{
  await queue.configure(admin,{global:3,provider:3,user:2,storage:2,leaseMs:2000,maxStorageAttempts:3});await db.imageProviderCapacity.create({data:{provider:'fixture-a',limit:1}});
  const c=await context();await service.submit(c.actor,c.request([descriptor(),descriptor(),{...descriptor(),provider:'fixture-b'}]));
  const first=await queue.claimModel(),second=await queue.claimModel();expect(first!.provider).not.toBe(second!.provider);
  await queue.configure(admin,{global:1,provider:1,user:1,storage:1,leaseMs:2000,maxStorageAttempts:3});expect(await queue.claimModel()).toBeNull();
  expect(await db.imageJob.count({where:{holdsModelSlot:true}})).toBe(2);
 });
 it('renews long-running mock execution independently of browser/request lifetime',async()=>{
  const c=await context();await service.submit(c.actor,c.request());const realtime=createImageScheduler(db);await realtime.configure(admin,{global:2,provider:1,user:1,storage:2,leaseMs:1000,maxStorageAttempts:3});
  await runImageWorkerOnce(realtime,{authorize:async()=>{},generateToStaging:async()=>{await new Promise(resolve=>setTimeout(resolve,1500));return receipt();},store:async()=>randomUUID()});
  expect((await db.imageJob.findMany())[0].status).toBe('saving');
 },10000);

 it('atomically enforces the existing daily personal quota at actual model admission',async()=>{
  const c=await context();await db.user.update({where:{id:c.user.id},data:{dailyGenerationQuota:1}});await service.submit(c.actor,c.request([descriptor(),descriptor()]));
  const first=await queue.claimModel();await queue.beginModel(first!);await queue.acceptOutput(first!,receipt());
  const second=await queue.claimModel();await expect(queue.beginModel(second!)).rejects.toMatchObject({statusCode:429});
  expect((await db.imageJob.findUniqueOrThrow({where:{id:second!.id}})).modelAttempts).toBe(0);
 });

 it.each(['model','storage'])('does not change the lease duration under an active %s heartbeat',async phase=>{
  const c=await context();await service.submit(c.actor,c.request());const job=await queue.claimModel();
  if(phase==='storage'){await queue.beginModel(job!);await queue.acceptOutput(job!,receipt());await queue.claimStorage();}
  await expect(queue.configure(admin,{global:2,provider:1,user:1,storage:2,leaseMs:1000,maxStorageAttempts:3})).rejects.toMatchObject({statusCode:409});
  expect((await db.imageQueuePolicy.findUniqueOrThrow({where:{id:'default'}})).leaseMs).toBe(2000);
 });
 it.each(['project','platform','platform-selection'])('marks retained batches stale when %s dependencies change before a workspace save',async kind=>{
  const c=await context(),body=c.request();const batch=await service.submit(c.actor,body);
  if(kind==='project')await db.productProject.update({where:{id:c.project.id},data:{revision:{increment:1}}});
  else if(kind==='platform')await db.commercePlatform.update({where:{id:c.scheme.platformId},data:{rulesVersion:{increment:1}}});
  else{const p=await db.commercePlatform.create({data:{name:'Changed platform '+randomUUID()}});await db.creationScheme.update({where:{id:c.scheme.id},data:{platformId:p.id}});}
  expect((await service.get(c.actor,batch.id)).stale).toBe(true);expect((await service.submit(c.actor,body)).stale).toBe(true);
 });
 it('rejects coercible non-string quality values without creating tasks',async()=>{
  const c=await context();await expect(service.submit(c.actor,{...c.request(),jobs:[{...descriptor(),quality:['medium']}]})).rejects.toMatchObject({statusCode:400});
  expect(await db.imageJob.count()).toBe(0);
 });
 it('rejects coercible non-string MIME values before persisting an immutable output receipt',async()=>{
  const c=await context();await service.submit(c.actor,c.request());const job=await queue.claimModel();await queue.beginModel(job!);
  await expect(queue.acceptOutput(job!,{...receipt(),mime:['image/png']})).rejects.toMatchObject({statusCode:400});
  expect((await db.imageJob.findUniqueOrThrow({where:{id:job!.id}})).stagingReceipt).toBeNull();
 });

});
