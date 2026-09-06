import {PrismaClient} from '@prisma/client';
import {HttpError} from '../utils/httpError';
import {identityWrite} from './transaction';
export interface ExplicitLegacyMapping {adminId:string;userId:string;source:'local-bootstrap-record'|'operator-reviewed-ids';reason:string;recordDigest?:string}
/** OFFLINE ONLY. Never mount on an HTTP endpoint or call during login/seed.
 * The operator supplies BOTH existing stable IDs from reviewed provenance.
 * Passwords, active state, ownership and original creators are not rewritten.
 */
export async function mapLegacyAdministrator(db:PrismaClient,input:ExplicitLegacyMapping) {
 if(!/^[0-9a-f-]{36}$/i.test(input.adminId) || !/^[0-9a-f-]{36}$/i.test(input.userId) || !['local-bootstrap-record','operator-reviewed-ids'].includes(input.source) || typeof input.reason!=='string' || input.reason.trim().length<16 || input.reason.length>4000 || (input.source==='local-bootstrap-record' && !/^[a-f0-9]{64}$/.test(input.recordDigest||''))) throw new HttpError(400,'Explicit reviewed legacy IDs and provenance are required');
 return identityWrite(db,async tx=>{
  const [legacy,user,existing]=await Promise.all([tx.admin.findUnique({where:{id:input.adminId}}),tx.user.findUnique({where:{id:input.userId}}),tx.legacyAdminIdentity.findFirst({where:{OR:[{adminId:input.adminId},{userId:input.userId}]}})]);
  if(existing) throw new HttpError(409,'Legacy identity is already mapped; mapping is immutable');
  if(!legacy || !user) throw new HttpError(404,'Explicit legacy account IDs were not found');
  if(!user.isActive) throw new HttpError(409,'Explicit mapping cannot reactivate a disabled member');
  const provenance=JSON.stringify({source:input.source,reason:input.reason.trim(),...(input.recordDigest?{recordDigest:input.recordDigest}:{})});
  const mapping=await tx.legacyAdminIdentity.create({data:{adminId:legacy.id,userId:user.id,provenance}});
  await tx.userRole.upsert({where:{userId_role:{userId:user.id,role:'admin'}},create:{userId:user.id,role:'admin'},update:{}});
  await tx.user.update({where:{id:user.id},data:{tokenVersion:{increment:1},identityRevision:{increment:1}}});
  await tx.admin.update({where:{id:legacy.id},data:{tokenVersion:{increment:1}}});
  await tx.identityEvent.create({data:{type:'identity.legacy-mapped',actorId:user.id,subjectId:user.id,detail:JSON.stringify({adminId:legacy.id,userId:user.id,provenance:JSON.parse(provenance)})}});
  return {adminId:mapping.adminId,userId:mapping.userId};
 });
}
