import { Router, Response, NextFunction, Request } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { body } from 'express-validator';
import { prisma } from '../utils/prisma';
import { getJwtSecret, isDefaultAdminPasswordConfigured } from '../config/environment';
import * as rateLimits from '../middleware/rateLimits';
import { handleValidationErrors } from '../middleware/validation';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { isLoopbackAddress } from '../utils/ipAddress';
import { editionAllowsUsername } from '../config/applicationEdition';

export const authRouter = Router();

// Precomputed valid bcrypt hash (cost 12) used when an account does not exist so response timing stays uniform.
const DUMMY_PASSWORD_HASH = '$2a$12$C6UzMDM.H6dfI/f/IKxGhu6S3sW8p9cK9v1c0B7o2gV9Q1X0h0d5e';
const loginRateLimit = rateLimits.loginRateLimit;
const loginAccountRateLimit = 'loginAccountRateLimit' in rateLimits
  ? rateLimits.loginAccountRateLimit
  : (_req: Request, _res: Response, next: NextFunction) => next();

authRouter.post(
  '/login',
  loginRateLimit,
  loginAccountRateLimit,
  body('username')
    .isString().withMessage('username must be a string')
    .trim()
    .isLength({ min: 1, max: 64 }).withMessage('username must contain 1 to 64 characters'),
  body('password')
    .isString().withMessage('password must be a string')
    .isLength({ min: 1 }).withMessage('password must not be empty')
    .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
    .withMessage('password must contain at most 72 UTF-8 bytes'),
  handleValidationErrors,
  asyncHandler(async (req, res: Response) => {
    const { username, password } = req.body as { username: string; password: string };
    if (!editionAllowsUsername(username)) {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }
    const admin = await prisma.admin.findUnique({ where: { username } });

    const passwordMatches = await bcrypt.compare(password, admin?.password || DUMMY_PASSWORD_HASH);
    if (!admin || !passwordMatches) {
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }

    const linkedUser = await prisma.user.findUnique({
      where: { username: admin.username },
      select: { isActive: true },
    });
    if (linkedUser && !linkedUser.isActive) {
      res.status(403).json({ error: 'This user account is disabled' });
      return;
    }

    if (admin.isBootstrap && isDefaultAdminPasswordConfigured() && !isLoopbackAddress(req.ip)) {
      res.status(403).json({
        error: 'Default administrator credentials can only be used locally. Change the password locally before remote administration.',
      });
      return;
    }

    const token = jwt.sign(
      { adminId: admin.id, tokenVersion: admin.tokenVersion, tokenType: 'admin' },
      getJwtSecret(),
      { algorithm: 'HS256', expiresIn: (process.env.JWT_EXPIRES_IN || '7d') as jwt.SignOptions['expiresIn'] },
    );
    res.json({ token, username: admin.username });
  }),
);

authRouter.post(
  '/change-password',
  authMiddleware,
  body('oldPassword')
    .isString().withMessage('oldPassword must be a string')
    .isLength({ min: 1 }).withMessage('oldPassword is invalid')
    .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
    .withMessage('oldPassword must contain at most 72 UTF-8 bytes'),
  body('newPassword')
    .isString().withMessage('newPassword must be a string')
    .isLength({ min: 12 }).withMessage('newPassword must contain at least 12 characters')
    .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
    .withMessage('newPassword must contain at most 72 UTF-8 bytes')
    .not().equals('admin123456').withMessage('newPassword must not use the default password')
    .custom((value, { req }) => value !== req.body.oldPassword)
    .withMessage('newPassword must differ from oldPassword'),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const { oldPassword, newPassword } = req.body as { oldPassword: string; newPassword: string };
    const admin = await prisma.admin.findUnique({ where: { id: req.adminId! } });

    if (!admin || !(await bcrypt.compare(oldPassword, admin.password))) {
      res.status(400).json({ error: 'Current password is incorrect' });
      return;
    }

    const hash = await bcrypt.hash(newPassword, 12);
    await prisma.$transaction([
      prisma.admin.update({
        where: { id: admin.id, tokenVersion: admin.tokenVersion },
        data: {
          password: hash,
          tokenVersion: { increment: 1 },
          isBootstrap: false,
        },
      }),
      prisma.user.updateMany({
        where: { username: admin.username },
        data: {
          password: hash,
          tokenVersion: { increment: 1 },
        },
      }),
    ]);
    res.json({ success: true });
  }),
);
