import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const fixture=await vi.hoisted(async()=> (await import('./databaseFixture')).allocateDatabaseFixture());
import {PrismaClient} from '@prisma/client';import {randomUUID} from 'node:crypto';
import {sampleFixture} from './samplesFixture';import {createImageTaskProfiles} from '../src/samples/profiles';import {createSamplesService} from '../src/samples/service';import {createImageScheduler} from '../src/imageJobs/scheduler';import {identityWrite} from '../src/identity/transaction';import {admitSampleRequest} from '../src/samples/execution';
let c:Awaited<ReturnType<typeof sampleFixture>>;beforeEach(async()=>{c=await sampleFixture(fixture);const p=createImageTaskProfiles(c.db),v=await p.get(c.admin);await p.put(c.admin,{revision:v.revision,provider:c.provider,model:c.model,contract:{sizes:['1024x1024'],qualities:['medium'],maxReferences:1}});await createSamplesService(c.db).submit(c.actor,c.scheme.id,{revision:c.workspace.revision,inputRevision:c.workspace.inputRevision,requestKey:randomUUID(),modelSelection:c.selection,size:'1024x1024',quality:'medium',count:1});});afterEach(()=>c.db.$disconnect());
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(yes=>{resolve=yes;});return {promise,resolve};}
describe('one coordinated final sample request admission',()=>{
 it('rejects a revocation committed while another client waits for final admission',async()=>{
  const q=createImageScheduler(c.db),job=await q.claimModel();await q.beginModel(job!);const prepared=await createImageTaskProfiles(c.db).prepare(c.selection,'1024x1024','medium',1),other=new PrismaClient({datasources:{db:{url:c.databaseUrl}}});
  const entered=deferred(),release=deferred();const revoke=identityWrite(c.db,async tx=>{await tx.user.update({where:{id:c.actor.userId},data:{tokenVersion:{increment:1}}});entered.resolve();await release.promise;});await entered.promise;
  const admitted=admitSampleRequest(other,job!,prepared);const observed=admitted.catch(()=>undefined);release.resolve();await revoke;await expect(admitted).rejects.toMatchObject({statusCode:401});await observed;await other.$disconnect();
 });
 it('rejects prepared credentials or descriptor replacement under the final writer reservation',async()=>{
  const q=createImageScheduler(c.db),job=await q.claimModel();await q.beginModel(job!);const p=createImageTaskProfiles(c.db),prepared=await p.prepare(c.selection,'1024x1024','medium',1);
  await expect(admitSampleRequest(c.db,job!,{...prepared,width:2048})).rejects.toMatchObject({statusCode:409});await c.db.apiConfig.update({where:{provider:c.provider},data:{apiKey:'fixture-rotated'}});await expect(admitSampleRequest(c.db,job!,prepared)).rejects.toMatchObject({statusCode:409});
 });
});
