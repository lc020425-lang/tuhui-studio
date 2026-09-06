import { Router, Response } from 'express';
import { loginAccount, changeAccountPassword } from '../identity/session';
import { rolesFromRows } from '../identity/types';
import { body } from 'express-validator';
import { prisma } from '../utils/prisma';
import { userLoginRateLimit } from '../middleware/rateLimits';
import { handleValidationErrors } from '../middleware/validation';
import {
  userAuthMiddleware,
  identityActor,
  UserAuthRequest,
  USER_PERMISSION_SELECT,
  userPermissionsFromRecord,
} from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../utils/httpError';

export const userAuthRouter = Router();

const usernameValidation = body('username')
  .isString().withMessage('username must be a string')
  .trim()
  .isLength({ min: 3, max: 32 }).withMessage('username must contain 3 to 32 characters')
  .matches(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)
  .withMessage('username may contain letters, numbers, dot, underscore, and hyphen');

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
    res.set('Cache-Control','no-store');
    res.json(await loginAccount(prisma,username,password,req.ip));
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
        roles: true,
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
      roles: rolesFromRows(user.roles),
      isAdmin: user.roles.some(role => role.role === 'admin'),
      permissions: user.roles.some(role => role.role === 'admin') ? userPermissionsFromRecord({}) : userPermissionsFromRecord(user),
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
    await changeAccountPassword(prisma,identityActor(req),currentPassword,newPassword);
    res.json({ success: true });
  }),
);
