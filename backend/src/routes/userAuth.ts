import { Router, Response, NextFunction, Request } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { body } from 'express-validator';
import { prisma } from '../utils/prisma';
import { getJwtSecret, isDefaultAdminPasswordConfigured } from '../config/environment';
import * as rateLimits from '../middleware/rateLimits';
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
import {
  configuredRegisterEmailDomain,
  isValidEmailUsername,
  normalizeEmailUsername,
  resolveRegistrationEmail,
} from '../utils/corporateEmail';

export { configuredRegisterEmailDomain };
export const AUTO_APPROVE_DEFAULT_QUOTA = 50;
export const userAuthRouter = Router();

const usernameValidation = body('username')
  .isString().withMessage('username must be a string')
  .bail()
  .custom(value => !/[\u0000-\u001f\u007f]/u.test(value)).withMessage('username must not contain control characters')
  .trim()
  .isLength({ min: 1, max: 64 }).withMessage('username must contain 1 to 64 characters');

const DUMMY_PASSWORD_HASH = '$2a$12$C6UzMDM.H6dfI/f/IKxGhu6S3sW8p9cK9v1c0B7o2gV9Q1X0h0d5e';
const ordinaryUsernamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/;
const userLoginRateLimit = rateLimits.userLoginRateLimit;
const loginAccountRateLimit = 'loginAccountRateLimit' in rateLimits
  ? rateLimits.loginAccountRateLimit
  : (_req: Request, _res: Response, next: NextFunction) => next();
const registerRateLimit = 'userRegisterRateLimit' in rateLimits
  ? rateLimits.userRegisterRateLimit
  : userLoginRateLimit;

const tokenExpiry = () => (process.env.JWT_EXPIRES_IN || '7d') as jwt.SignOptions['expiresIn'];

function createUserToken(user: { id: string; tokenVersion: number }): string {
  return jwt.sign(
    { userId: user.id, tokenVersion: user.tokenVersion, tokenType: 'user' },
    getJwtSecret(),
    { algorithm: 'HS256', expiresIn: tokenExpiry() },
  );
}

function createAdminToken(admin: { id: string; tokenVersion: number }): string {
  return jwt.sign(
    { adminId: admin.id, tokenVersion: admin.tokenVersion, tokenType: 'admin' },
    getJwtSecret(),
    { algorithm: 'HS256', expiresIn: tokenExpiry() },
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
  loginAccountRateLimit,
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
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }
    const lookupUsername = normalizeEmailUsername(username);
    const [admin, existingUser] = await Promise.all([
      prisma.admin.findUnique({ where: { username } }),
      prisma.user.findUnique({ where: { username: lookupUsername } }),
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
    if (!ordinaryUsernamePattern.test(lookupUsername) && !isValidEmailUsername(lookupUsername)) {
      throw new HttpError(400, '用户名格式不正确（支持 3-32 位普通用户名或标准邮箱账号）');
    }
    const user = existingUser;
    const userPasswordMatches = await bcrypt.compare(password, user?.password || DUMMY_PASSWORD_HASH);
    if (!user || !userPasswordMatches) {
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }
    if (user.approvalStatus === 'pending') {
      res.status(403).json({ error: '账号注册申请正在等待管理员审核同意，分配额度后即可登录使用' });
      return;
    }
    if (user.approvalStatus === 'rejected') {
      res.status(403).json({ error: '该账号的注册申请未通过管理员审核，如有疑问请联系管理员' });
      return;
    }
    if (!user.isActive) {
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }
    if (typeof user.dailyGenerationQuota === 'number' && user.dailyGenerationQuota <= 0) {
      res.status(403).json({ error: '该账号尚未分配可用额度，请联系管理员分配额度后再使用' });
      return;
    }
    res.json({ token: createUserToken(user), username: user.username, isAdmin: false });
  }),
);

userAuthRouter.post(
  '/register',
  registerRateLimit,
  body('email')
    .optional()
    .isString().withMessage('请输入邮箱账号')
    .bail()
    .custom(value => !/[\u0000-\u001f\u007f]/u.test(value)).withMessage('邮箱账号不能包含控制字符')
    .trim()
    .isLength({ min: 1, max: 64 }).withMessage('请输入有效的邮箱账号（最长 64 位）'),
  body('emailPrefix')
    .optional()
    .isString().withMessage('请输入邮箱前缀')
    .bail()
    .custom(value => !/[\u0000-\u001f\u007f]/u.test(value)).withMessage('邮箱前缀不能包含控制字符')
    .trim()
    .isLength({ min: 1, max: 64 }).withMessage('请输入 1 到 64 位的邮箱账号或前缀'),
  body('password')
    .isString().withMessage('请输入登录密码')
    .bail()
    .isLength({ min: 6 }).withMessage('密码长度至少为 6 位')
    .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
    .withMessage('密码长度不能超过 72 字节'),
  body('confirmPassword')
    .isString().withMessage('请再次输入登录密码')
    .bail()
    .isLength({ min: 1 }).withMessage('请再次输入登录密码'),
  handleValidationErrors,
  asyncHandler(async (req, res: Response) => {
    if (isPersonalEdition()) {
      throw new HttpError(403, '个人版不开放账号注册，请在部署配置中切换为团队版后使用');
    }
    const { email, emailPrefix, password, confirmPassword } = req.body as {
      email?: string;
      emailPrefix?: string;
      password: string;
      confirmPassword: string;
    };
    const rawEmailInput = (email ?? emailPrefix ?? '').trim();
    if (!rawEmailInput) {
      throw new HttpError(400, configuredRegisterEmailDomain() ? '请输入邮箱前缀' : '请输入邮箱地址');
    }
    if (password !== confirmPassword) {
      throw new HttpError(400, '两次输入的密码不一致');
    }
    const resolved = resolveRegistrationEmail(rawEmailInput);
    if ('error' in resolved) {
      throw new HttpError(400, resolved.error);
    }
    const { username, displayName } = resolved;
    const [existingUser, reservedAdmins, autoApproveConfig] = await Promise.all([
      prisma.user.findUnique({ where: { username }, select: { id: true, approvalStatus: true, isActive: true, dailyGenerationQuota: true, tokenVersion: true } }),
      // Registration lowercases email addresses. Reserve legacy mixed-case administrator names as well.
      prisma.$queryRaw<{ id: string }[]>`SELECT id FROM "Admin" WHERE lower(username) = ${username} LIMIT 1`,
      prisma.siteConfig.findUnique({ where: { key: 'register_auto_approve' }, select: { value: true } }),
    ]);
    const autoApprove = autoApproveConfig?.value === 'true';
    if (reservedAdmins.length) {
      throw new HttpError(409, '该邮箱账号已被注册，请更换邮箱或直接登录');
    }
    if (existingUser) {
      if (existingUser.approvalStatus === 'pending') {
        throw new HttpError(409, '该邮箱账号已提交过注册申请，请等待管理员审核同意');
      }
      if (existingUser.approvalStatus !== 'rejected' || existingUser.isActive || existingUser.dailyGenerationQuota > 0) {
        throw new HttpError(409, '该邮箱账号已被注册，请更换邮箱或直接登录');
      }
      const passwordHash = await bcrypt.hash(password, 12);
      const resubmitted = await prisma.user.updateMany({
        where: { id: existingUser.id, approvalStatus: 'rejected', isActive: false },
        data: {
          displayName,
          email: username,
          password: passwordHash,
          approvalStatus: autoApprove ? 'approved' : 'pending',
          isActive: autoApprove,
          dailyGenerationQuota: autoApprove ? AUTO_APPROVE_DEFAULT_QUOTA : 0,
          imageExecution: 'server',
          tokenVersion: { increment: 1 },
        },
      });
      if (resubmitted.count !== 1) {
        throw new HttpError(409, '该邮箱账号状态已变化，请刷新后重试');
      }
      if (autoApprove) {
        res.status(201).json({
          pendingApproval: false,
          autoApproved: true,
          dailyGenerationQuota: AUTO_APPROVE_DEFAULT_QUOTA,
          token: createUserToken({ id: existingUser.id, tokenVersion: existingUser.tokenVersion + 1 }),
          username,
          isAdmin: false,
          message: `注册成功，已自动开通账号并分配每日 ${AUTO_APPROVE_DEFAULT_QUOTA} 次生成额度`,
        });
        return;
      }
      res.status(201).json({
        pendingApproval: true,
        username,
        message: '注册申请已重新提交，请等待管理员审核同意并分配额度后使用',
      });
      return;
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const created = await prisma.user.create({
      data: {
        username,
        email: username,
        displayName,
        password: passwordHash,
        imageExecution: 'server',
        approvalStatus: autoApprove ? 'approved' : 'pending',
        isActive: autoApprove,
        dailyGenerationQuota: autoApprove ? AUTO_APPROVE_DEFAULT_QUOTA : 0,
      },
      select: {
        id: true,
        username: true,
        tokenVersion: true,
      },
    }).catch(error => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
        throw new HttpError(409, '该邮箱账号已被注册，请更换前缀或直接登录');
      }
      throw error;
    });
    if (autoApprove) {
      res.status(201).json({
        pendingApproval: false,
        autoApproved: true,
        dailyGenerationQuota: AUTO_APPROVE_DEFAULT_QUOTA,
        token: createUserToken(created),
        username: created.username,
        isAdmin: false,
        message: `注册成功，已自动开通账号并分配每日 ${AUTO_APPROVE_DEFAULT_QUOTA} 次生成额度`,
      });
      return;
    }
    res.status(201).json({
      pendingApproval: true,
      username: created.username,
      message: '注册申请已提交，请等待管理员审核同意并分配额度后使用',
    });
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
