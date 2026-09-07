import {afterAll,describe,expect,it,vi} from 'vitest';
const fixture=await vi.hoisted(async()=> (await import('./databaseFixture')).allocateDatabaseFixture({excludeMigrations:['20260906220000_image_job_queue']}));
import {PrismaClient} from '@prisma/client';
import {migrateDatabaseFixture} from './databaseFixture';
const db=new PrismaClient({datasources:{db:{url:fixture.databaseUrl}}});
afterAll(()=>db.$disconnect());
describe('image task additive migration on an explicitly allocated historical fixture',()=>{
 it('preserves existing users, SKU, schemes, platform rules and private Skill contents exactly',async()=>{
  const u=await db.user.create({data:{username:'image-migration-fixture',password:'preserved-not-login-hash'}});
  const p=await db.productProject.create({data:{sku:'MIGRATION-FIXTURE',name:'Preserved SKU',ownerId:u.id,createdById:u.id,visibility:'private'}});
  const platform=await db.commercePlatform.create({data:{name:'Preserved platform',rules:'{"mandatory":["preserve"]}'}});
  const scheme=await db.creationScheme.create({data:{name:'Preserved scheme',projectId:p.id,platformId:platform.id,ownerId:u.id,createdById:u.id,draft:'{"legacy":"unchanged"}',visibility:'private'}});
  const skill=await db.personalSkill.create({data:{name:'Preserved Skill',ownerId:u.id,createdById:u.id,versions:{create:{number:1,name:'Original',description:'',document:'{"fixture":true}',createdById:u.id}}}});
  const before={u,p,platform,scheme,skill};await db.$disconnect();migrateDatabaseFixture(fixture,['20260906220000_image_job_queue']);
  expect({u:await db.user.findUnique({where:{id:u.id}}),p:await db.productProject.findUnique({where:{id:p.id}}),platform:await db.commercePlatform.findUnique({where:{id:platform.id}}),scheme:await db.creationScheme.findUnique({where:{id:scheme.id}}),skill:await db.personalSkill.findUnique({where:{id:skill.id}})}).toEqual(before);
  expect(await db.imageJob.count()).toBe(0);expect(await db.imageJobBatch.count()).toBe(0);expect(await db.creationWorkspace.count()).toBe(0);
  expect(await db.$queryRawUnsafe('PRAGMA foreign_key_check')).toEqual([]);expect(await db.$queryRawUnsafe('PRAGMA integrity_check')).toEqual([{integrity_check:'ok'}]);
 });
});
