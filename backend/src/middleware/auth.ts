import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../config/environment';
import { prisma } from '../utils/prisma';
import { editionAllowsUsername, isPersonalEdition } from '../config/applicationEdition';

export interface AuthRequest extends Request {
  adminId?: string;
}

export interface UserAuthRequest extends Request {
  userId?: string;
  userPermissions?: UserPermissions;
}

export const USER_PERMISSION_KEYS = [
  'canUseWorkspace',
  'canUseProductTools',
  'canUseProductSuite',
  'canUseGallery',
  'canUseSharedPresets',
] as const;

export type UserPermission = typeof USER_PERMISSION_KEYS[number];
export type UserPermissions = Record<UserPermission, boolean>;

/**
 * Keep the browser session short even when an old deployment leaves a longer
 * JWT_EXPIRES_IN value in its environment. The client still redirects on the
 * first 401, while the server remains the authority for session lifetime.
 */
export const AUTH_SESSION_MAX_AGE_SECONDS = 3 * 24 * 60 * 60;

export function isAuthTokenFresh(iat: unknown, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  return Number.isInteger(iat)
    && Number(iat) > 0
    && nowSeconds - Number(iat) <= AUTH_SESSION_MAX_AGE_SECONDS;
}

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

export async function authMiddleware(req: AuthRequest, res: Response, next: NextFunction) {
  if (req.adminId && !isPersonalEdition()) {
    next();
    return;
  }
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid authorization header' });
    return;
  }
  const token = authHeader.slice(7);
  let payload: { adminId?: unknown; tokenVersion?: unknown; iat?: unknown };
  try {
    payload = jwt.verify(token, getJwtSecret()) as { adminId?: unknown; tokenVersion?: unknown; iat?: unknown };
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  if (
    typeof payload.adminId !== 'string'
    || !Number.isInteger(payload.tokenVersion)
    || !isAuthTokenFresh(payload.iat)
  ) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  try {
    const admin = await prisma.admin.findUnique({
      where: { id: payload.adminId },
      select: { id: true, username: true, tokenVersion: true },
    });
    if (!admin || admin.tokenVersion !== payload.tokenVersion || !editionAllowsUsername(admin.username)) {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }
    req.adminId = admin.id;
    next();
  } catch (error) {
    next(error);
  }
}

export async function userAuthMiddleware(req: UserAuthRequest, res: Response, next: NextFunction) {
  if (req.userId && req.userPermissions && !isPersonalEdition()) {
    next();
    return;
  }
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Please sign in to continue' });
    return;
  }

  const token = authHeader.slice(7);
  let payload: { userId?: unknown; tokenVersion?: unknown; tokenType?: unknown; iat?: unknown };
  try {
    payload = jwt.verify(token, getJwtSecret()) as {
      userId?: unknown;
      tokenVersion?: unknown;
      tokenType?: unknown;
      iat?: unknown;
    };
  } catch {
    res.status(401).json({ error: 'Your session has expired. Please sign in again' });
    return;
  }

  if (
    typeof payload.userId !== 'string'
    || !Number.isInteger(payload.tokenVersion)
    || payload.tokenType !== 'user'
    || !isAuthTokenFresh(payload.iat)
  ) {
    res.status(401).json({ error: 'Your session is invalid. Please sign in again' });
    return;
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { id: true, username: true, tokenVersion: true, isActive: true, ...USER_PERMISSION_SELECT, ...(isPersonalEdition() ? { password: true } : {}) },
    });
    if (!user || !user.isActive || user.tokenVersion !== payload.tokenVersion || !await userAllowedByEdition(user)) {
      res.status(401).json({ error: 'Your session is no longer active. Please sign in again' });
      return;
    }
    req.userId = user.id;
    req.userPermissions = userPermissionsFromRecord(user);
    next();
  } catch (error) {
    next(error);
  }
}

/** A same-name User alone is not the personal owner: a real Admin must also exist. */
async function userAllowedByEdition(user: { username?: string; password?: string }): Promise<boolean> {
  if (!isPersonalEdition()) return true;
  if (!editionAllowsUsername(user.username) || typeof user.password !== 'string') return false;
  const admin = await prisma.admin.findUnique({ where: { username: user.username }, select: { id: true, password: true } });
  // A legacy same-name User is linked only after verified Admin login synchronizes
  // its credential. Do not grant ownership to an unrelated old User session.
  return Boolean(admin && admin.password === user.password);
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

function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/** Public status stays hidden. Container healthchecks hit loopback and keep working. */
export async function requireSessionUnlessLoopback(req: Request, res: Response, next: NextFunction) {
  if (isLoopbackAddress(req.socket.remoteAddress)
    && req.headers['x-forwarded-for'] === undefined && req.headers.forwarded === undefined) {
    next();
    return;
  }
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Please sign in to continue' });
    return;
  }
  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, getJwtSecret()) as {
      userId?: unknown; adminId?: unknown; tokenVersion?: unknown; tokenType?: unknown; iat?: unknown;
    };
    if (!isAuthTokenFresh(payload.iat)) {
      res.status(401).json({ error: 'Your session has expired. Please sign in again' });
      return;
    }
    if (payload.tokenType === 'user' && typeof payload.userId === 'string' && Number.isInteger(payload.tokenVersion)) {
      const user = await prisma.user.findUnique({
        where: { id: payload.userId },
        select: { id: true, username: true, tokenVersion: true, isActive: true, ...(isPersonalEdition() ? { password: true } : {}) },
      });
      if (user?.isActive && user.tokenVersion === payload.tokenVersion && await userAllowedByEdition(user)) {
        next();
        return;
      }
    }
    if (typeof payload.adminId === 'string' && Number.isInteger(payload.tokenVersion)) {
      const admin = await prisma.admin.findUnique({
        where: { id: payload.adminId },
        select: { id: true, username: true, tokenVersion: true },
      });
      if (admin && admin.tokenVersion === payload.tokenVersion && editionAllowsUsername(admin.username)) {
        next();
        return;
      }
    }
  } catch {
    // Invalid tokens fall through to the same sign-in response.
  }
  res.status(401).json({ error: 'Please sign in to continue' });
}

