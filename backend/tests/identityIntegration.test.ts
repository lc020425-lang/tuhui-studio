import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
vi.hoisted(async()=>{(await import('./databaseFixture')).allocateDatabaseFixture();});
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../src/utils/prisma';
import { createApp } from '../src/app';
import { createIdentityService } from '../src/identity/service';
import { accountSession } from '../src/identity/session';
import { seedAdmin } from '../src/utils/seed';
const app=createApp(); const service=createIdentityService(prisma);
let adminId:string, memberId:string, memberToken:string, originalAdminToken:string;
async function admin() {const user=await prisma.user.findUniqueOrThrow({where:{id:adminId},include:{roles:true}});return {actor:{userId:user.id,tokenVersion:user.tokenVersion},token:accountSession(user).token};}
async function invite(roles=['operator']) {return service.invite((await admin()).actor,{roles,expiresInHours:24});}
const accept=(token:string,username:string,extra={})=>request(app).post('/api/identity/invitations/accept').send({token,username,password:'fixture-member-strong-password',...extra});
beforeAll(async()=>{
 const password=await bcrypt.hash('fixture-administrator-password',4);
 const a=await prisma.user.create({data:{username:'canonical-admin',password,roles:{create:{role:'admin'}}},include:{roles:true}});adminId=a.id;originalAdminToken=accountSession(a).token;
 const m=await prisma.user.create({data:{username:'canonical-member',password,roles:{create:{role:'operator'}}},include:{roles:true}});memberId=m.id;memberToken=accountSession(m).token;
});
afterAll(()=>prisma.$disconnect());
describe('unified account HTTP, invitations and revocation',()=>{
 it('uses the same bearer for creation and administration; never accepts legacy admin-only JWTs',async()=>{
  const session=await request(app).post('/api/user-auth/login').send({username:'canonical-admin',password:'fixture-administrator-password'});
  expect(session.status).toBe(200);expect(session.body.roles).toEqual(['admin']);expect(session.body.token===session.body.adminToken).toBe(true);
  expect((await request(app).get('/api/user-auth/me').auth(session.body.token,{type:'bearer'})).body.isAdmin).toBe(true);
  expect((await request(app).get('/api/identity/members').auth(session.body.token,{type:'bearer'})).status).toBe(200);
  const legacy=jwt.sign({adminId,tokenVersion:0},process.env.JWT_SECRET!);
  expect((await request(app).get('/api/identity/members').auth(legacy,{type:'bearer'})).status).toBe(401);
 });
 it('refuses anonymous and ordinary member management and role spoofing',async()=>{
  expect((await request(app).get('/api/identity/members')).status).toBe(401);
  expect((await request(app).post('/api/identity/invitations').auth(memberToken,{type:'bearer'}).send({roles:['admin'],expiresInHours:24,adminId})).status).toBe(403);
 });
 it('stores only the invitation digest and returns its secret exactly once',async()=>{
  const value=await invite(['operator','designer']);
  const stored=await prisma.memberInvitation.findUniqueOrThrow({where:{id:value.invitation.id}});
  expect(stored.tokenHash===value.token).toBe(false);expect(stored.tokenHash).toHaveLength(64);
  const listed=await service.invitations((await admin()).actor);
  expect(JSON.stringify(listed).includes(value.token)).toBe(false);expect(JSON.stringify(listed).includes(stored.tokenHash)).toBe(false);
  expect(JSON.stringify(await service.events((await admin()).actor)).includes(value.token)).toBe(false);
  const preview=await request(app).post('/api/identity/invitations/preview').send({token:value.token});
  expect(preview.status).toBe(200);expect(preview.headers['cache-control']).toBe('no-store');expect(preview.body.roles).toEqual(['operator','designer']);
 });
 it('rejects link-supplied roles and accepts exactly the server-stored roles',async()=>{
  const value=await invite(['designer','reviewer']);
  expect((await accept(value.token,'invited-person',{roles:['admin']})).status).toBe(400);
  const result=await accept(value.token,'invited-person');expect(result.status).toBe(201);expect(result.body.roles).toEqual(['designer','reviewer']);expect(result.body.isAdmin).toBe(false);
  expect((await accept(value.token,'reused-person')).status).toBe(400);
 });
 it('prevents concurrent redemption using independent database clients',async()=>{
  const value=await invite();const second=new PrismaClient();
  try {
   const results=await Promise.allSettled([service.accept({token:value.token,username:'first-racer',password:'fixture-password-123'}),createIdentityService(second).accept({token:value.token,username:'second-racer',password:'fixture-password-123'})]);
   expect(results.filter(row=>row.status==='fulfilled')).toHaveLength(1);
   expect(await prisma.user.count({where:{username:{in:['first-racer','second-racer']}}})).toBe(1);
  }finally{await second.$disconnect();}
 });
 it('rejects expired and revoked invitations',async()=>{
  const revoked=await invite();await service.revoke((await admin()).actor,revoked.invitation.id);
  expect((await accept(revoked.token,'revoked-person')).status).toBe(400);
  const expired=await invite();await prisma.memberInvitation.update({where:{id:expired.invitation.id},data:{expiresAt:new Date(0)}});
  expect((await accept(expired.token,'expired-person')).status).toBe(400);
 });
 it('rejects duplicate usernames without consuming a still-valid invitation',async()=>{
  const value=await invite();expect((await accept(value.token,'canonical-member')).status).toBe(409);
  expect((await prisma.memberInvitation.findUniqueOrThrow({where:{id:value.invitation.id}})).usedAt).toBeNull();
  expect((await accept(value.token,'new-name-after-conflict')).status).toBe(201);
 });
 it('preserves existing users and passwords across seed reruns',async()=>{
  const before=await prisma.user.findMany({select:{id:true,password:true,isActive:true,tokenVersion:true}});await seedAdmin();
  expect(await prisma.user.findMany({select:{id:true,password:true,isActive:true,tokenVersion:true}})).toEqual(before);
  expect(await prisma.admin.count()).toBe(0);
 });
 it('revokes current sessions on role change and ignores client role claims',async()=>{
  const before=await prisma.user.findUniqueOrThrow({where:{id:memberId}});
  const changed=await service.updateMember((await admin()).actor,memberId,{revision:before.identityRevision,roles:['operator','designer']});expect(changed.roles).toEqual(['operator','designer']);
  expect((await request(app).get('/api/user-auth/me').auth(memberToken,{type:'bearer'})).status).toBe(401);
  await expect(service.updateMember((await admin()).actor,memberId,{revision:before.identityRevision,roles:['admin']})).rejects.toMatchObject({statusCode:409});
 });
 it('blocks the last administrator in both API and direct DB constraints',async()=>{
  const current=await prisma.user.findUniqueOrThrow({where:{id:adminId}});
  const response=await request(app).patch('/api/identity/members/'+adminId).auth((await admin()).token,{type:'bearer'}).send({revision:current.identityRevision,isActive:false});expect(response.status).toBe(409);
  await expect(prisma.user.update({where:{id:adminId},data:{isActive:false}})).rejects.toThrow();
  await expect(prisma.userRole.delete({where:{userId_role:{userId:adminId,role:'admin'}}})).rejects.toThrow();
  expect((await prisma.user.findUniqueOrThrow({where:{id:adminId}})).isActive).toBe(true);
 });
 it('retired member creation/activation routes cannot bypass invitations or last-admin protection',async()=>{
  const token=(await admin()).token;
  expect((await request(app).post('/api/admin/users').auth(token,{type:'bearer'}).send({username:'bypass',password:'fixture-password-123',dailyGenerationQuota:10})).status).toBe(405);
  expect((await request(app).patch('/api/admin/users/'+adminId).auth(token,{type:'bearer'}).send({isActive:false})).status).toBe(405);
 });
 it('deactivation revokes login and all existing bearer sessions without deleting work',async()=>{
  const before=await prisma.user.findUniqueOrThrow({where:{id:memberId},include:{roles:true}});const token=accountSession(before).token;
  await service.updateMember((await admin()).actor,memberId,{revision:before.identityRevision,isActive:false});
  expect((await request(app).get('/api/user-auth/me').auth(token,{type:'bearer'})).status).toBe(401);
  expect((await request(app).post('/api/user-auth/login').send({username:before.username,password:'fixture-administrator-password'})).status).toBe(401);
  expect(await prisma.user.count({where:{id:memberId}})).toBe(1);
 });
 it('resets only the specified canonical account, not a same-name legacy administrator',async()=>{
  const user=await prisma.user.create({data:{username:'password-collision',password:await bcrypt.hash('old-member-password',4)}});
  const legacy=await prisma.admin.create({data:{username:user.username,password:await bcrypt.hash('unrelated-admin-password',4)}});
  const res=await request(app).post('/api/admin/users/'+user.id+'/reset-password').auth((await admin()).token,{type:'bearer'}).send({newPassword:'new-member-password'});expect(res.status).toBe(200);
  expect((await prisma.admin.findUniqueOrThrow({where:{id:legacy.id}})).password).toBe(legacy.password);
 });
 it('ordinary users cannot consume an invitation issued by a deactivated/demoted inviter',async()=>{
  const issuer=await prisma.user.create({data:{username:'temporary-inviter',password:'not-a-login',roles:{create:{role:'admin'}}}});
  const value=await service.invite({userId:issuer.id,tokenVersion:0},{roles:['operator'],expiresInHours:24});
  await service.updateMember((await admin()).actor,issuer.id,{revision:1,roles:['operator']});
  expect((await accept(value.token,'revoked-inviter-person')).status).toBe(400);
 });
 it('does not resurrect issued invitations when an inviter is re-promoted',async()=>{
  const issuer=await prisma.user.create({data:{username:'issuer-regrant',password:'not-a-login',roles:{create:{role:'admin'}}}});
  const value=await service.invite({userId:issuer.id,tokenVersion:0},{roles:['operator'],expiresInHours:24});
  const demoted=await service.updateMember((await admin()).actor,issuer.id,{revision:1,roles:['operator']});
  await service.updateMember((await admin()).actor,issuer.id,{revision:demoted.revision,roles:['admin']});
  expect((await accept(value.token,'resurrected-invite-person')).status).toBe(400);
  const current=await prisma.user.findUniqueOrThrow({where:{id:issuer.id}});
  await service.updateMember((await admin()).actor,issuer.id,{revision:current.identityRevision,roles:['operator']});
 });
 it('concurrent administrative self-deactivations cannot leave zero active administrators',async()=>{
  const other=await prisma.user.create({data:{username:'second-administrator',password:'not-a-login',roles:{create:{role:'admin'}}}});
  const first=await admin();const current=await prisma.user.findUniqueOrThrow({where:{id:adminId}});const second=new PrismaClient();
  try {
   const results=await Promise.allSettled([service.updateMember(first.actor,adminId,{revision:current.identityRevision,isActive:false}),createIdentityService(second).updateMember({userId:other.id,tokenVersion:0},other.id,{revision:1,isActive:false})]);
   expect(results.filter(row=>row.status==='fulfilled')).toHaveLength(1);
   expect(await prisma.user.count({where:{isActive:true,roles:{some:{role:'admin'}}}})).toBe(1);
   adminId=(await prisma.user.findFirstOrThrow({where:{isActive:true,roles:{some:{role:'admin'}}}})).id;
  }finally{await second.$disconnect();}
 });
 it('transfers only explicitly listed ownership atomically, preserving origin and privacy',async()=>{
  const owner=await prisma.user.create({data:{username:'handoff-source',password:'not-a-login'}});
  const to=await prisma.user.create({data:{username:'handoff-recipient',password:'not-a-login'}});
  const project=await prisma.productProject.create({data:{sku:'HANDOFF-1',name:'Private product',ownerId:owner.id,createdById:owner.id,visibility:'private'}});
  await expect(service.handoff((await admin()).actor,{fromUserId:owner.id,toUserId:to.id,items:[{type:'project',id:project.id},{type:'asset',id:'missing'}]})).rejects.toMatchObject({statusCode:409});
  expect((await prisma.productProject.findUniqueOrThrow({where:{id:project.id}})).ownerId).toBe(owner.id);
  const moved=await service.handoff((await admin()).actor,{fromUserId:owner.id,toUserId:to.id,items:[{type:'project',id:project.id}]});expect(moved.count).toBe(1);
  expect(await prisma.productProject.findUniqueOrThrow({where:{id:project.id}})).toMatchObject({ownerId:to.id,createdById:owner.id,visibility:'private'});
  const event=await prisma.identityEvent.findUniqueOrThrow({where:{id:moved.eventId}});
  expect(JSON.parse(event.detail)).toMatchObject({fromUserId:owner.id,toUserId:to.id});
  await expect(prisma.identityEvent.update({where:{id:event.id},data:{detail:'{}'}})).rejects.toThrow();
  await expect(prisma.identityEvent.delete({where:{id:event.id}})).rejects.toThrow();
 });
 it('rejects partial private-scope handoffs and accepts an explicit coherent scope in any order',async()=>{
  const owner=await prisma.user.create({data:{username:'private-scope-owner',password:'not-a-login'}});
  const receiver=await prisma.user.create({data:{username:'private-scope-recipient',password:'not-a-login'}});
  const p=await prisma.productProject.create({data:{sku:'PRIVATE-HANDOFF',name:'Private parent',ownerId:owner.id,createdById:owner.id,visibility:'private'}});
  const asset=await prisma.asset.create({data:{name:'Private child',ownerId:owner.id,createdById:owner.id,visibility:'private',projectId:p.id}});
  const base={fromUserId:owner.id,toUserId:receiver.id};
  await expect(service.handoff((await admin()).actor,{...base,items:[{type:'asset',id:asset.id}]})).rejects.toMatchObject({statusCode:409});
  await expect(service.handoff((await admin()).actor,{...base,items:[{type:'project',id:p.id}]})).rejects.toMatchObject({statusCode:409});
  expect((await prisma.asset.findUniqueOrThrow({where:{id:asset.id}})).ownerId).toBe(owner.id);
  expect((await prisma.productProject.findUniqueOrThrow({where:{id:p.id}})).ownerId).toBe(owner.id);
  expect((await service.handoff((await admin()).actor,{...base,items:[{type:'asset',id:asset.id},{type:'project',id:p.id}]})).count).toBe(2);
  expect((await prisma.asset.findUniqueOrThrow({where:{id:asset.id}})).createdById).toBe(owner.id);
 });
 it('lists explicit handoff candidates using server-side owner/type pagination',async()=>{
  const source=await prisma.user.findUniqueOrThrow({where:{username:'private-scope-recipient'}});
  const token=(await admin()).token;
  const response=await request(app).get('/api/identity/handoff-candidates').auth(token,{type:'bearer'}).query({ownerId:source.id,kind:'asset',page:1,pageSize:1});
  expect(response.status).toBe(200);expect(response.body.items).toHaveLength(1);expect(response.body.items[0]).toMatchObject({type:'asset',name:'Private child'});
  expect(response.body.items[0].projectId).toBeTypeOf('string');
  expect((await request(app).get('/api/identity/handoff-candidates').query({ownerId:source.id,kind:'asset'})).status).toBe(401);
 });
 it('transfers Personal Skills through the central explicit audit path without changing origin/history',async()=>{
  const source=await prisma.user.create({data:{username:'skill-transfer-owner',password:'not-a-login'}});
  const receiver=await prisma.user.create({data:{username:'skill-transfer-recipient',password:'not-a-login'}});
  const skill=await prisma.personalSkill.create({data:{ownerId:source.id,createdById:source.id,name:'Transfer-only fixture',versions:{create:{number:1,name:'Transfer-only fixture',description:'',document:'{}',createdById:source.id}}},include:{versions:true}});
  const moved=await service.handoff((await admin()).actor,{fromUserId:source.id,toUserId:receiver.id,items:[{type:'skill',id:skill.id}]});expect(moved.count).toBe(1);
  expect(await prisma.personalSkill.findUniqueOrThrow({where:{id:skill.id}})).toMatchObject({ownerId:receiver.id,createdById:source.id,revision:2});
  expect(await prisma.skillVersion.findMany({where:{skillId:skill.id}})).toEqual(skill.versions);
 });
 it('canonical admins see private business records through ordinary project routes',async()=>{
  const projects=await request(app).get('/api/projects').auth((await admin()).token,{type:'bearer'});expect(projects.status).toBe(200);expect(projects.body.items.some((row:{sku:string})=>row.sku==='HANDOFF-1')).toBe(true);
 });
});
