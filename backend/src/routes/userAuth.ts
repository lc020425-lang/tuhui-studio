import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { body } from 'express-validator';
import { prisma } from '../utils/prisma';
import { getJwtSecret, isDefaultAdminPasswordConfigured } from '../config/environment';
import { userLoginRateLimit } from '../middleware/rateLimits';
import { handleValidationErrors } from '../middleware/validation';
import {
  userAuthMiddleware,
  UserAuthRequest,
  USER_PERMISSION_SELECT,
  userPermissionsFromRecord,
} from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../utils/httpError';
import { isLoopbackAddress } from '../utils/ipAddress';

export const userAuthRouter = Router();

const usernameValidation = body('username')
  .isString().withMessage('username must be a string')
  .trim()
  .isLength({ min: 3, max: 32 }).withMessage('username must contain 3 to 32 characters')
  .matches(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)
  .withMessage('username may contain letters, numbers, dot, underscore, and hyphen');

const ADMIN_USER_PERMISSIONS = {
  canUseWorkspace: true,
  canUseProductTools: true,
  canUseProductSuite: true,
  canUseGallery: true,
  canUseSharedPresets: true,
} as const;

const tokenExpiry = () => (process.env.JWT_EXPIRES_IN || '7d') as jwt.SignOptions['expiresIn'];

function createUserToken(user: { id: string; tokenVersion: number }): string {
  return jwt.sign(
    { userId: user.id, tokenVersion: user.tokenVersion, tokenType: 'user' },
    getJwtSecret(),
    { expiresIn: tokenExpiry() },
  );
}

function createAdminToken(admin: { id: string; tokenVersion: number }): string {
  return jwt.sign(
    { adminId: admin.id, tokenVersion: admin.tokenVersion },
    getJwtSecret(),
    { expiresIn: tokenExpiry() },
  );
}

async function ensureLinkedAdminUser(admin: { username: string; password: string }) {
  return prisma.user.upsert({
    where: { username: admin.username },
    update: {
      password: admin.password,
      isActive: true,
      ...ADMIN_USER_PERMISSIONS,
    },
    create: {
      username: admin.username,
      password: admin.password,
      isActive: true,
      ...ADMIN_USER_PERMISSIONS,
    },
  });
}

function currentLocalDay(): { date: string; start: Date; end: Date } {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const date = [
    start.getFullYear(),
    String(start.getMonth() + 1).padStart(2, '0'),
    String(start.getDate()).padStart(2, '0'),
  ].join('-');
  return { date, start, end };
}

userAuthRouter.post(
  '/login',
  userLoginRateLimit,
  usernameValidation,
  body('password')
    .isString().withMessage('password must be a string')
    .isLength({ min: 1 }).withMessage('password must not be empty')
    .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
    .withMessage('password must contain at most 72 UTF-8 bytes'),
  handleValidationErrors,
  asyncHandler(async (req, res: Response) => {
    const { username, password } = req.body as { username: string; password: string };
    const [admin, existingUser] = await Promise.all([
      prisma.admin.findUnique({ where: { username } }),
      prisma.user.findUnique({ where: { username } }),
    ]);

    if (admin) {
      const adminPasswordMatches = await bcrypt.compare(password, admin.password);
      const userPasswordMatches = existingUser
        ? await bcrypt.compare(password, existingUser.password)
        : false;
      if (!adminPasswordMatches && !userPasswordMatches) {
        res.status(401).json({ error: 'Invalid username or password' });
        return;
      }
      if (
        adminPasswordMatches
        && admin.isBootstrap
        && isDefaultAdminPasswordConfigured()
        && !isLoopbackAddress(req.ip)
      ) {
        res.status(403).json({
          error: 'Default administrator credentials can only be used locally. Change the password locally before remote administration.',
        });
        return;
      }

      const currentAdmin = userPasswordMatches && !adminPasswordMatches
        ? await prisma.admin.update({
          where: { id: admin.id },
          data: {
            password: existingUser!.password,
            tokenVersion: { increment: 1 },
            isBootstrap: false,
          },
        })
        : admin;
      const user = await ensureLinkedAdminUser(currentAdmin);
      res.json({
        token: createUserToken(user),
        adminToken: createAdminToken(currentAdmin),
        username: currentAdmin.username,
        isAdmin: true,
      });
      return;
    }

    const user = existingUser;
    if (!user || !user.isActive || !(await bcrypt.compare(password, user.password))) {
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }
    res.json({ token: createUserToken(user), username: user.username, isAdmin: false });
  }),
);

userAuthRouter.get(
  '/me',
  userAuthMiddleware,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const user = await prisma.user.findUnique({
      where: { id: req.userId! },
      select: {
        id: true,
        username: true,
        dailyGenerationQuota: true,
        createdAt: true,
        ...USER_PERMISSION_SELECT,
      },
    });
    if (!user) throw new HttpError(401, 'Your session is no longer active. Please sign in again');
    const day = currentLocalDay();
    const reserved = await prisma.userDailyGenerationQuota.findUnique({
      where: { userId_date: { userId: user.id, date: day.date } },
      select: { count: true },
    });
    let used: number;
    if (reserved) {
      used = reserved.count;
    } else {
      const [imageCount, videoCount] = await Promise.all([
        prisma.generatedImage.count({
          where: { userId: user.id, createdAt: { gte: day.start, lt: day.end } },
        }),
        prisma.generatedVideo.count({
          where: { userId: user.id, createdAt: { gte: day.start, lt: day.end } },
        }),
      ]);
      used = imageCount + videoCount;
    }
    res.json({
      id: user.id,
      username: user.username,
      dailyGenerationQuota: user.dailyGenerationQuota,
      createdAt: user.createdAt,
      permissions: userPermissionsFromRecord(user),
      quota: {
        used,
        limit: user.dailyGenerationQuota,
        remaining: Math.max(0, user.dailyGenerationQuota - used),
      },
    });
  }),
);

userAuthRouter.post(
  '/change-password',
  userAuthMiddleware,
  body('currentPassword')
    .isString().withMessage('currentPassword must be a string')
    .isLength({ min: 1 }).withMessage('currentPassword must not be empty')
    .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
    .withMessage('currentPassword must contain at most 72 UTF-8 bytes'),
  body('newPassword')
    .isString().withMessage('newPassword must be a string')
    .isLength({ min: 8 }).withMessage('newPassword must contain at least 8 characters')
    .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
    .withMessage('newPassword must contain at most 72 UTF-8 bytes')
    .custom((value, { req }) => value !== req.body.currentPassword)
    .withMessage('newPassword must differ from currentPassword'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const { currentPassword, newPassword } = req.body as {
      currentPassword: string;
      newPassword: string;
    };
    const user = await prisma.user.findUnique({ where: { id: req.userId! } });
    if (!user || !(await bcrypt.compare(currentPassword, user.password))) {
      throw new HttpError(400, 'Current password is incorrect');
    }

    const linkedAdmin = await prisma.admin.findUnique({ where: { username: user.username } });
    if (linkedAdmin && newPassword.length < 12) {
      throw new HttpError(400, 'Administrator password must contain at least 12 characters');
    }

    const hash = await bcrypt.hash(newPassword, 12);
    if (linkedAdmin) {
      await prisma.$transaction([
        prisma.user.update({
          where: { id: user.id },
          data: {
            password: hash,
            tokenVersion: { increment: 1 },
            isActive: true,
            ...ADMIN_USER_PERMISSIONS,
          },
        }),
        prisma.admin.update({
          where: { id: linkedAdmin.id },
          data: {
            password: hash,
            tokenVersion: { increment: 1 },
            isBootstrap: false,
          },
        }),
      ]);
    } else {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          password: hash,
          tokenVersion: { increment: 1 },
        },
      });
    }
    res.json({ success: true });
  }),
);
