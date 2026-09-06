import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { PrismaClient, User } from '@prisma/client';
import { getJwtSecret, isDefaultAdminPasswordConfigured } from '../config/environment';
import { HttpError } from '../utils/httpError';
import { isLoopbackAddress } from '../utils/ipAddress';
import { IdentityActor, rolesFromRows, validatePassword } from './types';
import { identityWrite, requireCurrentAccount } from './transaction';
export function accountSession(user: Pick<User, 'id' | 'username' | 'tokenVersion'> & {roles: {role:string}[]}) {
  const roles = rolesFromRows(user.roles);
  const token = jwt.sign({ userId: user.id, tokenVersion: user.tokenVersion, tokenType: 'user' }, getJwtSecret(), { expiresIn: (process.env.JWT_EXPIRES_IN || '7d') as jwt.SignOptions['expiresIn'] });
  const isAdmin = roles.includes('admin');
  // adminToken is a temporary wire-compatibility alias, not a second identity/session.
  return { token, ...(isAdmin ? { adminToken: token } : {}), userId: user.id, username: user.username, roles, isAdmin };
}
export async function loginAccount(db: PrismaClient, username: string, password: string, address: string | undefined, adminOnly = false) {
  const user = await db.user.findUnique({ where: { username }, include: { roles: true } });
  if (!user || !user.isActive || !(await bcrypt.compare(password, user.password))) throw new HttpError(401, 'Invalid username or password');
  if (adminOnly && !user.roles.some(row => row.role === 'admin')) throw new HttpError(403, 'Administrator role required');
  if (user.isBootstrap && isDefaultAdminPasswordConfigured() && !isLoopbackAddress(address)) throw new HttpError(403, 'Default administrator credentials can only be used locally');
  return accountSession(user);
}
export async function changeAccountPassword(db: PrismaClient, actor: IdentityActor, current: string, next: string) {
  const before = await db.user.findUnique({ where: {id:actor.userId}, include: {roles:true} });
  if (!before || !(await bcrypt.compare(current, before.password))) throw new HttpError(400, 'Current password is incorrect');
  if (next === current) throw new HttpError(400, 'New password must differ from current password');
  const hash = await bcrypt.hash(validatePassword(next, before.roles.some(row => row.role === 'admin')), 12);
  await identityWrite(db, async tx => {
    const user = await requireCurrentAccount(tx, actor);
    if (user.password !== before.password) throw new HttpError(409, 'Password changed; sign in again');
    validatePassword(next, user.roles.some(row => row.role === 'admin'));
    await tx.user.update({where:{id:user.id},data:{password:hash,tokenVersion:{increment:1},identityRevision:{increment:1},isBootstrap:false}});
    await tx.identityEvent.create({data:{type:'password.changed',actorId:user.id,subjectId:user.id,detail:'{}'}});
  });
}

export async function resetAccountPassword(db:PrismaClient,actor:IdentityActor,id:string,password:unknown) {
  const before=await db.user.findUnique({where:{id},include:{roles:true}});
  if(!before) throw new HttpError(404,'User not found');
  const hash=await bcrypt.hash(validatePassword(password,before.roles.some(row=>row.role==='admin')),12);
  await identityWrite(db,async tx=>{
    await requireCurrentAccount(tx,actor,true);
    const user=await tx.user.findUnique({where:{id},include:{roles:true}});
    if(!user) throw new HttpError(404,'User not found');
    validatePassword(password,user.roles.some(row=>row.role==='admin'));
    await tx.user.update({where:{id},data:{password:hash,tokenVersion:{increment:1},identityRevision:{increment:1},isBootstrap:false}});
    await tx.identityEvent.create({data:{type:'password.reset',actorId:actor.userId,subjectId:id,detail:'{}'}});
  });
  return {success:true,username:before.username};
}
