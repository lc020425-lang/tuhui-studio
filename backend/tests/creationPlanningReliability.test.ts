import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
const fixture=await vi.hoisted(async()=> (await import('./assetsFixture')).allocateAssetsFixture());
import {PrismaClient} from '@prisma/client';
import sharp from 'sharp';
import {randomUUID} from 'node:crypto';
import {prisma as db} from '../src/utils/prisma';
import {createAssetService} from '../src/assets/service';
import {createSkillsService} from '../src/skills/service';
import {createIdentityService} from '../src/identity/service';
import {createCreationService} from '../src/creation/service';
import type {CreationInputs,PlanningAdapter,PlanningSnapshot,PreparedPlanner} from '../src/creation/types';
let admin:string,platform:string,bytes:Buffer;let serial=0;
const outcome=()=>({summary:'Synthetic fixture proposal',directions:[{title:'Fixture direction',palette:'Neutral',background:'Flat',lighting:'Soft',composition:'Centered',purpose:'Main image',prompt:'Preserve product facts.',risks:[]}],warnings:[],conflicts:[]});
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(yes=>{resolve=yes});return {promise,resolve};}
function adapter(execute:PreparedPlanner['execute']):PlanningAdapter{return {catalog:async()=>[{selection:'fixture::vision',provider:'fixture',model:'vision',label:'Fixture only'}],prepare:async()=>({selection:'fixture::vision',provider:'fixture',model:'vision',execute})};}
async function setup(execute:PreparedPlanner['execute']=async(_snapshot,_images,before)=>{await before?.();return outcome();}) {
 const user=await db.user.create({data:{username:'plan-fixture-'+(++serial),password:'not-a-login'}});const actor={userId:user.id,tokenVersion:0};
 const project=await db.productProject.create({data:{sku:'PLAN-'+serial,name:'Fixture product',ownerId:user.id,createdById:user.id,visibility:'internal'}});
 const scheme=await db.creationScheme.create({data:{projectId:project.id,platformId:platform,name:'Fixture scheme',ownerId:user.id,createdById:user.id,visibility:'private'}});
 const asset=await createAssetService(db,{uploadDir:fixture.uploads}).create({userId:user.id},{name:'PRIVATE_MATERIAL_NAME',projectId:project.id,visibility:'private'},{bytes,mime:'image/png'});
 const input:CreationInputs={requirements:'Use a quiet background',productFacts:'Keep the original shape.',modelSelection:'fixture::vision',references:[{assetVersionId:asset.versions[0].id,role:'product-subject',description:'Product fact source'}],skill:null};
 const model=adapter(execute),service=createCreationService(db,model);
 const save=(revision=0,inputs=input)=>service.save(actor,scheme.id,{revision,name:'Fixture scheme',visibility:'private',platformId:platform,inputs});
 return {actor,user,project,scheme,asset,input,service,model,save};
}
beforeAll(async()=>{admin=(await db.user.create({data:{username:'planning-admin',password:'not-a-login',roles:{create:{role:'admin'}}}})).id;platform=(await db.commercePlatform.create({data:{name:'Planning reliability platform',rules:JSON.stringify({mandatory:['No product hallucination'],defaults:['Plain background']})}})).id;bytes=await sharp({create:{width:10,height:8,channels:3,background:'#aaccee'}}).png().toBuffer();});
afterAll(()=>db.$disconnect());
describe('planning receipts, privacy and authorization boundaries',()=>{
 it('captures actual Skill/version and fact metadata but sends original bytes only transiently',async()=>{
  let captured:PlanningSnapshot|undefined;let images:ReadonlyArray<{mime:string;bytes:Buffer}>=[];
  const c=await setup(async(snapshot,originals,before)=>{await before?.();captured=snapshot;images=originals;return outcome();});
  const document=Object.fromEntries(['applicability','inputRequirements','planningMethod','productPreservation','generationStrategy','refinementStrategy','checklist','outputStructure'].map(key=>[key,['PRIVATE_SKILL_RULE_'+key]]));
  const skill=await createSkillsService(db).create(c.actor,{name:'Private rules',description:'',document});
  c.input.skill={skillId:skill.id,versionId:skill.currentVersion.id};const saved=await c.save();const run=await c.service.plan(c.actor,c.scheme.id,{revision:saved.revision,requestKey:randomUUID()});
  expect(captured?.skill?.versionId).toBe(skill.currentVersion.id);expect(captured?.skill?.document.productPreservation).toEqual(['PRIVATE_SKILL_RULE_productPreservation']);
  expect(captured?.platform.rules).toMatchObject({mandatory:['No product hallucination']});expect(captured?.materials[0]).toMatchObject({role:'product-subject',assetVersionId:c.asset.versions[0].id});expect(images[0].bytes).toEqual(bytes);
  const persisted=await db.creationPlanningRun.findUniqueOrThrow({where:{id:run.id}});expect(persisted.inputSnapshot).not.toContain('data:image');expect(persisted.inputSnapshot).not.toContain(bytes.toString('base64'));
  const recipient=await db.user.create({data:{username:'plan-recipient-'+serial,password:'not-a-login'}});
  // Explicit coherent transfer excludes the personal Skill. Its text must not leak through a copied plan.
  await createIdentityService(db).handoff({userId:admin,tokenVersion:0},{fromUserId:c.user.id,toUserId:recipient.id,items:[{type:'scheme',id:c.scheme.id},{type:'asset',id:c.asset.id}]});
  const inherited=await c.service.runDetail({userId:recipient.id,tokenVersion:0},c.scheme.id,run.id);expect(inherited.snapshot.skill).toMatchObject({available:false});expect(JSON.stringify(inherited)).not.toContain('PRIVATE_SKILL_RULE_');
 });
 it('rejects another member’s private Skill atomically before creating references',async()=>{
  const a=await setup(),b=await setup();const doc=Object.fromEntries(['applicability','inputRequirements','planningMethod','productPreservation','generationStrategy','refinementStrategy','checklist','outputStructure'].map(key=>[key,['Own rule']]));
  const skill=await createSkillsService(db).create(b.actor,{name:'Private',description:'',document:doc});a.input.skill={skillId:skill.id,versionId:skill.currentVersion.id};
  const count=await db.assetReference.count({where:{schemeId:a.scheme.id}});await expect(a.save()).rejects.toMatchObject({statusCode:409});expect(await db.assetReference.count({where:{schemeId:a.scheme.id}})).toBe(count);expect(await db.creationWorkspace.count({where:{schemeId:a.scheme.id}})).toBe(0);
 });
 it('allows only one paid invocation for a shared key across separate Prisma clients',async()=>{
  const entered=deferred(),release=deferred();let calls=0;const c=await setup(async(_s,_i,before)=>{await before?.();calls++;entered.resolve();await release.promise;return outcome();});const saved=await c.save();const body={revision:saved.revision,requestKey:randomUUID()};
  const first=c.service.plan(c.actor,c.scheme.id,body);const observer=first.catch(()=>undefined);const secondDb=new PrismaClient();
  try{await entered.promise;const same=await createCreationService(secondDb,c.model).plan(c.actor,c.scheme.id,body);expect(same.status).toBe('running');expect(calls).toBe(1);release.resolve();expect((await first).id).toBe(same.id);await expect(c.service.plan(c.actor,c.scheme.id,{...body,revision:saved.revision+1})).rejects.toMatchObject({statusCode:409});}
  finally{release.resolve();await observer;await secondDb.$disconnect();}
 });
 it('enforces shared global planning capacity without dispatching rejected requests',async()=>{
  const enteredA=deferred(),enteredB=deferred(),release=deferred();let calls=0;
  const a=await setup(async(_s,_i,before)=>{await before?.();calls++;enteredA.resolve();await release.promise;return outcome();});
  const b=await setup(async(_s,_i,before)=>{await before?.();calls++;enteredB.resolve();await release.promise;return outcome();});const c=await setup(async()=>{calls++;return outcome();});
  const [sa,sb,sc]=await Promise.all([a.save(),b.save(),c.save()]);const one=a.service.plan(a.actor,a.scheme.id,{revision:sa.revision,requestKey:randomUUID()});one.catch(()=>undefined);await enteredA.promise;const two=b.service.plan(b.actor,b.scheme.id,{revision:sb.revision,requestKey:randomUUID()});two.catch(()=>undefined);
  try{await enteredB.promise;await expect(c.service.plan(c.actor,c.scheme.id,{revision:sc.revision,requestKey:randomUUID()})).rejects.toMatchObject({statusCode:429});expect(calls).toBe(2);}
  finally{release.resolve();await Promise.allSettled([one,two]);}
 });
 it('revalidates a revoked account inside the actual-request callback after queue waiting',async()=>{
  const queued=deferred(),release=deferred();let networkCalls=0;const c=await setup(async(_s,_i,before)=>{queued.resolve();await release.promise;await before?.();networkCalls++;return outcome();});const saved=await c.save();
  const work=c.service.plan(c.actor,c.scheme.id,{revision:saved.revision,requestKey:randomUUID()}).then(()=>null,error=>error);
  try{await queued.promise;await createIdentityService(db).updateMember({userId:admin,tokenVersion:0},c.user.id,{revision:1,isActive:false});release.resolve();expect(await work).toMatchObject({statusCode:401});expect(networkCalls).toBe(0);expect((await db.creationPlanningRun.findFirstOrThrow({where:{schemeId:c.scheme.id}})).status).toBe('failed');}
  finally{release.resolve();await work;}
 });
 it('keeps an old completed result but cannot advance or select it after material inputs change',async()=>{
  const sent=deferred(),release=deferred();const c=await setup(async(_s,_i,before)=>{await before?.();sent.resolve();await release.promise;return outcome();});const saved=await c.save();const work=c.service.plan(c.actor,c.scheme.id,{revision:saved.revision,requestKey:randomUUID()});work.catch(()=>undefined);
  try{await sent.promise;const current=await c.service.get(c.actor,c.scheme.id);await c.save(current.revision,{...c.input,productFacts:'Explicit new revision'});release.resolve();const run=await work;expect(run.status).toBe('succeeded');expect(run.stale).toBe(true);const fresh=await c.service.get(c.actor,c.scheme.id);expect(fresh.stage).toBe('requirements');await expect(c.service.select(c.actor,c.scheme.id,{revision:fresh.revision,runId:run.id,directionId:run.output!.directions[0].id})).rejects.toMatchObject({statusCode:409});}
  finally{release.resolve();await work.catch(()=>undefined);}
 });
 it('does not adopt a proposal with unresolved source conflicts',async()=>{
  const c=await setup(async()=>({...outcome(),conflicts:[{message:'Skill conflicts with product facts',sources:['skill','product-facts']}]}));const saved=await c.save();const run=await c.service.plan(c.actor,c.scheme.id,{revision:saved.revision,requestKey:randomUUID()});const current=await c.service.get(c.actor,c.scheme.id);await expect(c.service.select(c.actor,c.scheme.id,{revision:current.revision,runId:run.id,directionId:run.output!.directions[0].id})).rejects.toMatchObject({statusCode:409});
 });
 it('stores a safe failure without repairing or automatically repeating malformed model output',async()=>{
  let calls=0;const c=await setup(async()=>{calls++;return {...outcome(),secret:'not-a-real-api-key'};});const saved=await c.save();const key=randomUUID();const run=await c.service.plan(c.actor,c.scheme.id,{revision:saved.revision,requestKey:key});expect(run.status).toBe('failed');expect(run.output).toBeNull();expect(JSON.stringify(run)).not.toContain('not-a-real-api-key');await c.service.plan(c.actor,c.scheme.id,{revision:saved.revision,requestKey:key});expect(calls).toBe(1);
 });
 it('renews execution ownership at actual request admission after queue waiting',async()=>{
  const admitted=deferred(),release=deferred();const c=await setup(async(_s,_i,before)=>{await new Promise(resolve=>setTimeout(resolve,50));await before?.();admitted.resolve();await release.promise;return outcome();});
  const service=createCreationService(db,c.model,{leaseMs:3000});const saved=await c.save();const work=service.plan(c.actor,c.scheme.id,{revision:saved.revision,requestKey:randomUUID()});work.catch(()=>undefined);
  try{await admitted.promise;const running=await db.creationPlanningRun.findFirstOrThrow({where:{schemeId:c.scheme.id}});expect(running.leaseExpiresAt.getTime()-Date.now()).toBeGreaterThan(60000);expect(await service.recoverExpired()).toBe(0);release.resolve();const finished=await work;expect(finished.status).toBe('succeeded');expect(finished.output?.summary).toBe('Synthetic fixture proposal');}
  finally{release.resolve();await work.catch(()=>undefined);}
 });
 it('does not regress a direction selected while a newer proposal is still running',async()=>{
  const pending=deferred(),release=deferred();let attempts=0;const c=await setup(async(_s,_i,before)=>{await before?.();if(++attempts===2){pending.resolve();await release.promise;}return outcome();});const saved=await c.save();const a=await c.service.plan(c.actor,c.scheme.id,{revision:saved.revision,requestKey:randomUUID()});const state=await c.service.get(c.actor,c.scheme.id);const b=c.service.plan(c.actor,c.scheme.id,{revision:state.revision,requestKey:randomUUID()});b.catch(()=>undefined);
  try{await pending.promise;const current=await c.service.get(c.actor,c.scheme.id);const chosen=await c.service.select(c.actor,c.scheme.id,{revision:current.revision,runId:a.id,directionId:a.output!.directions[0].id});expect(chosen.stage).toBe('samples');release.resolve();await b;const final=await c.service.get(c.actor,c.scheme.id);expect(final.stage).toBe('samples');expect(final.selectedDirection?.id).toBe(chosen.selectedDirection?.id);}
  finally{release.resolve();await b.catch(()=>undefined);}
 });
 it('marks expired outcomes uncertain without automatically issuing another request or reviving them',async()=>{
  const sent=deferred(),release=deferred();let calls=0;const c=await setup(async()=>{calls++;sent.resolve();await release.promise;return outcome();});const saved=await c.save();const body={revision:saved.revision,requestKey:randomUUID()};const pending=c.service.plan(c.actor,c.scheme.id,body);pending.catch(()=>undefined);
  try{await sent.promise;const row=await db.creationPlanningRun.findFirstOrThrow({where:{schemeId:c.scheme.id}});await db.creationPlanningRun.update({where:{id:row.id},data:{leaseExpiresAt:new Date(0)}});expect(await c.service.recoverExpired()).toBe(1);const repeated=await c.service.plan(c.actor,c.scheme.id,body);expect(repeated.status).toBe('interrupted');expect(calls).toBe(1);release.resolve();expect((await pending).status).toBe('interrupted');expect((await c.service.get(c.actor,c.scheme.id)).stage).toBe('requirements');}
  finally{release.resolve();await pending.catch(()=>undefined);}
 });
});
