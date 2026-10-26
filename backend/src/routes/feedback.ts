import { Router } from 'express';
import { body } from 'express-validator';
import { userAuthMiddleware, UserAuthRequest } from '../middleware/auth';
import { feedbackRateLimit } from '../middleware/rateLimits';
import { handleValidationErrors } from '../middleware/validation';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../utils/httpError';
import { prisma } from '../utils/prisma';

export const feedbackRouter = Router();

feedbackRouter.post(
  '/',
  userAuthMiddleware,
  feedbackRateLimit,
  body('content').isString().trim().isLength({ min: 1, max: 1000 }).withMessage('反馈内容需要 1 到 1000 个字符'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res) => {
    const content = String(req.body.content).trim();
    const user = await prisma.user.findUnique({ where: { id: req.userId! }, select: { username: true } });
    if (!user) throw new HttpError(401, 'Please sign in to continue');
    const item = await prisma.feedback.create({
      data: { userId: req.userId!, username: user.username, content },
      select: { id: true, createdAt: true },
    });
    res.status(201).json(item);
  }),
);
