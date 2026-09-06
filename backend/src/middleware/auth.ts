import { trackMaintenanceHandler } from '../services/maintenance';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../config/environment';
import { prisma } from '../utils/prisma';
import { IdentityActor, Role, rolesFromRows } from '../identity/types';
import { HttpError } from '../utils/httpError';
export interface UserAuthRequest extends Request {
  userId?: string;
  adminId?: string; // Canonical User ID, populated only from the current server-side admin role.
  userPermissions?: UserPermissions;
  userRoles?: Role[];
  sessionTokenVersion?: number;
}
export interface AuthRequest extends UserAuthRequest {}
export const USER_PERMISSION_KEYS = [
  'canUseWorkspace',
  'canUseProductTools',
  'canUseProductSuite',
  'canUseGallery',
  'canUseSharedPresets',
] as const;

export type UserPermission = typeof USER_PERMISSION_KEYS[number];
export type UserPermissions = Record<UserPermission, boolean>;

export const USER_PERMISSION_SELECT = {
  canUseWorkspace: true,
  canUseProductTools: true,
  canUseProductSuite: true,
  canUseGallery: true,
  canUseSharedPresets: true,
} as const;

export function userPermissionsFromRecord(record: Partial<UserPermissions>): UserPermissions {
  return {
    canUseWorkspace: record.canUseWorkspace !== false,
    canUseProductTools: record.canUseProductTools !== false,
    canUseProductSuite: record.canUseProductSuite !== false,
    canUseGallery: record.canUseGallery !== false,
    canUseSharedPresets: record.canUseSharedPresets !== false,
  };
}

const PERMISSION_LABELS: Record<UserPermission, string> = {
  canUseWorkspace: 'AI 工作台',
  canUseProductTools: '产品工具',
  canUseProductSuite: '主图＋子图',
  canUseGallery: '画廊',
  canUseSharedPresets: '管理员预设',
};


export function identityActor(req: UserAuthRequest): IdentityActor {
  if (!req.userId || !Number.isInteger(req.sessionTokenVersion)) throw new HttpError(401,'Please sign in again');
  return {userId:req.userId,tokenVersion:req.sessionTokenVersion!};
}
export function authMiddleware(req: AuthRequest,res:Response,next:NextFunction):Promise<void> {
  return trackMaintenanceHandler(res,()=>authenticate(req,res,next,true),false);
}
export function userAuthMiddleware(req:UserAuthRequest,res:Response,next:NextFunction):Promise<void> {
  return trackMaintenanceHandler(res,()=>authenticate(req,res,next,false),false);
}
async function authenticate(req:UserAuthRequest,res:Response,next:NextFunction,adminOnly:boolean) {
  if(req.userId && req.userPermissions && req.userRoles && Number.isInteger(req.sessionTokenVersion)) {
    if(adminOnly && !req.userRoles.includes('admin')) {res.status(403).json({error:'Administrator role required'});return;}
    next();return;
  }
  const header=req.headers.authorization;
  if(!header?.startsWith('Bearer ')){res.status(401).json({error:'Please sign in to continue'});return;}
  let payload:jwt.JwtPayload;
  try {
    const verified=jwt.verify(header.slice(7),getJwtSecret(),{algorithms:['HS256']});
    if(typeof verified==='string') throw new Error('Invalid payload');
    payload=verified;
  } catch {res.status(401).json({error:'Invalid or expired token'});return;}
  // Legacy administrator-only JWTs are intentionally invalid after migration.
  if(typeof payload.userId!=='string' || !Number.isInteger(payload.tokenVersion) || payload.tokenType!=='user') {res.status(401).json({error:'Your session is invalid. Please sign in again'});return;}
  try {
    const user=await prisma.user.findUnique({where:{id:payload.userId},select:{id:true,tokenVersion:true,isActive:true,roles:true,...USER_PERMISSION_SELECT}});
    if(!user || !user.isActive || user.tokenVersion!==payload.tokenVersion){res.status(401).json({error:'Your session is no longer active. Please sign in again'});return;}
    const roles=rolesFromRows(user.roles);
    if(adminOnly && !roles.includes('admin')){res.status(403).json({error:'Administrator role required'});return;}
    req.userId=user.id;req.userRoles=roles;req.sessionTokenVersion=user.tokenVersion;
    req.adminId=roles.includes('admin') ? user.id : undefined;
    req.userPermissions=roles.includes('admin') ? userPermissionsFromRecord({}) : userPermissionsFromRecord(user);
    next();
  } catch(error){next(error);}
}
export function requireUserPermission(permission: UserPermission) {
  return (req: UserAuthRequest, res: Response, next: NextFunction) => {
    if (!req.userPermissions?.[permission]) {
      res.status(403).json({ error: `当前账户没有${PERMISSION_LABELS[permission]}使用权限` });
      return;
    }
    next();
  };
}

export function requireAnyUserPermission(...permissions: UserPermission[]) {
  return (req: UserAuthRequest, res: Response, next: NextFunction) => {
    if (!permissions.some(permission => req.userPermissions?.[permission])) {
      res.status(403).json({ error: '当前账户没有图像生成模块使用权限' });
      return;
    }
    next();
  };
}
