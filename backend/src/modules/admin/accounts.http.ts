import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import { body, param, query } from 'express-validator';
import { AuthRequest, USER_PERMISSION_KEYS, UserPermissions } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { prisma } from '../../utils/prisma';
import { asyncHandler } from '../../utils/asyncHandler';
import { HttpError } from '../../utils/httpError';
import { editionAllowsUsername, isPersonalEdition } from '../../config/applicationEdition';
import { AccountTransferRequiredError, deleteAccount, getAccountDeletionOptions } from '../../services/accountDeletion';
import { MANAGED_USER_SELECT, serializeManagedUser } from './account.view';
import { CORPORATE_EMAIL_DOMAIN, isValidCorporateEmailUsername } from '../../utils/corporateEmail';

const MAX_USER_DAILY_GENERATION_QUOTA = 100_000;
const ORDINARY_USERNAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/;

export function registerAccountRoutes(adminRouter: Router): void {
  adminRouter.post(
    '/users',
    body('username')
      .isString().withMessage('username must be a string')
      .trim()
      .isLength({ min: 3, max: 64 }).withMessage('username must contain 3 to 64 characters')
      .custom(value => {
        const lower = value.toLowerCase();
        return ORDINARY_USERNAME_PATTERN.test(value) || isValidCorporateEmailUsername(lower);
      })
      .withMessage('username must be 3 to 32 letters/numbers/._- or a valid @cqyxcy.com email'),
    body('password')
      .isString().withMessage('password must be a string')
      .isLength({ min: 8 }).withMessage('password must contain at least 8 characters')
      .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
      .withMessage('password must contain at most 72 UTF-8 bytes'),
    body('dailyGenerationQuota')
      .isInt({ min: 0, max: MAX_USER_DAILY_GENERATION_QUOTA })
      .withMessage(`dailyGenerationQuota must be an integer between 0 and ${MAX_USER_DAILY_GENERATION_QUOTA}`)
      .toInt(),
    body('isActive').optional().isBoolean().withMessage('isActive must be a boolean').toBoolean(),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const { username: rawUsername, password, dailyGenerationQuota, isActive = true } = req.body as {
        username: string;
        password: string;
        dailyGenerationQuota: number;
        isActive?: boolean;
      };
      const isCorporateEmail = rawUsername.toLowerCase().endsWith(CORPORATE_EMAIL_DOMAIN);
      const username = isCorporateEmail ? rawUsername.toLowerCase() : rawUsername;
      if (isPersonalEdition()) throw new HttpError(403, '个人版不开放新增成员，请在部署配置中切换为团队版后使用');
      const [existing, reservedAdmin] = await Promise.all([
        prisma.user.findUnique({ where: { username } }),
        prisma.admin.findUnique({ where: { username }, select: { id: true } }),
      ]);
      if (existing || reservedAdmin) throw new HttpError(409, 'This username is already in use');

      const user = await prisma.user.create({
        data: {
          username,
          ...(isCorporateEmail ? {
            email: username,
            displayName: username.slice(0, -CORPORATE_EMAIL_DOMAIN.length).slice(0, 40),
          } : {}),
          password: await bcrypt.hash(password, 12),
          imageExecution: 'server',
          approvalStatus: 'approved',
          dailyGenerationQuota,
          isActive,
        },
        select: MANAGED_USER_SELECT,
      });
      res.status(201).json(serializeManagedUser(user));
    }),
  );

  // Notes are private administrator metadata, never a user profile field.
  adminRouter.put(
    '/users/:id/note',
    param('id').isUUID().withMessage('id must be a UUID'),
    body().custom(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).length !== 1 || !Object.prototype.hasOwnProperty.call(value, 'note')) {
        throw new Error('provide the administrator note only');
      }
      return true;
    }),
    body('note').isString().withMessage('note must be a string').bail()
      .trim().isLength({ max: 500 }).withMessage('备注最多 500 字')
      .custom(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value))
      .withMessage('备注不能包含控制字符'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const note = req.body.note as string;
      const saved = await prisma.$transaction(async tx => {
        const user = await tx.user.findUnique({ where: { id: req.params.id }, select: { id: true } });
        if (!user) throw new HttpError(404, 'User not found');
        return tx.adminUserNote.upsert({
          where: { userId: user.id },
          create: { userId: user.id, note },
          update: { note },
          select: { userId: true, note: true, updatedAt: true },
        });
      }).catch(error => {
        if (error?.code === 'P2003' || error?.code === 'P2025') throw new HttpError(404, 'User not found');
        throw error;
      });
      res.set('Cache-Control', 'no-store').json({ userId: saved.userId, adminNote: saved.note, updatedAt: saved.updatedAt });
    }),
  );

  adminRouter.get('/user-groups', asyncHandler<AuthRequest>(async (_req, res: Response) => {
    res.set('Cache-Control', 'no-store').json(await prisma.adminUserGroup.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }));
  }));
  adminRouter.post('/user-groups', body('name').isString().trim().isLength({ min: 1, max: 40 }), handleValidationErrors, asyncHandler<AuthRequest>(async (req, res: Response) => {
    const name = String(req.body.name).trim();
    const group = await prisma.adminUserGroup.create({ data: { name }, select: { id: true, name: true } }).catch(error => {
      if (error?.code === 'P2002') throw new HttpError(409, '分组名称已存在');
      throw error;
    });
    res.status(201).json(group);
  }));
  adminRouter.delete('/user-groups/:id', param('id').isUUID(), query('mode').optional().isIn(['release', 'delete-users']), handleValidationErrors, asyncHandler<AuthRequest>(async (req, res: Response) => {
    const mode = typeof req.query.mode === 'string' ? req.query.mode : '';
    const group = await prisma.adminUserGroup.findUnique({ where: { id: req.params.id }, include: { users: { select: { id: true, username: true } } } });
    if (!group) throw new HttpError(404, '分组不存在');
    if (group.users.length && !mode) throw new HttpError(409, '分组内仍有用户，请选择解放分组或连同用户删除');
    let deletedUsers = 0;
    if (mode === 'delete-users') {
      if (isPersonalEdition() && group.users.some(user => editionAllowsUsername(user.username))) throw new HttpError(400, '个人版不能删除拥有者账号');
      // Account deletion owns its transaction and storage cleanup. Keep it outside
      // this route's transaction so a later failure cannot commit a partial user delete.
      for (const user of group.users) {
        await deleteAccount(user.id);
        deletedUsers += 1;
      }
    }
    await prisma.adminUserGroup.delete({ where: { id: group.id } }).catch(error => {
      if (error?.code === 'P2025') throw new HttpError(404, '分组不存在');
      if (error?.code === 'P2003' && mode !== 'delete-users') throw new HttpError(409, '分组内仍有用户，请选择解放分组或连同用户删除');
      throw error;
    });
    const result = { releasedUsers: mode === 'delete-users' ? 0 : group.users.length, deletedUsers };
    res.json({ success: true, ...result });
  }));

  adminRouter.route('/users/:id/image-api-keys')
    .get((_req, res: Response) => {
      res.set('Cache-Control', 'no-store').status(410).json({ error: '个人生图 Key 功能已退役，请在模型通道中统一配置平台 Key' });
    })
    .put((_req, res: Response) => {
      res.set('Cache-Control', 'no-store').status(410).json({ error: '个人生图 Key 功能已退役，请在模型通道中统一配置平台 Key' });
    });

  adminRouter.patch(
    '/users/:id',
    param('id').isUUID().withMessage('id must be a UUID'),
    body().custom(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('request body must be an object');
      }
      const entries = Object.entries(value as Record<string, unknown>);
      const fields = ['dailyGenerationQuota', 'isActive', 'imageExecution', 'groupId'];
      if (entries.length < 1 || entries.length > fields.length || entries.some(([key]) => !fields.includes(key))) {
        throw new Error('update dailyGenerationQuota, isActive, imageExecution and/or groupId only');
      }
      return true;
    }),
    body('dailyGenerationQuota')
      .optional()
      .isInt({ min: 0, max: MAX_USER_DAILY_GENERATION_QUOTA })
      .withMessage(`dailyGenerationQuota must be an integer between 0 and ${MAX_USER_DAILY_GENERATION_QUOTA}`)
      .toInt(),
    body('isActive').optional().isBoolean().withMessage('isActive must be a boolean').toBoolean(),
    body('imageExecution').optional().equals('server').withMessage('图片统一由服务器生成'),
    body('groupId').optional({ nullable: true }).custom(value => value === null || (typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value))).withMessage('groupId must be a UUID or null'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const data: {
        dailyGenerationQuota?: number;
        isActive?: boolean;
        approvalStatus?: string;
        imageExecution?: string;
        groupId?: string | null;
        tokenVersion?: { increment: number };
      } = {};
      if (typeof req.body.dailyGenerationQuota === 'number') data.dailyGenerationQuota = req.body.dailyGenerationQuota;
      // Applies to new submissions only; tasks already accepted keep the mode they were created with.
      data.imageExecution = 'server';
      if ('groupId' in req.body) {
        if (req.body.groupId !== null && !await prisma.adminUserGroup.findUnique({ where: { id: req.body.groupId }, select: { id: true } })) throw new HttpError(400, '用户分组不存在');
        data.groupId = req.body.groupId;
      }
      const user = await prisma.$transaction(async tx => {
        const target = await tx.user.findUnique({
          where: { id: req.params.id },
          select: { username: true, isActive: true, tokenVersion: true, approvalStatus: true, dailyGenerationQuota: true },
        });
        if (!target) throw new HttpError(404, 'User not found');
        if (typeof req.body.isActive === 'boolean') {
          if (isPersonalEdition()) {
            if (req.body.isActive && !editionAllowsUsername(target.username)) {
              throw new HttpError(403, '个人版不能启用其他成员，请切换为团队版后使用');
            }
            if (!req.body.isActive && editionAllowsUsername(target.username)) {
              throw new HttpError(400, '个人版不能停用拥有者账号');
            }
          }
          if (req.body.isActive && (target.approvalStatus === 'pending' || target.approvalStatus === 'rejected')) {
            const effectiveQuota = typeof req.body.dailyGenerationQuota === 'number'
              ? req.body.dailyGenerationQuota
              : target.dailyGenerationQuota;
            if (effectiveQuota <= 0) {
              throw new HttpError(400, '同意注册申请前请先分配大于 0 的每日额度');
            }
            data.approvalStatus = 'approved';
          }
          // Quota-only edits and repeated saves must not invalidate a user's session.
          if (target.isActive !== req.body.isActive) {
            data.isActive = req.body.isActive;
            data.tokenVersion = { increment: 1 };
          }
        }
        return tx.user.update({
          where: { id: req.params.id, tokenVersion: target.tokenVersion },
          data,
          select: MANAGED_USER_SELECT,
        });
      }, { isolationLevel: 'Serializable' }).catch(error => {
        if (error && typeof error === 'object' && 'code' in error && ['P2025', 'P2034'].includes(String(error.code))) {
          throw new HttpError(409, '用户状态已变化，请刷新后重试');
        }
        throw error;
      });
      res.json(serializeManagedUser(user));
    }),
  );

  adminRouter.post(
    '/users/:id/approve',
    param('id').isUUID().withMessage('id must be a UUID'),
    body('dailyGenerationQuota')
      .isInt({ min: 1, max: MAX_USER_DAILY_GENERATION_QUOTA })
      .withMessage(`请分配 1 到 ${MAX_USER_DAILY_GENERATION_QUOTA} 之间的每日额度`)
      .toInt(),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      if (isPersonalEdition()) {
        throw new HttpError(403, '个人版不开放审核通过其他成员，请在部署配置中切换为团队版后使用');
      }
      const dailyGenerationQuota = req.body.dailyGenerationQuota as number;
      const user = await prisma.$transaction(async tx => {
        const target = await tx.user.findUnique({
          where: { id: req.params.id },
          select: { id: true, approvalStatus: true, tokenVersion: true },
        });
        if (!target) throw new HttpError(404, 'User not found');
        if (target.approvalStatus === 'approved') {
          throw new HttpError(409, '该账号已审核通过，请在成员列表中直接调整额度');
        }
        return tx.user.update({
          where: { id: target.id, tokenVersion: target.tokenVersion },
          data: {
            approvalStatus: 'approved',
            isActive: true,
            dailyGenerationQuota,
            imageExecution: 'server',
            tokenVersion: { increment: 1 },
          },
          select: MANAGED_USER_SELECT,
        });
      }, { isolationLevel: 'Serializable' }).catch(error => {
        if (error && typeof error === 'object' && 'code' in error && ['P2025', 'P2034'].includes(String(error.code))) {
          throw new HttpError(409, '用户状态已变化，请刷新后重试');
        }
        throw error;
      });
      res.json(serializeManagedUser(user));
    }),
  );

  adminRouter.post(
    '/users/:id/reject',
    param('id').isUUID().withMessage('id must be a UUID'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const user = await prisma.$transaction(async tx => {
        const target = await tx.user.findUnique({
          where: { id: req.params.id },
          select: { id: true, username: true, tokenVersion: true },
        });
        if (!target) throw new HttpError(404, 'User not found');
        const linkedAdmin = await tx.admin.findUnique({
          where: { username: target.username },
          select: { id: true },
        });
        if (linkedAdmin) {
          throw new HttpError(400, '不能拒绝管理员账号');
        }
        return tx.user.update({
          where: { id: target.id, tokenVersion: target.tokenVersion },
          data: {
            approvalStatus: 'rejected',
            isActive: false,
            dailyGenerationQuota: 0,
            tokenVersion: { increment: 1 },
          },
          select: MANAGED_USER_SELECT,
        });
      }, { isolationLevel: 'Serializable' }).catch(error => {
        if (error && typeof error === 'object' && 'code' in error && ['P2025', 'P2034'].includes(String(error.code))) {
          throw new HttpError(409, '用户状态已变化，请刷新后重试');
        }
        throw error;
      });
      res.json(serializeManagedUser(user));
    }),
  );

  adminRouter.patch(
    '/users/:id/permissions',
    param('id').isUUID().withMessage('id must be a UUID'),
    body().custom(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('request body must be an object');
      }
      const entries = Object.entries(value as Record<string, unknown>);
      if (
        entries.length < 1
        || entries.length > USER_PERMISSION_KEYS.length
        || entries.some(([key, permission]) => (
          !USER_PERMISSION_KEYS.includes(key as typeof USER_PERMISSION_KEYS[number])
          || typeof permission !== 'boolean'
        ))
      ) {
        throw new Error('update one or more supported boolean permissions only');
      }
      return true;
    }),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const data = Object.fromEntries(
        USER_PERMISSION_KEYS
          .filter(key => typeof req.body[key] === 'boolean')
          .map(key => [key, req.body[key]]),
      ) as Partial<UserPermissions>;
      // Shared presets are independent of the retired product-suite navigation toggle.

      const user = await prisma.user.update({
        where: { id: req.params.id },
        data,
        select: MANAGED_USER_SELECT,
      }).catch(error => {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') {
          throw new HttpError(404, 'User not found');
        }
        throw error;
      });
      res.json(serializeManagedUser(user));
    }),
  );

  adminRouter.post(
    '/users/:id/reset-password',
    param('id').isUUID().withMessage('id must be a UUID'),
    body('newPassword')
      .isString().withMessage('newPassword must be a string')
      .bail()
      .isLength({ min: 8 }).withMessage('newPassword must contain at least 8 characters')
      .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
      .withMessage('newPassword must contain at most 72 UTF-8 bytes'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const user = await prisma.user.findUnique({
        where: { id: req.params.id },
        select: { id: true, username: true, tokenVersion: true },
      });
      if (!user) throw new HttpError(404, 'User not found');

      const linkedAdmin = await prisma.admin.findUnique({
        where: { username: user.username },
        select: { id: true, tokenVersion: true },
      });
      if (linkedAdmin && String(req.body.newPassword).length < 12) {
        throw new HttpError(400, 'Administrator password must contain at least 12 characters');
      }

      const hash = await bcrypt.hash(req.body.newPassword as string, 12);
      await prisma.$transaction(async tx => {
        await tx.user.update({
          where: { id: user.id, tokenVersion: user.tokenVersion },
          data: {
            password: hash,
            tokenVersion: { increment: 1 },
          },
        });
        if (linkedAdmin) {
          await tx.admin.update({
            where: { id: linkedAdmin.id, tokenVersion: linkedAdmin.tokenVersion },
            data: {
              password: hash,
              tokenVersion: { increment: 1 },
              isBootstrap: false,
            },
          });
        }
      }).catch(error => {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') {
          throw new HttpError(404, 'User not found');
        }
        throw error;
      });

      res.json({ success: true, username: user.username });
    }),
  );

  adminRouter.get(
    '/users/:id/deletion-options',
    param('id').isUUID().withMessage('id must be a UUID'),
    query('search').optional().isString().trim().isLength({ max: 64 }),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const search = typeof req.query.search === 'string' ? req.query.search : '';
      res.set('Cache-Control', 'no-store').json(await getAccountDeletionOptions(req.params.id, search));
    }),
  );

  adminRouter.delete(
    '/users/:id',
    param('id').isUUID().withMessage('id must be a UUID'),
    query('transferToUserId').optional().isUUID().withMessage('transferToUserId must be a UUID'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      try {
        const recipient = typeof req.query.transferToUserId === 'string' ? req.query.transferToUserId : undefined;
        const result = await deleteAccount(req.params.id, recipient);
        res.status(result.success ? 200 : 503).json(result);
      } catch (error) {
        if (!(error instanceof AccountTransferRequiredError)) throw error;
        res.status(error.statusCode).json({ error: error.message, code: error.code, references: error.references });
      }
    }),
  );
}
