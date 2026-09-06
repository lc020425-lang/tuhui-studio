import {afterAll,describe,expect,it,vi} from 'vitest';
const fixture=await vi.hoisted(async()=>{const f=await import('./databaseFixture');return f.allocateDatabaseFixture({excludeMigrations:['20260906110000_unified_identity','20260906120000_personal_skills']});});
import {PrismaClient} from '@prisma/client';
import {migrateDatabaseFixture} from './databaseFixture';
import {randomUUID} from 'node:crypto';
const db=new PrismaClient({datasources:{db:{url:fixture.databaseUrl}}});
const userId=randomUUID(),adminId=randomUUID(),projectId=randomUUID();
afterAll(()=>db.$disconnect());
describe('populated legacy database identity upgrade',()=>{
 it('upgrades additively, preserving history and refusing same-name auto-association',async()=>{
  await db.$executeRawUnsafe('INSERT INTO "User" (id,username,password,isActive,updatedAt) VALUES (?,?,?,?,CURRENT_TIMESTAMP)',userId,'same-name','preserved-member-hash',false);
  await db.$executeRawUnsafe('INSERT INTO "Admin" (id,username,password,updatedAt) VALUES (?,?,?,CURRENT_TIMESTAMP)',adminId,'same-name','preserved-admin-hash');
  await db.$executeRawUnsafe('INSERT INTO "ProductProject" (id,sku,name,ownerId,createdById,visibility,updatedAt) VALUES (?,?,?,?,?,?,CURRENT_TIMESTAMP)',projectId,'LEGACY-KEPT','Preserved project',userId,userId,'private');
  await db.$disconnect();migrateDatabaseFixture(fixture,['20260906110000_unified_identity']);
  const user=await db.user.findUniqueOrThrow({where:{id:userId},include:{roles:true}});
  expect(user).toMatchObject({isActive:false,password:'preserved-member-hash',tokenVersion:0});expect(user.roles.map(r=>r.role)).toEqual(['operator']);
  expect(await db.legacyAdminIdentity.count()).toBe(0);expect(await db.userRole.count({where:{role:'admin'}})).toBe(0);
  expect(await db.admin.findUniqueOrThrow({where:{id:adminId}})).toMatchObject({password:'preserved-admin-hash'});
  expect(await db.productProject.findUniqueOrThrow({where:{id:projectId}})).toMatchObject({ownerId:userId,createdById:userId,visibility:'private'});
  expect(await db.$queryRawUnsafe('PRAGMA foreign_key_check')).toEqual([]);
 });
 it('provides a separate explicit offline mapping operation instead of guessing identities',async()=>{
  const mapping=await import('../src/identity/mapping').catch(()=>null);
  expect(mapping?.mapLegacyAdministrator).toBeTypeOf('function');
  await expect(mapping!.mapLegacyAdministrator(db,{adminId,userId,source:'operator-reviewed-ids',reason:'Reviewed explicit fixture account IDs, not matching names'})).rejects.toMatchObject({statusCode:409});
  expect((await db.user.findUniqueOrThrow({where:{id:userId}})).isActive).toBe(false);
  const active=await db.user.create({data:{username:'explicit-different-name',password:'unchanged-independent-hash'}});
  await mapping!.mapLegacyAdministrator(db,{adminId,userId:active.id,source:'operator-reviewed-ids',reason:'Reviewed explicit fixture account IDs, names intentionally differ'});
  expect(await db.user.findUniqueOrThrow({where:{id:active.id},include:{roles:true}})).toMatchObject({password:'unchanged-independent-hash',tokenVersion:1,roles:[{role:'admin'}]});
  expect((await db.user.findUniqueOrThrow({where:{id:userId}})).password).toBe('preserved-member-hash');
  expect((await db.admin.findUniqueOrThrow({where:{id:adminId}})).password).toBe('preserved-admin-hash');
  await expect(mapping!.mapLegacyAdministrator(db,{adminId,userId:active.id,source:'operator-reviewed-ids',reason:'Attempting a second explicit association'})).rejects.toMatchObject({statusCode:409});
  await expect(db.legacyAdminIdentity.update({where:{adminId},data:{userId}})).rejects.toThrow();
  expect(await db.$queryRawUnsafe('PRAGMA foreign_key_check')).toEqual([]);
 });
});
