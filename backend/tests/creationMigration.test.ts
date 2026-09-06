import {afterAll,describe,expect,it,vi} from 'vitest';
const fixture=await vi.hoisted(async()=> (await import('./databaseFixture')).allocateDatabaseFixture({excludeMigrations:['20260906210000_creation_workspace']}));
import {PrismaClient} from '@prisma/client';import {randomUUID} from 'node:crypto';import {migrateDatabaseFixture} from './databaseFixture';
const db=new PrismaClient({datasources:{db:{url:fixture.databaseUrl}}});let schemeId:string,ownerId:string;const originalDraft=JSON.stringify({stage:'results',legacySamples:[{id:'unverified',url:'data:image/png;base64,not-imported'}]});
afterAll(()=>db.$disconnect());
describe('additive authoritative-workspace migration',()=>{
 it('does not adopt, rewrite or discard existing schemes, private assets, Skills or origins',async()=>{
  const user=await db.user.create({data:{username:'migration-creation-owner',password:'preserved-hash'}});ownerId=user.id;
  const project=await db.productProject.create({data:{sku:'MIGRATE-CREATION',name:'Legacy product',ownerId,createdById:ownerId,visibility:'private'}});
  const platform=await db.commercePlatform.create({data:{name:'Legacy platform'}});
  const scheme=await db.creationScheme.create({data:{projectId:project.id,platformId:platform.id,name:'Preserved legacy result',ownerId,createdById:ownerId,stage:'results',draft:originalDraft}});schemeId=scheme.id;
  const skill=await db.personalSkill.create({data:{ownerId,createdById:ownerId,name:'Preserved private rules',versions:{create:{number:1,name:'Preserved private rules',description:'',document:'{}',createdById:ownerId}}}});
  const before={scheme:await db.creationScheme.findUniqueOrThrow({where:{id:schemeId}}),skill:await db.personalSkill.findUniqueOrThrow({where:{id:skill.id}}),user:await db.user.findUniqueOrThrow({where:{id:ownerId}})};
  await db.$disconnect();migrateDatabaseFixture(fixture,['20260906210000_creation_workspace']);
  expect(await db.creationScheme.findUniqueOrThrow({where:{id:schemeId}})).toEqual(before.scheme);expect(await db.personalSkill.findUniqueOrThrow({where:{id:skill.id}})).toEqual(before.skill);expect(await db.user.findUniqueOrThrow({where:{id:ownerId}})).toEqual(before.user);expect(await db.creationWorkspace.count()).toBe(0);expect(await db.$queryRawUnsafe('PRAGMA foreign_key_check')).toEqual([]);
 });
 it('enforces append-only input and direction evidence independent of route checks',async()=>{
  await db.creationWorkspace.create({data:{schemeId,input:'{}',dependencyStamp:'{}'}});
  const run=await db.creationPlanningRun.create({data:{schemeId,inputRevision:1,requestKey:randomUUID(),requestFingerprint:'fixed-fingerprint',inputSnapshot:'{"unchanged":true}',modelSelection:'fixture::vision',provider:'fixture',createdById:ownerId,sessionVersion:0,leaseOwner:'fixture-instance',leaseExpiresAt:new Date(Date.now()+120000)}});
  await expect(db.creationPlanningRun.update({where:{id:run.id},data:{inputSnapshot:'{}'}})).rejects.toThrow();
  await db.creationPlanningRun.update({where:{id:run.id},data:{status:'succeeded',output:'{}',finishedAt:new Date()}});
  await expect(db.creationPlanningRun.update({where:{id:run.id},data:{status:'running'}})).rejects.toThrow();await expect(db.creationPlanningRun.delete({where:{id:run.id}})).rejects.toThrow();
  const choice=await db.creationDirectionChoice.create({data:{schemeId,runId:run.id,directionId:randomUUID(),inputRevision:1,content:'{"unchanged":true}',createdById:ownerId}});
  await expect(db.creationDirectionChoice.update({where:{id:choice.id},data:{content:'{}'}})).rejects.toThrow();await expect(db.creationDirectionChoice.delete({where:{id:choice.id}})).rejects.toThrow();
  expect((await db.creationPlanningRun.findUniqueOrThrow({where:{id:run.id}})).inputSnapshot).toBe('{"unchanged":true}');expect((await db.creationDirectionChoice.findUniqueOrThrow({where:{id:choice.id}})).content).toBe('{"unchanged":true}');
 });
});
