import {assetReadFilter, schemeFilter} from '../assets/access';
import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Prisma, PrismaClient } from '@prisma/client';
import { HttpError } from '../utils/httpError';
import { IdentityActor, objectFields, parseRoles, rolesFromRows, validatePassword, validateUsername } from './types';
import { identityWrite, requireCurrentAccount } from './transaction';
import { accountSession } from './session';
export const memberSelect = { id:true, username:true, isActive:true, identityRevision:true, createdAt:true, roles:true } as const;
type Member = Prisma.UserGetPayload<{select:typeof memberSelect}>;
export function memberView(member: Member) { return { id:member.id, username:member.username, isActive:member.isActive, revision:member.identityRevision, roles:rolesFromRows(member.roles), createdAt:member.createdAt.toISOString() }; }
const invitationSelect = {id:true,roles:true,expiresAt:true,revokedAt:true,usedAt:true,createdAt:true,createdById:true} as const;
function invitationView(row: Prisma.MemberInvitationGetPayload<{select:typeof invitationSelect}>) { return {...row,roles:parseRoles(JSON.parse(row.roles))}; }
function tokenHash(token: unknown) {
  if(typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new HttpError(400,'Invitation is invalid, expired, revoked or already used');
  return createHash('sha256').update(token).digest('hex');
}
function pagination(page: number, pageSize: number) {
  if(!Number.isSafeInteger(page) || page<1 || page>100000 || !Number.isSafeInteger(pageSize) || pageSize<1 || pageSize>100) throw new HttpError(400,'Invalid pagination');
  return {skip:(page-1)*pageSize,take:pageSize+1};
}
async function usableInvitation(tx: Prisma.TransactionClient, hash: string, now: Date) {
  const row = await tx.memberInvitation.findUnique({where:{tokenHash:hash},include:{creator:{select:{isActive:true,roles:true}}}});
  if(!row || row.revokedAt || row.usedAt || row.expiresAt<=now || !row.creator.isActive || !row.creator.roles.some(role=>role.role==='admin')) throw new HttpError(400,'Invitation is invalid, expired, revoked or already used');
  return row;
}
export function createIdentityService(db: PrismaClient) {
 return {
  async members(actor: IdentityActor,page=1,pageSize=30) {
    await requireCurrentAccount(db,actor,true);
    const rows=await db.user.findMany({...pagination(page,pageSize),orderBy:[{createdAt:'desc'},{id:'asc'}],select:memberSelect});
    return {items:rows.slice(0,pageSize).map(memberView),page,pageSize,hasMore:rows.length>pageSize};
  },
  async updateMember(actor: IdentityActor,id:string,input:unknown) {
    const data=objectFields(input,['revision','roles','isActive']);
    if(!Number.isSafeInteger(data.revision) || Number(data.revision)<1 || (data.roles===undefined && data.isActive===undefined) || (data.isActive!==undefined && typeof data.isActive!=='boolean')) throw new HttpError(400,'A revision and valid member changes are required');
    const roles=data.roles===undefined ? undefined : parseRoles(data.roles);
    return identityWrite(db,async tx=>{
      await requireCurrentAccount(tx,actor,true);
      const before=await tx.user.findUnique({where:{id},include:{roles:true}});
      if(!before) throw new HttpError(404,'Member not found');
      if(before.identityRevision!==data.revision) throw new HttpError(409,'Member changed; reload before saving');
      const nextRoles=roles || rolesFromRows(before.roles);
      const active=data.isActive===undefined ? before.isActive : data.isActive as boolean;
      if(before.isActive && before.roles.some(row=>row.role==='admin') && (!active || !nextRoles.includes('admin'))) {
        if(await tx.user.count({where:{isActive:true,roles:{some:{role:'admin'}}}})<=1) throw new HttpError(409,'Cannot disable or demote the last active administrator');
      }
      // Removing administrator authority permanently revokes that member's
      // outstanding invitations. Later reactivation/re-promotion cannot revive them.
      if(before.roles.some(row=>row.role==='admin') && (!active || !nextRoles.includes('admin'))) {
        await tx.memberInvitation.updateMany({where:{createdById:id,usedAt:null,revokedAt:null},data:{revokedAt:new Date()}});
      }
      if(roles) {
        await tx.userRole.deleteMany({where:{userId:id,role:{notIn:roles}}});
        for(const role of roles.filter(role=>!before.roles.some(row=>row.role===role))) await tx.userRole.create({data:{userId:id,role}});
      }
      const after=await tx.user.update({where:{id},data:{isActive:active,identityRevision:{increment:1},tokenVersion:{increment:1}},select:memberSelect});
      await tx.identityEvent.create({data:{type:'member.updated',actorId:actor.userId,subjectId:id,detail:JSON.stringify({before:memberView(before),after:memberView(after)})}});
      return memberView(after);
    });
  },
  async invitations(actor:IdentityActor,page=1,pageSize=30) {
    await requireCurrentAccount(db,actor,true);
    const rows=await db.memberInvitation.findMany({...pagination(page,pageSize),orderBy:[{createdAt:'desc'},{id:'asc'}],select:invitationSelect});
    return {items:rows.slice(0,pageSize).map(invitationView),page,pageSize,hasMore:rows.length>pageSize};
  },
  async invite(actor:IdentityActor,input:unknown) {
    const data=objectFields(input,['roles','expiresInHours']); const roles=parseRoles(data.roles);
    if(!Number.isInteger(data.expiresInHours) || Number(data.expiresInHours)<1 || Number(data.expiresInHours)>168) throw new HttpError(400,'Invitation expiry must be 1 to 168 hours');
    const token=randomBytes(32).toString('base64url'); const hash=tokenHash(token);
    const invitation=await identityWrite(db,async tx=>{
      await requireCurrentAccount(tx,actor,true);
      const row=await tx.memberInvitation.create({data:{tokenHash:hash,roles:JSON.stringify(roles),expiresAt:new Date(Date.now()+Number(data.expiresInHours)*3600000),createdById:actor.userId},select:invitationSelect});
      await tx.identityEvent.create({data:{type:'invitation.created',actorId:actor.userId,detail:JSON.stringify({invitationId:row.id,roles,expiresAt:row.expiresAt})}});
      return invitationView(row);
    });
    return {invitation,token};
  },
  async revoke(actor:IdentityActor,id:string) {
    await identityWrite(db,async tx=>{
      await requireCurrentAccount(tx,actor,true);
      const row=await tx.memberInvitation.findUnique({where:{id}});
      if(!row) throw new HttpError(404,'Invitation not found');
      if(row.usedAt) throw new HttpError(409,'Invitation already used; manage the member instead');
      if(row.revokedAt) return;
      await tx.memberInvitation.update({where:{id},data:{revokedAt:new Date()}});
      await tx.identityEvent.create({data:{type:'invitation.revoked',actorId:actor.userId,detail:JSON.stringify({invitationId:id})}});
    });
    return {success:true};
  },
  async preview(input:unknown) {
    const data=objectFields(input,['token']);
    const row=await usableInvitation(db,tokenHash(data.token),new Date());
    return {roles:parseRoles(JSON.parse(row.roles)),expiresAt:row.expiresAt};
  },
  async accept(input:unknown) {
    const data=objectFields(input,['token','username','password']); const hash=tokenHash(data.token);
    const username=validateUsername(data.username);
    const preview=await usableInvitation(db,hash,new Date());
    const password=validatePassword(data.password,parseRoles(JSON.parse(preview.roles)).includes('admin'));
    const encrypted=await bcrypt.hash(password,12);
    try {
      return await identityWrite(db,async tx=>{
        const now=new Date(); const invite=await usableInvitation(tx,hash,now); const roles=parseRoles(JSON.parse(invite.roles));
        validatePassword(password,roles.includes('admin'));
        // A name occupied in either legacy store is reserved, not an implicit mapping.
        if(await tx.user.findUnique({where:{username},select:{id:true}}) || await tx.admin.findUnique({where:{username},select:{id:true}})) throw new HttpError(409,'Username is unavailable');
        const claimed=await tx.memberInvitation.updateMany({where:{id:invite.id,usedAt:null,revokedAt:null,expiresAt:{gt:now}},data:{usedAt:now}});
        if(claimed.count!==1) throw new HttpError(400,'Invitation is invalid, expired, revoked or already used');
        const user=await tx.user.create({data:{username,password:encrypted,roles:{create:roles.map(role=>({role}))}},include:{roles:true}});
        await tx.memberInvitation.update({where:{id:invite.id},data:{usedById:user.id}});
        await tx.identityEvent.create({data:{type:'invitation.accepted',actorId:user.id,subjectId:user.id,detail:JSON.stringify({invitationId:invite.id,invitedById:invite.createdById,roles})}});
        return accountSession(user);
      });
    } catch(error) {
      if(error && typeof error==='object' && 'code' in error && error.code==='P2002') throw new HttpError(409,'Username is unavailable');
      throw error;
    }
  },
  async handoff(actor:IdentityActor,input:unknown) {
    const data=objectFields(input,['fromUserId','toUserId','items']);
    if(typeof data.fromUserId!=='string' || typeof data.toUserId!=='string' || data.fromUserId===data.toUserId || !Array.isArray(data.items) || !data.items.length || data.items.length>100) throw new HttpError(400,'Select distinct members and 1 to 100 explicit objects');
    const items=data.items.map(item=>{
      const row=objectFields(item,['type','id']);
      if(!['project','scheme','asset','skill'].includes(String(row.type)) || typeof row.id!=='string' || !row.id) throw new HttpError(400,'Unsupported handoff item');
      return {type:row.type as 'project'|'scheme'|'asset'|'skill',id:row.id};
    });
    if(new Set(items.map(item=>item.type+':'+item.id)).size!==items.length) throw new HttpError(400,'Duplicate handoff item');
    const fromUserId=data.fromUserId, toUserId=data.toUserId;
    return identityWrite(db,async tx=>{
      await requireCurrentAccount(tx,actor,true);
      const recipient=await tx.user.findUnique({where:{id:toUserId},select:{isActive:true,roles:true}});
      if(!recipient?.isActive) throw new HttpError(409,'Recipient must be an active member');
      if(!await tx.user.findUnique({where:{id:fromUserId},select:{id:true}})) throw new HttpError(404,'Original owner not found');
      for(const item of items) {
        const where={id:item.id,ownerId:fromUserId};
        const changed=item.type==='project' ? await tx.productProject.updateMany({where,data:{ownerId:toUserId,revision:{increment:1}}}) : item.type==='scheme' ? await tx.creationScheme.updateMany({where,data:{ownerId:toUserId,revision:{increment:1}}}) : item.type==='skill' ? await tx.personalSkill.updateMany({where,data:{ownerId:toUserId,revision:{increment:1}}}) : await tx.asset.updateMany({where:{...where,deletedAt:null},data:{ownerId:toUserId}});
        if(changed.count!==1) throw new HttpError(409,'An object is unavailable or no longer belongs to the original owner; nothing transferred');
      }
      // Validate the FINAL explicitly selected scope, independent of item order.
      // No implicit parent transfer or visibility widening is permitted.
      const recipientActor={userId:toUserId,isAdmin:recipient.roles.some(row=>row.role==='admin')};
      for(const item of items) {
        if(item.type==='asset' && !await tx.asset.findFirst({where:{id:item.id,AND:[assetReadFilter(recipientActor)]},select:{id:true}})) throw new HttpError(409,'Recipient cannot access the private parent scope; explicitly include necessary parents or cancel the handoff');
        if(item.type==='scheme' && !await tx.creationScheme.findFirst({where:{id:item.id,AND:[schemeFilter(recipientActor)]},select:{id:true}})) throw new HttpError(409,'Recipient cannot access the private parent project; nothing transferred');
      }
      const projectIds=items.filter(item=>item.type==='project').map(item=>item.id);
      const schemeIds=items.filter(item=>item.type==='scheme').map(item=>item.id);
      // Moving a private parent must not strand unselected children with their
      // unchanged owners. Check affected owners using the SAME DB read filters.
      const affectedSchemes=await tx.creationScheme.findMany({where:{OR:[{id:{in:schemeIds}},{projectId:{in:projectIds}}]},select:{id:true,ownerId:true}});
      const affectedAssets=await tx.asset.findMany({where:{deletedAt:null,OR:[{projectId:{in:projectIds}},{schemeId:{in:schemeIds}},{scheme:{is:{projectId:{in:projectIds}}}}]},select:{id:true,ownerId:true}});
      for(const ownerId of new Set([...affectedSchemes,...affectedAssets].map(row=>row.ownerId))) {
        const owner=await tx.user.findUniqueOrThrow({where:{id:ownerId},select:{roles:true}});
        const scopeActor={userId:ownerId,isAdmin:owner.roles.some(row=>row.role==='admin')};
        const ownedSchemes=affectedSchemes.filter(row=>row.ownerId===ownerId).map(row=>row.id);
        const ownedAssets=affectedAssets.filter(row=>row.ownerId===ownerId).map(row=>row.id);
        if(ownedSchemes.length!==await tx.creationScheme.count({where:{id:{in:ownedSchemes},AND:[schemeFilter(scopeActor)]}}) || ownedAssets.length!==await tx.asset.count({where:{id:{in:ownedAssets},AND:[assetReadFilter(scopeActor)]}})) throw new HttpError(409,'Private parent handoff would strand unselected content; select a coherent explicit scope or cancel');
      }
      const event=await tx.identityEvent.create({data:{type:'ownership.transferred',actorId:actor.userId,subjectId:fromUserId,detail:JSON.stringify({fromUserId,toUserId,items})}});
      return {success:true,eventId:event.id,count:items.length};
    });
  },
  async candidates(actor:IdentityActor,input:unknown) {
    const value=objectFields(input,['ownerId','kind','page','pageSize']);
    if(typeof value.ownerId!=='string' || !/^[0-9a-f-]{36}$/i.test(value.ownerId) || !['project','scheme','asset','skill'].includes(String(value.kind))) throw new HttpError(400,'Select an existing owner and supported resource type');
    const page=Number(value.page||1),pageSize=Number(value.pageSize||30),window=pagination(page,pageSize);
    await requireCurrentAccount(db,actor,true);
    const ownerId=value.ownerId;const orderBy=[{updatedAt:'desc' as const},{id:'asc' as const}];
    let items:Array<{id:string;type:string;name:string;projectId:string|null;schemeId:string|null;revision:number|null;archived:boolean}>;
    if(value.kind==='project') items=(await db.productProject.findMany({where:{ownerId},...window,orderBy,select:{id:true,name:true,revision:true,archivedAt:true}})).map(row=>({id:row.id,type:'project',name:row.name,projectId:null,schemeId:null,revision:row.revision,archived:Boolean(row.archivedAt)}));
    else if(value.kind==='scheme') items=(await db.creationScheme.findMany({where:{ownerId},...window,orderBy,select:{id:true,name:true,projectId:true,revision:true,archivedAt:true}})).map(row=>({id:row.id,type:'scheme',name:row.name,projectId:row.projectId,schemeId:null,revision:row.revision,archived:Boolean(row.archivedAt)}));
    else if(value.kind==='asset') items=(await db.asset.findMany({where:{ownerId,deletedAt:null},...window,orderBy,select:{id:true,name:true,projectId:true,schemeId:true}})).map(row=>({...row,type:'asset',revision:null,archived:false}));
    else items=(await db.personalSkill.findMany({where:{ownerId},...window,orderBy,select:{id:true,name:true,revision:true,archivedAt:true}})).map(row=>({id:row.id,type:'skill',name:row.name,projectId:null,schemeId:null,revision:row.revision,archived:Boolean(row.archivedAt)}));
    return {items:items.slice(0,pageSize),page,pageSize,hasMore:items.length>pageSize};
  },
  async events(actor:IdentityActor,page=1,pageSize=30) {
    await requireCurrentAccount(db,actor,true);
    const rows=await db.identityEvent.findMany({...pagination(page,pageSize),orderBy:[{createdAt:'desc'},{id:'asc'}]});
    return {items:rows.slice(0,pageSize).map(row=>({...row,detail:JSON.parse(row.detail)})),page,pageSize,hasMore:rows.length>pageSize};
  }
 };
}
