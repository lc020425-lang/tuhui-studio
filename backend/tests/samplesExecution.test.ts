import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const fixture=await vi.hoisted(async()=> (await import('./databaseFixture')).allocateDatabaseFixture());const outgoing=vi.hoisted(()=>vi.fn());
vi.mock('../src/services/aiProviders/proxyFetch',async original=>({...await original<object>(),outboundFetch:outgoing}));
import sharp from 'sharp';
import {recoverSampleOutputs} from '../src/samples/runtime';import {randomUUID,createHash} from 'node:crypto';
import {sampleFixture} from './samplesFixture';import {createSamplesService} from '../src/samples/service';import {createImageTaskProfiles} from '../src/samples/profiles';import {createSampleExecutionAdapter} from '../src/samples/execution';import {createImageJobStorage} from '../src/imageJobs/storage';import {createImageScheduler} from '../src/imageJobs/scheduler';import {runImageWorkerOnce} from '../src/imageJobs/worker';
let c:Awaited<ReturnType<typeof sampleFixture>>,png:Buffer;
beforeEach(async()=>{outgoing.mockReset();c=await sampleFixture(fixture);const p=createImageTaskProfiles(c.db),v=await p.get(c.admin);await p.put(c.admin,{revision:v.revision,provider:c.provider,model:c.model,contract:{sizes:['1024x1024'],qualities:['medium'],maxReferences:2}});png=await sharp({create:{width:1024,height:1024,channels:3,background:'#c8aee2'}}).png().toBuffer();});afterEach(()=>c.db.$disconnect());
async function enqueue(count=1){return createSamplesService(c.db).submit(c.actor,c.scheme.id,{revision:c.workspace.revision,inputRevision:c.workspace.inputRevision,requestKey:randomUUID(),modelSelection:c.selection,size:'1024x1024',quality:'medium',count});}
function runtime(){return {queue:createImageScheduler(c.db),storage:createImageJobStorage(c.db,{uploadDir:c.uploads}),adapter:createSampleExecutionAdapter(c.db,{uploadDir:c.uploads})};}
describe('real image task pipeline with synthetic upstream bytes only',()=>{
 it('sends exact parameters and real product bytes once, stores privately, and publishes a protected result',async()=>{
  const batch=await enqueue(),r=runtime();outgoing.mockResolvedValue(new Response(JSON.stringify({data:[{b64_json:png.toString('base64')}]})));
  await runImageWorkerOnce(r.queue,r.adapter);expect(outgoing).toHaveBeenCalledTimes(1);const [url,options]=outgoing.mock.calls[0];expect(String(url)).toBe('http://127.0.0.1:19876/v1/images/edits');expect(options.redirect).toBe('error');expect(options.headers.Authorization).toBe('Bearer fixture-call-key-no-real-access');
  const form=options.body as FormData;expect(form.get('model')).toBe(c.model);expect(form.get('n')).toBe('1');expect(form.get('size')).toBe('1024x1024');expect(form.get('quality')).toBe('medium');expect(form.get('prompt')).toContain('KEEP_PRODUCT');expect(form.get('prompt')).toContain('Preserve original pattern');expect(form.get('prompt')).toContain('Keep the label');
  const files=form.getAll('image[]') as File[];expect(files).toHaveLength(1);expect(Buffer.from(await files[0].arrayBuffer())).toEqual(c.bytes);expect(files[0].name).toContain('product-subject');
  await runImageWorkerOnce(r.queue,r.adapter);const view=await createSamplesService(c.db).get(c.actor,c.scheme.id);const job=view.batches.find(b=>b.id===batch.batchId)!.jobs[0];expect(job.status).toBe('succeeded');expect(job.result).not.toBeNull();
  const saved=await c.assets.content(c.actor,job.result!.assetId,job.result!.assetVersionId);expect(saved.bytes).toEqual(png);expect(outgoing).toHaveBeenCalledTimes(1);
  const row=await c.db.imageJob.findUniqueOrThrow({where:{id:job.id}});expect(row.stagingReceipt).not.toContain(png.toString('base64'));expect(JSON.stringify(view)).not.toContain('fixture-call-key');expect(await c.db.imageJobStoredResult.count()).toBe(1);
 });
 it('rejects changed model credentials before a network request without consuming an image attempt',async()=>{await enqueue();await c.db.apiConfig.update({where:{provider:c.provider},data:{isActive:false}});const r=runtime();await runImageWorkerOnce(r.queue,r.adapter);expect(outgoing).not.toHaveBeenCalled();expect((await c.db.imageJob.findFirstOrThrow()).modelAttempts).toBe(0);});
 it('never follows a temporary remote image URL and records a known protocol failure',async()=>{await enqueue();outgoing.mockResolvedValue(new Response(JSON.stringify({data:[{url:'http://169.254.169.254/private'}]})));const r=runtime();await runImageWorkerOnce(r.queue,r.adapter);expect(outgoing).toHaveBeenCalledTimes(1);const job=await c.db.imageJob.findFirstOrThrow();expect(job.status).toBe('failed');expect(job.holdsModelSlot).toBe(false);expect(job.errorCode).toBe('OUTPUT_FORMAT_UNSUPPORTED');});
 it('does not silently accept a different output size',async()=>{await enqueue();outgoing.mockResolvedValue(new Response(JSON.stringify({data:[{b64_json:c.bytes.toString('base64')}]})));const r=runtime();await runImageWorkerOnce(r.queue,r.adapter);expect((await c.db.imageJob.findFirstOrThrow()).errorCode).toBe('OUTPUT_DIMENSION_MISMATCH');expect(await c.db.imageJobStoredResult.count()).toBe(0);});
 it('distinguishes definite provider rejection from unknown transport outcome without leaking errors',async()=>{await enqueue();outgoing.mockResolvedValueOnce(new Response('fixture-call-key-no-real-access',{status:400}));const r=runtime();await runImageWorkerOnce(r.queue,r.adapter);const first=await c.db.imageJob.findFirstOrThrow();expect(first.status).toBe('failed');expect(first.holdsModelSlot).toBe(false);
  await enqueue();outgoing.mockRejectedValueOnce(Error('fixture-call-key-no-real-access network reset'));await runImageWorkerOnce(r.queue,r.adapter);const unknown=await c.db.imageJob.findFirstOrThrow({where:{status:'interrupted'}});expect(unknown.holdsModelSlot).toBe(true);expect(unknown.errorCode).toBe('OUTCOME_UNKNOWN');expect(JSON.stringify(await createSamplesService(c.db).get(c.actor,c.scheme.id))).not.toContain('fixture-call-key');
 });
 it('recovers a durable staged output after a crash before the database receipt, without another model call',async()=>{
  await enqueue();const r=runtime();outgoing.mockResolvedValue(new Response(JSON.stringify({data:[{b64_json:png.toString('base64')}]})));const lease=await r.queue.claimModel();await r.adapter.authorize(lease!);await r.queue.beginModel(lease!);await r.adapter.generateToStaging(lease!);
  await c.db.imageJob.update({where:{id:lease!.id},data:{leaseExpiresAt:new Date(0)}});await r.queue.recover();const interrupted=await c.db.imageJob.findUniqueOrThrow({where:{id:lease!.id},include:{batch:true}});const receipt=await r.storage.findStaged(interrupted);expect(receipt?.checksum).toBe(createHash('sha256').update(png).digest('hex'));
  await r.queue.restoreStagedOutput(lease!.id,receipt!);await runImageWorkerOnce(r.queue,r.adapter);expect((await c.db.imageJob.findUniqueOrThrow({where:{id:lease!.id}})).status).toBe('succeeded');expect(outgoing).toHaveBeenCalledTimes(1);
 });
 it('quarantines one corrupt staged result without starving recoverable siblings',async()=>{
  const r=runtime();await r.queue.configure(c.admin,{global:2,provider:2,user:2,storage:2,leaseMs:120000,maxStorageAttempts:3});await enqueue(2);
  const first=await r.queue.claimModel(),second=await r.queue.claimModel();await r.queue.beginModel(first!);await r.queue.beginModel(second!);await r.queue.interrupt(first!);await r.queue.interrupt(second!);
  await recoverSampleOutputs(c.db,r.queue,{findStaged:async row=>{if(row.id===first!.id)throw Error('corrupt fixture manifest');return {key:row.id,checksum:'a'.repeat(64),mime:'image/png',bytes:100};}});
  expect((await c.db.imageJob.findUniqueOrThrow({where:{id:first!.id}})).status).toBe('interrupted');expect((await c.db.imageJob.findUniqueOrThrow({where:{id:second!.id}})).status).toBe('saving');expect(outgoing).not.toHaveBeenCalled();
 });

 it('classifies a fully returned but undecodable PNG as a known output failure, not an unknown request',async()=>{
  await enqueue();outgoing.mockResolvedValue(new Response(JSON.stringify({data:[{b64_json:png.subarray(0,png.length-13).toString('base64')}]})));const r=runtime();await runImageWorkerOnce(r.queue,r.adapter);
  const row=await c.db.imageJob.findFirstOrThrow();expect(row.status).toBe('failed');expect(row.errorCode).toBe('OUTPUT_FORMAT_UNSUPPORTED');expect(row.holdsModelSlot).toBe(false);expect(row.modelAttempts).toBe(1);
 });
 it('finishes a committed final storage attempt after a lost completion without spending another attempt',async()=>{
  await enqueue();const r=runtime();outgoing.mockResolvedValue(new Response(JSON.stringify({data:[{b64_json:png.toString('base64')}]})));await runImageWorkerOnce(r.queue,r.adapter);
  const first=await r.queue.claimStorage();await r.queue.failStorage(first!);await c.db.imageJob.update({where:{id:first!.id},data:{notBefore:new Date(0)}});
  const second=await r.queue.claimStorage();await r.queue.failStorage(second!);await c.db.imageJob.update({where:{id:first!.id},data:{notBefore:new Date(0)}});
  const final=await r.queue.claimStorage();expect(final!.storageAttempts).toBe(3);const version=await r.storage.store(final!);await c.db.imageJob.update({where:{id:final!.id},data:{leaseExpiresAt:new Date(0)}});
  await r.queue.recover();const row=await c.db.imageJob.findUniqueOrThrow({where:{id:final!.id}});expect(row.status).toBe('succeeded');expect(row.resultAssetVersionId).toBe(version);expect(row.storageAttempts).toBe(3);expect(outgoing).toHaveBeenCalledTimes(1);
 });
 it('will not claim a model after maintenance starts during an empty storage lookup',async()=>{
  await enqueue();let paused=false;const queue=createImageScheduler(c.db,{mayClaim:()=>!paused});const old=queue.claimStorage;queue.claimStorage=async()=>{const value=await old();paused=true;return value;};
  await runImageWorkerOnce(queue,runtime().adapter);expect(outgoing).not.toHaveBeenCalled();expect((await c.db.imageJob.findFirstOrThrow()).status).toBe('queued');
 });

 it('passes separate product and scene bytes in role order, and disables models with insufficient reference capacity',async()=>{
  const sceneBytes=await sharp({create:{width:64,height:64,channels:3,background:'#00dd00'}}).png().toBuffer();const scene=await c.assets.create(c.actor,{name:'SYNTHETIC SCENE',projectId:c.project.id,schemeId:c.scheme.id,visibility:'private'},{bytes:sceneBytes,mime:'image/png'});
  const saved=await c.planning.save(c.actor,c.scheme.id,{revision:c.workspace.revision,name:c.scheme.name,visibility:'private',platformId:c.platform.id,inputs:{...c.workspace.inputs,references:[{assetVersionId:scene.versions[0].id,role:'scene-reference',description:'Only background atmosphere'},...c.workspace.inputs.references]}});
  const plan=await c.planning.plan(c.actor,c.scheme.id,{revision:saved.revision,requestKey:randomUUID()}),latest=await c.planning.get(c.actor,c.scheme.id);c.workspace=await c.planning.select(c.actor,c.scheme.id,{revision:latest.revision,runId:plan.id,directionId:plan.output!.directions[0].id});
  await enqueue();outgoing.mockResolvedValue(new Response(JSON.stringify({data:[{b64_json:png.toString('base64')}]})));const r=runtime();await runImageWorkerOnce(r.queue,r.adapter);
  const files=(outgoing.mock.calls[0][1].body as FormData).getAll('image[]') as File[];expect(files).toHaveLength(2);expect(files[0].name).toContain('product-subject');expect(files[1].name).toContain('scene-reference');expect(Buffer.from(await files[0].arrayBuffer())).toEqual(c.bytes);expect(Buffer.from(await files[1].arrayBuffer())).toEqual(sceneBytes);
  const profiles=createImageTaskProfiles(c.db),view=await profiles.get(c.admin);await profiles.put(c.admin,{revision:view.revision,provider:c.provider,model:c.model,contract:{sizes:['1024x1024'],qualities:['medium'],maxReferences:1}});
  expect((await createSamplesService(c.db).get(c.actor,c.scheme.id)).models).toEqual([]);
 });

});
