import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const fixture=await vi.hoisted(async()=> (await import('./databaseFixture')).allocateDatabaseFixture());
import {randomUUID,createHash} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {sampleFixture} from './samplesFixture';
import {createImageTaskProfiles} from '../src/samples/profiles';
import {createSamplesService} from '../src/samples/service';
import {createImageScheduler} from '../src/imageJobs/scheduler';
let c:Awaited<ReturnType<typeof sampleFixture>>,service:ReturnType<typeof createSamplesService>;
beforeEach(async()=>{c=await sampleFixture(fixture);service=createSamplesService(c.db);const profiles=createImageTaskProfiles(c.db),view=await profiles.get(c.admin);await profiles.put(c.admin,{revision:view.revision,provider:c.provider,model:c.model,contract:{sizes:['1024x1024'],qualities:['medium'],maxReferences:2}});});
afterEach(()=>c.db.$disconnect());
const payload=()=>({revision:c.workspace.revision,inputRevision:c.workspace.inputRevision,requestKey:randomUUID(),modelSelection:c.selection,size:'1024x1024',quality:'medium',count:2});
async function success(){const queue=createImageScheduler(c.db);const job=await queue.claimModel();if(!job)throw Error('No synthetic queued job');await queue.beginModel(job);const checksum=createHash('sha256').update(c.bytes).digest('hex');await queue.acceptOutput(job,{key:job.id,checksum,mime:'image/png',bytes:c.bytes.length});const saving=await queue.claimStorage();if(!saving)throw Error('No synthetic saving job');
 const asset=await c.assets.create(c.actor,{name:'SYNTHETIC OUTPUT - not a model call',projectId:c.project.id,schemeId:c.scheme.id,visibility:'private'},{bytes:c.bytes,mime:'image/png'});const version=asset.versions[0];await c.db.imageJobStoredResult.create({data:{jobId:job.id,assetVersionId:version.id,receiptKey:job.id,checksum}});await queue.complete(saving,version.id);return {job,asset};}
describe('authoritative sample submission and selection',()=>{
 it('returns readiness and declared parameters without requiring any real model request',async()=>{const view=await service.get(c.actor,c.scheme.id);expect(view.models[0].selection).toBe(c.selection);expect(view.blockers).toEqual([]);expect(view.batches).toEqual([]);expect(view.selectedSample).toBeNull();});
 it('enqueues exact counts with server-owned product/rules snapshots and replays an original key',async()=>{const body=payload();const first=await service.submit(c.actor,c.scheme.id,body);expect(first.view.batches[0].jobs).toHaveLength(2);expect(first.view.batches[0].jobs.every(j=>j.status==='queued')).toBe(true);
  const row=await c.db.imageJobBatch.findUniqueOrThrow({where:{id:first.batchId}});expect(row.inputSnapshot).toContain('KEEP_PRODUCT');expect(row.inputSnapshot).toContain('Preserve original pattern');expect(row.inputSnapshot).not.toContain('fixture-call-key');
  const replay=await service.submit(c.actor,c.scheme.id,body);expect(replay.batchId).toBe(first.batchId);expect(await c.db.imageJob.count()).toBe(2);expect((await service.byRequest(c.actor,c.scheme.id,body.requestKey)).batchId).toBe(first.batchId);
  await expect(service.submit(c.actor,c.scheme.id,{...body,count:1})).rejects.toMatchObject({statusCode:409});
 });

 it('restores the exact old batch on lookup and same-key replay after it has left page one',async()=>{
  const body={...payload(),count:1},first=await service.submit(c.actor,c.scheme.id,body);
  for(let i=0;i<11;i++)await service.submit(c.actor,c.scheme.id,{...payload(),count:1});
  const before=await c.db.imageJob.count(),latest=await service.get(c.actor,c.scheme.id);
  expect(latest.batches.some(batch=>batch.id===first.batchId)).toBe(false);
  for(const restored of [await service.byRequest(c.actor,c.scheme.id,body.requestKey),await service.submit(c.actor,c.scheme.id,body)]){
   expect(restored.batchId).toBe(first.batchId);
   expect(restored.view.batches.some(batch=>batch.id===first.batchId)).toBe(true);
   expect(restored.view.page).toBe(2);
  }
  expect(await c.db.imageJob.count()).toBe(before);
  const other=await c.db.user.create({data:{username:'recovery-outsider',password:'not-a-login'}});
  await expect(service.byRequest({userId:other.id,tokenVersion:0},c.scheme.id,body.requestKey)).rejects.toMatchObject({statusCode:404});
 });

 it('uses stable readiness codes so the panel can avoid duplicate setup instructions',async()=>{
  await c.db.creationWorkspace.update({where:{schemeId:c.scheme.id},data:{selectedDirectionId:null}});
  await c.db.apiConfig.update({where:{provider:c.provider},data:{isActive:false}});
  const view=await service.get(c.actor,c.scheme.id);
  expect(view.blockers).toEqual(['direction_required','image_task_model_unavailable']);
 });
 it('never accepts arbitrary descriptors, unsupported size, count multiplication or unsigned revisions',async()=>{for(const changes of [{jobs:[]},{count:5},{size:'2048x2048'},{quality:'high'},{inputRevision:99},{revision:99},{count:0},{width:1024}])await expect(service.submit(c.actor,c.scheme.id,{...payload(),...changes})).rejects.toThrow();expect(await c.db.imageJob.count()).toBe(0);});
 it('checks real product-subject material, source scope and direction before enqueueing',async()=>{
  await c.db.creationWorkspace.update({where:{schemeId:c.scheme.id},data:{selectedDirectionId:null}});expect((await service.get(c.actor,c.scheme.id)).blockers.length).toBeGreaterThan(0);await expect(service.submit(c.actor,c.scheme.id,payload())).rejects.toMatchObject({statusCode:409});expect(await c.db.imageJob.count()).toBe(0);
 });
 it('hides private schemes from another ordinary account and exposes no key/lease or private snapshots',async()=>{
  const other=await c.db.user.create({data:{username:'other-member',password:'not-a-login'}});const actor={userId:other.id,tokenVersion:0};await expect(service.get(actor,c.scheme.id)).rejects.toMatchObject({statusCode:404});await expect(service.submit(actor,c.scheme.id,payload())).rejects.toMatchObject({statusCode:404});
  const result=await service.submit(c.actor,c.scheme.id,payload());expect(JSON.stringify(result)).not.toMatch(/fixture-call-key|inputSnapshot|contractFingerprint|leaseToken|stagingReceipt/);
 });
 it('adopts only a successful current sample, retains original product references and records immutable history',async()=>{
  const submitted=await service.submit(c.actor,c.scheme.id,payload());await expect(service.select(c.actor,c.scheme.id,{revision:c.workspace.revision,jobId:submitted.view.batches[0].jobs[0].id})).rejects.toMatchObject({statusCode:409});
  const output=await success();const before=await c.db.creationWorkspace.findUniqueOrThrow({where:{schemeId:c.scheme.id}});const view=await service.select(c.actor,c.scheme.id,{revision:before.revision,jobId:output.job.id});
  expect(view.selectedSample?.assetVersionId).toBe(output.asset.versions[0].id);const after=await c.db.creationWorkspace.findUniqueOrThrow({where:{schemeId:c.scheme.id}});expect(after.input).toBe(before.input);expect(after.stage).toBe('configuration');expect(after.revision).toBe(before.revision+1);
  const again=await service.select(c.actor,c.scheme.id,{revision:before.revision,jobId:output.job.id});expect(again.selectedSample?.id).toBe(view.selectedSample?.id);expect(await c.db.creationSampleChoice.count()).toBe(1);
  await expect(c.db.creationSampleChoice.update({where:{id:view.selectedSample!.id},data:{inputRevision:999}})).rejects.toThrow();
 });
 it('keeps successful siblings visible while failures remain separate and prevents adoption after input changes',async()=>{
  await service.submit(c.actor,c.scheme.id,payload());const output=await success();const queue=createImageScheduler(c.db),next=await queue.claimModel();await queue.beginModel(next!);await queue.interrupt(next!);
  const view=await service.get(c.actor,c.scheme.id);expect(view.batches[0].jobs.some(j=>j.result?.assetVersionId===output.asset.versions[0].id)).toBe(true);expect(view.batches[0].jobs.some(j=>j.status==='interrupted')).toBe(true);
  await c.db.creationWorkspace.update({where:{schemeId:c.scheme.id},data:{inputRevision:{increment:1},selectedDirectionId:null,stage:'requirements'}});expect((await service.get(c.actor,c.scheme.id)).batches[0].stale).toBe(true);await expect(service.select(c.actor,c.scheme.id,{revision:c.workspace.revision,jobId:output.job.id})).rejects.toMatchObject({statusCode:409});
 });
 it('retains historical batches and gives each explicit redo a new durable round',async()=>{const first=await service.submit(c.actor,c.scheme.id,payload()),second=await service.submit(c.actor,c.scheme.id,payload());expect(first.batchId).not.toBe(second.batchId);expect((await service.get(c.actor,c.scheme.id)).batches).toHaveLength(2);});
 it('preserves idempotency and quota across independently constructed clients',async()=>{
  const second=new PrismaClient({datasources:{db:{url:c.databaseUrl}}});
  const body=payload(),[a,b]=await Promise.all([service.submit(c.actor,c.scheme.id,body),createSamplesService(second).submit(c.actor,c.scheme.id,body)]);await second.$disconnect();expect(a.batchId).toBe(b.batchId);expect(await c.db.imageJob.count()).toBe(2);
 });
 it('checks workspace revision again in the enqueue transaction after model preparation',async()=>{
  const profiles=createImageTaskProfiles(c.db),prepare=profiles.prepare;profiles.prepare=async(...args)=>{const model=await prepare(...args);await c.db.creationWorkspace.update({where:{schemeId:c.scheme.id},data:{revision:{increment:1}}});return model;};
  const racing=createSamplesService(c.db,{profiles});await expect(racing.submit(c.actor,c.scheme.id,payload())).rejects.toMatchObject({statusCode:409});expect(await c.db.imageJob.count()).toBe(0);
 });

 it('returns original batch reference versions for comparison, never the current workspace substitute',async()=>{
  await service.submit(c.actor,c.scheme.id,payload());const before=await service.get(c.actor,c.scheme.id);expect(before.batches[0].references[0]).toMatchObject({assetVersionId:c.asset.versions[0].id,role:'product-subject',available:true});
  const current=await c.db.creationWorkspace.findUniqueOrThrow({where:{schemeId:c.scheme.id}});const input=JSON.parse(current.input);input.materials=[];input.values.references=[];
  await c.db.creationWorkspace.update({where:{schemeId:c.scheme.id},data:{input:JSON.stringify(input),inputRevision:{increment:1},selectedDirectionId:null}});
  const historical=await service.get(c.actor,c.scheme.id);expect(historical.batches[0].references[0].assetVersionId).toBe(c.asset.versions[0].id);expect(historical.batches[0].stale).toBe(true);
 });

});
