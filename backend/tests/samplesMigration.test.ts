import {afterAll,describe,expect,it,vi} from 'vitest';
const fixture=await vi.hoisted(async()=> (await import('./databaseFixture')).allocateDatabaseFixture({excludeMigrations:['20260906230000_sample_results']}));
import {PrismaClient} from '@prisma/client';
import {migrateDatabaseFixture} from './databaseFixture';
const db=new PrismaClient({datasources:{db:{url:fixture.databaseUrl}}});afterAll(()=>db.$disconnect());
describe('sample results additive migration',()=>{
 it('preserves an existing project/workspace and creates no sample or generated result',async()=>{
  const u=await db.user.create({data:{username:'sample-migration-fixture',password:'not-a-login'}}),p=await db.commercePlatform.create({data:{name:'Fixture platform'}});
  const project=await db.productProject.create({data:{sku:'SAMPLE-MIGRATION',name:'Preserved',ownerId:u.id,createdById:u.id,visibility:'private'}});
  const scheme=await db.creationScheme.create({data:{projectId:project.id,platformId:p.id,name:'Preserved',ownerId:u.id,createdById:u.id}});
  const workspace=await db.creationWorkspace.create({data:{schemeId:scheme.id,input:'{"fixture":"preserved"}',dependencyStamp:'{}'}});
  await db.$disconnect();migrateDatabaseFixture(fixture,['20260906230000_sample_results']);
  expect(await db.creationWorkspace.findUnique({where:{schemeId:scheme.id}})).toEqual(workspace);
  expect(await db.$queryRawUnsafe('SELECT COUNT(*) AS n FROM ImageJobStoredResult')).toEqual([{n:0n}]);
  expect(await db.$queryRawUnsafe('SELECT COUNT(*) AS n FROM CreationSampleChoice')).toEqual([{n:0n}]);
  expect(await db.$queryRawUnsafe('PRAGMA foreign_key_check')).toEqual([]);
 });
});
