import {afterAll,describe,expect,it,vi} from 'vitest';
const fixture=await vi.hoisted(async()=> (await import('./databaseFixture')).allocateDatabaseFixture({excludeMigrations:['20260906233000_generated_asset_limits']}));
import {PrismaClient} from '@prisma/client';import {randomUUID} from 'node:crypto';import {migrateDatabaseFixture} from './databaseFixture';
const db=new PrismaClient({datasources:{db:{url:fixture.databaseUrl}}});afterAll(()=>db.$disconnect());
describe('generated output storage bound migration preserves history',()=>{
 it('copies every existing version/reference exactly and retains immutability and foreign keys',async()=>{
  const owner=await db.user.create({data:{username:'migration-output-owner',password:'not-a-login'}});const asset=await db.asset.create({data:{ownerId:owner.id,createdById:owner.id,name:'Preserved private asset',visibility:'private'}});
  const version=await db.assetVersion.create({data:{assetId:asset.id,createdById:owner.id,name:'Preserved v1',number:1,mime:'image/png',width:64,height:64,bytes:100,checksum:'a'.repeat(64),storageKey:randomUUID(),previewKey:randomUUID()}});
  const ref=await db.assetReference.create({data:{assetVersionId:version.id,role:'product-subject',assetName:asset.name,assetDescription:'',assetOwnerId:owner.id,createdById:owner.id}});
  await db.$disconnect();migrateDatabaseFixture(fixture,['20260906233000_generated_asset_limits']);
  expect(await db.assetVersion.findUnique({where:{id:version.id}})).toEqual(version);expect(await db.assetReference.findUnique({where:{id:ref.id}})).toEqual(ref);expect(await db.asset.findUnique({where:{id:asset.id}})).toEqual(asset);
  await expect(db.assetVersion.update({where:{id:version.id},data:{name:'Not allowed'}})).rejects.toThrow();await expect(db.asset.update({where:{id:asset.id},data:{deletedAt:new Date()}})).rejects.toThrow();
  expect(await db.$queryRawUnsafe('PRAGMA foreign_key_check')).toEqual([]);expect(await db.$queryRawUnsafe('PRAGMA integrity_check')).toEqual([{integrity_check:'ok'}]);
 });
});
