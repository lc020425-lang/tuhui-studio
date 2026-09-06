import { Router, Response } from 'express';
import { loginAccount, changeAccountPassword } from '../identity/session';
import { body } from 'express-validator';
import { prisma } from '../utils/prisma';
import { loginRateLimit } from '../middleware/rateLimits';
import { handleValidationErrors } from '../middleware/validation';
import { authMiddleware, AuthRequest, identityActor } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';

export const authRouter = Router();

authRouter.post(
  '/login',
  loginRateLimit,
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
    res.set('Cache-Control','no-store');
    res.json(await loginAccount(prisma,username,password,req.ip,true));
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
    await changeAccountPassword(prisma,identityActor(req),oldPassword,newPassword);
    res.json({ success: true });
  }),
);
