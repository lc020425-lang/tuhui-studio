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
import { synchronizeAdminUser } from '../services/accountCredentials';
import { editionAllowsUsername, isPersonalEdition } from '../config/applicationEdition';

export const userAuthRouter = Router();

const usernameValidation = body('username')
  .isString().withMessage('username must be a string')
  .bail()
  .custom(value => !/[\u0000-\u001f\u007f]/u.test(value)).withMessage('username must not contain control characters')
  .trim()
  .isLength({ min: 1, max: 64 }).withMessage('username must contain 1 to 64 characters');

const ordinaryUsernamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/;

const tokenExpiry = () => (process.env.JWT_EXPIRES_IN || '3d') as jwt.SignOptions['expiresIn'];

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
    if (!editionAllowsUsername(username)) {
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }
    const [admin, existingUser] = await Promise.all([
      prisma.admin.findUnique({ where: { username } }),
      prisma.user.findUnique({ where: { username } }),
    ]);

    if (admin) {
      const adminPasswordMatches = await bcrypt.compare(password, admin.password);
      if (!adminPasswordMatches) {
        res.status(401).json({ error: 'Invalid username or password' });
        return;
      }
      if (
        admin.isBootstrap
        && isDefaultAdminPasswordConfigured()
        && !isLoopbackAddress(req.ip)
      ) {
        res.status(403).json({
          error: 'Default administrator credentials can only be used locally. Change the password locally before remote administration.',
        });
        return;
      }

      const user = await prisma.$transaction(async tx => {
        const currentAdmin = await tx.admin.findUnique({ where: { id: admin.id } });
        if (!currentAdmin || currentAdmin.tokenVersion !== admin.tokenVersion || currentAdmin.password !== admin.password) {
          throw new HttpError(401, 'Credentials changed. Please sign in again');
        }
        const linked = await tx.user.findUnique({ where: { username: currentAdmin.username } });
        if (linked && !linked.isActive) throw new HttpError(403, 'This user account is disabled');
        // Legacy same-name accounts are repaired only after the Admin credential was verified.
        return synchronizeAdminUser(tx, currentAdmin);
      }, { isolationLevel: 'Serializable' });
      res.json({
        token: createUserToken(user),
        adminToken: createAdminToken(admin),
        username: admin.username,
        isAdmin: true,
      });
      return;
    }

    // Personal deployments require the verified Admin branch above. A leftover
    // same-name ordinary account must never acquire the owner's access.
    if (isPersonalEdition()) {
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }

    // Administrator names predate the ordinary-user policy and may be set via
    // ADMIN_USERNAME (including short or Chinese names). Only a matching Admin
    // credential may use that compatibility path; ordinary accounts stay strict.
    if (!ordinaryUsernamePattern.test(username)) {
      throw new HttpError(400, 'username must contain 3 to 32 letters, numbers, dot, underscore, or hyphen, starting with a letter or number');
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
        displayName: true,
        email: true,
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
    const [siteQuota, siteLimitConfig] = await Promise.all([
      prisma.dailyGenerationQuota.findUnique({ where: { date: day.date }, select: { count: true } }),
      prisma.siteConfig.findUnique({ where: { key: 'max_daily_gen' }, select: { value: true } }),
    ]);
    const configuredSiteLimit = Number(siteLimitConfig?.value);
    const siteLimit = Number.isInteger(configuredSiteLimit) && configuredSiteLimit > 0 ? configuredSiteLimit : 50;
    const siteUsed = siteQuota?.count ?? 0;
    res.json({
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      email: user.email,
      dailyGenerationQuota: user.dailyGenerationQuota,
      createdAt: user.createdAt,
      permissions: userPermissionsFromRecord(user),
      quota: {
        used,
        limit: user.dailyGenerationQuota,
        remaining: Math.max(0, user.dailyGenerationQuota - used),
        site: { used: siteUsed, limit: siteLimit, remaining: Math.max(0, siteLimit - siteUsed) },
      },
    });
  }),
);

userAuthRouter.patch(
  '/profile',
  userAuthMiddleware,
  body('displayName')
    .optional({ nullable: true })
    .isString().withMessage('displayName must be a string')
    .trim()
    .isLength({ max: 40 }).withMessage('displayName must contain at most 40 characters'),
  body('email')
    .optional({ nullable: true })
    .isString().withMessage('email must be a string')
    .trim()
    .isLength({ max: 120 }).withMessage('email must contain at most 120 characters')
    .custom(value => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
    .withMessage('email must be a valid address'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const { displayName, email } = req.body as { displayName?: string | null; email?: string | null };
    const data: { displayName?: string | null; email?: string | null } = {};
    if (Object.prototype.hasOwnProperty.call(req.body, 'displayName')) data.displayName = displayName?.trim() || null;
    if (Object.prototype.hasOwnProperty.call(req.body, 'email')) data.email = email?.trim() || null;
    if (Object.keys(data).length === 0) throw new HttpError(400, 'Provide displayName and/or email');
    const updated = await prisma.user.update({
      where: { id: req.userId! },
      data,
      select: { id: true, username: true, displayName: true, email: true },
    });
    res.json(updated);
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
    if (linkedAdmin && !(await bcrypt.compare(currentPassword, linkedAdmin.password))) {
      throw new HttpError(400, 'Current administrator password is required');
    }
    if (linkedAdmin && newPassword.length < 12) {
      throw new HttpError(400, 'Administrator password must contain at least 12 characters');
    }

    const hash = await bcrypt.hash(newPassword, 12);
    if (linkedAdmin) {
      await prisma.$transaction([
        prisma.user.update({
          where: { id: user.id, tokenVersion: user.tokenVersion },
          data: {
            password: hash,
            tokenVersion: { increment: 1 },
          },
        }),
        prisma.admin.update({
          where: { id: linkedAdmin.id, tokenVersion: linkedAdmin.tokenVersion },
          data: {
            password: hash,
            tokenVersion: { increment: 1 },
            isBootstrap: false,
          },
        }),
      ]);
    } else {
      await prisma.user.update({
        where: { id: user.id, tokenVersion: user.tokenVersion },
        data: {
          password: hash,
          tokenVersion: { increment: 1 },
        },
      });
    }
    res.json({ success: true });
  }),
);
