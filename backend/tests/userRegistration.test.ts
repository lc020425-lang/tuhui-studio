import { randomUUID } from 'node:crypto';
import type { Router } from 'express';
import { Router as ExpressRouter } from 'express';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  adminFindUnique: vi.fn(),
  reservedAdmin: vi.fn(),
  siteConfigFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
  userFindMany: vi.fn(),
  userCount: vi.fn(),
  userCreate: vi.fn(),
  userUpdate: vi.fn(),
  userUpdateMany: vi.fn(),
  transaction: vi.fn(),
  secret: 'user-registration-test-fixture-not-a-real-secret',
}));

vi.mock('../src/utils/prisma', () => ({
  prisma: {
    admin: { findUnique: mocks.adminFindUnique },
    siteConfig: { findUnique: mocks.siteConfigFindUnique },
    user: {
      findUnique: mocks.userFindUnique,
      findMany: mocks.userFindMany,
      count: mocks.userCount,
      create: mocks.userCreate,
      update: mocks.userUpdate,
      updateMany: mocks.userUpdateMany,
    },
    $transaction: mocks.transaction,
    $queryRaw: mocks.reservedAdmin,
  },
}));

vi.mock('../src/config/environment', () => ({
  environment: { isProduction: false },
  getJwtSecret: () => mocks.secret,
  isDefaultAdminPasswordConfigured: () => false,
}));

vi.mock('../src/middleware/rateLimits', () => ({
  loginRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
  userLoginRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
  userRegisterRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import { AUTO_APPROVE_DEFAULT_QUOTA, configuredRegisterEmailDomain, userAuthRouter } from '../src/routes/userAuth';
import { registerAccountRoutes } from '../src/modules/admin/accounts.http';
import { validateSiteConfigPatch } from '../src/modules/admin/siteConfig.service';
import { authMiddleware } from '../src/middleware/auth';
import { errorHandler } from '../src/middleware/errorHandler';
import { reserveGenerationSlot } from '../src/services/generationQuota';

const adminTestRouter = ExpressRouter();
adminTestRouter.use(authMiddleware);
registerAccountRoutes(adminTestRouter);

interface StoredUser {
  id: string;
  username: string;
  email: string | null;
  displayName: string | null;
  password: string;
  imageExecution: string;
  approvalStatus: string;
  isActive: boolean;
  dailyGenerationQuota: number;
  tokenVersion: number;
  createdAt: Date;
  canUseWorkspace: boolean;
  canUseProductTools: boolean;
  canUseProductSuite: boolean;
  canUseGallery: boolean;
  canUseSharedPresets: boolean;
}

let users: StoredUser[];
let admins: Array<{ id: string; username: string; password: string; tokenVersion: number }>;
const adminId = '11111111-1111-4111-8111-111111111111';

function dispatch(
  router: Router,
  method: string,
  url: string,
  body: Record<string, unknown> = {},
  token?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req: Record<string, unknown> = {
      method,
      url,
      originalUrl: url,
      body,
      query: {},
      params: {},
      ip: '127.0.0.1',
      headers: token ? { authorization: `Bearer ${token}` } : {},
    };
    const res: Record<string, unknown> = {
      statusCode: 200,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      set() {
        return this;
      },
      json(value: Record<string, unknown>) {
        resolve({ status: this.statusCode as number, body: value });
        return this;
      },
    };
    (router as unknown as { handle: (a: unknown, b: unknown, c: (err?: unknown) => void) => void }).handle(
      req,
      res,
      error => {
        if (error) {
          errorHandler(error as Error, req as never, res as never, reject as never);
        } else {
          reject(new Error(`No route handled ${method} ${url}`));
        }
      },
    );
  });
}

const adminJwt = () => jwt.sign({ adminId, tokenVersion: 1 }, mocks.secret);

beforeEach(() => {
  vi.clearAllMocks();
  users = [];
  admins = [{ id: adminId, username: 'admin', password: 'hashed-admin-password', tokenVersion: 1 }];
  mocks.siteConfigFindUnique.mockResolvedValue(null);
  mocks.reservedAdmin.mockImplementation((_query: TemplateStringsArray, email: string) =>
    admins.filter(admin => admin.username.toLowerCase() === email).map(admin => ({ id: admin.id })));

  mocks.adminFindUnique.mockImplementation(async ({ where }: { where: { id?: string; username?: string } }) => (
    admins.find(admin => (where.id ? admin.id === where.id : admin.username === where.username)) ?? null
  ));
  mocks.userFindUnique.mockImplementation(async ({ where }: { where: { id?: string; username?: string; tokenVersion?: number } }) => {
    const found = users.find(user => {
      if (where.id && user.id !== where.id) return false;
      if (where.username && user.username !== where.username) return false;
      if (where.tokenVersion !== undefined && user.tokenVersion !== where.tokenVersion) return false;
      return true;
    });
    return found ? { ...found } : null;
  });
  mocks.userCreate.mockImplementation(async ({ data }: { data: Partial<StoredUser> & { username: string; password: string } }) => {
    if (users.some(user => user.username === data.username)) {
      throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    }
    const created: StoredUser = {
      id: randomUUID(),
      username: data.username,
      email: data.email ?? null,
      displayName: data.displayName ?? null,
      password: data.password,
      imageExecution: data.imageExecution ?? 'server',
      approvalStatus: data.approvalStatus ?? 'approved',
      isActive: data.isActive ?? true,
      dailyGenerationQuota: data.dailyGenerationQuota ?? 50,
      tokenVersion: 0,
      createdAt: new Date(),
      canUseWorkspace: true,
      canUseProductTools: true,
      canUseProductSuite: true,
      canUseGallery: true,
      canUseSharedPresets: true,
    };
    users.push(created);
    return { ...created };
  });
  mocks.userUpdate.mockImplementation(async ({
    where,
    data,
  }: {
    where: { id: string; tokenVersion?: number };
    data: Record<string, unknown>;
  }) => {
    const target = users.find(u => u.id === where.id && (where.tokenVersion === undefined || u.tokenVersion === where.tokenVersion));
    if (!target) throw Object.assign(new Error('Not found'), { code: 'P2025' });
    for (const [key, value] of Object.entries(data)) {
      if (value && typeof value === 'object' && 'increment' in (value as Record<string, number>)) {
        (target as unknown as Record<string, number>)[key] += (value as { increment: number }).increment;
      } else {
        (target as unknown as Record<string, unknown>)[key] = value;
      }
    }
    return { ...target };
  });
  mocks.userUpdateMany.mockImplementation(async ({
    where,
    data,
  }: {
    where: { id?: string; approvalStatus?: string };
    data: Record<string, unknown>;
  }) => {
    const matched = users.filter(u => (
      (where.id === undefined || u.id === where.id)
      && (where.approvalStatus === undefined || u.approvalStatus === where.approvalStatus)
    ));
    for (const target of matched) {
      for (const [key, value] of Object.entries(data)) {
        if (value && typeof value === 'object' && 'increment' in (value as Record<string, number>)) {
          (target as unknown as Record<string, number>)[key] += (value as { increment: number }).increment;
        } else {
          (target as unknown as Record<string, unknown>)[key] = value;
        }
      }
    }
    return { count: matched.length };
  });
  mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn({
    admin: { findUnique: mocks.adminFindUnique },
    user: { findUnique: mocks.userFindUnique, update: mocks.userUpdate, updateMany: mocks.userUpdateMany },
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/user-auth/register, admin approval, and quota-gated usage', () => {
  it('supports unrestricted standard email self-registration by default in open-source mode', async () => {
    expect(configuredRegisterEmailDomain()).toBe('');
    const registerRes = await dispatch(userAuthRouter, 'POST', '/register', {
      email: '  Alice.Studio_01@Example.com  ',
      password: 'Studio#Pass2026',
      confirmPassword: 'Studio#Pass2026',
    });

    expect(registerRes.status).toBe(201);
    expect(registerRes.body).toMatchObject({
      pendingApproval: true,
      username: 'alice.studio_01@example.com',
    });
    expect(users[0]).toMatchObject({
      username: 'alice.studio_01@example.com',
      email: 'alice.studio_01@example.com',
      displayName: 'alice.studio_01',
      approvalStatus: 'pending',
      isActive: false,
      dailyGenerationQuota: 0,
    });

    const invalidEmail = await dispatch(userAuthRouter, 'POST', '/register', {
      email: 'not-an-email',
      password: 'Studio#Pass2026',
      confirmPassword: 'Studio#Pass2026',
    });
    expect(invalidEmail.status).toBe(400);
  });

  it('requires admin approval and quota > 0 when restricted to a configured corporate domain', async () => {
    vi.stubEnv('REGISTER_EMAIL_DOMAIN', '@corp.example');
    expect(configuredRegisterEmailDomain()).toBe('@corp.example');
    const registerRes = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: '  Zhang.San_01  ',
      password: 'Studio#Pass2026',
      confirmPassword: 'Studio#Pass2026',
    });

    expect(registerRes.status).toBe(201);
    expect(registerRes.body).toMatchObject({
      pendingApproval: true,
      username: 'zhang.san_01@corp.example',
    });
    expect(registerRes.body.token).toBeUndefined();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      username: 'zhang.san_01@corp.example',
      email: 'zhang.san_01@corp.example',
      displayName: 'zhang.san_01',
      approvalStatus: 'pending',
      isActive: false,
      dailyGenerationQuota: 0,
    });

    // Wrong password returns generic 401 (does not leak pending status)
    const wrongPassBeforeApproval = await dispatch(userAuthRouter, 'POST', '/login', {
      username: 'zhang.san_01@corp.example',
      password: 'WrongPassword',
    });
    expect(wrongPassBeforeApproval.status).toBe(401);

    // Correct password before admin approval returns 403 awaiting approval
    const loginBeforeApproval = await dispatch(userAuthRouter, 'POST', '/login', {
      username: 'zhang.san_01@corp.example',
      password: 'Studio#Pass2026',
    });
    expect(loginBeforeApproval.status).toBe(403);
    expect(String(loginBeforeApproval.body.error)).toContain('等待管理员审核');

    // Admin cannot approve without assigning positive quota (>= 1)
    const zeroQuotaApprove = await dispatch(
      adminTestRouter,
      'POST',
      `/users/${users[0].id}/approve`,
      { dailyGenerationQuota: 0 },
      adminJwt(),
    );
    expect(zeroQuotaApprove.status).toBe(400);
    expect(users[0].approvalStatus).toBe('pending');

    // Admin approves and allocates 60 daily quota
    const approveRes = await dispatch(
      adminTestRouter,
      'POST',
      `/users/${users[0].id}/approve`,
      { dailyGenerationQuota: 60 },
      adminJwt(),
    );
    expect(approveRes.status).toBe(200);
    expect(approveRes.body).toMatchObject({
      id: users[0].id,
      username: 'zhang.san_01@corp.example',
      approvalStatus: 'approved',
      isActive: true,
      dailyGenerationQuota: 60,
    });

    // Double-approving an already approved account returns 409 without rotating tokenVersion
    const versionAfterApprove = users[0].tokenVersion;
    const duplicateApprove = await dispatch(
      adminTestRouter,
      'POST',
      `/users/${users[0].id}/approve`,
      { dailyGenerationQuota: 80 },
      adminJwt(),
    );
    expect(duplicateApprove.status).toBe(409);
    expect(users[0].tokenVersion).toBe(versionAfterApprove);

    // User can now log in (exact & case-insensitive email)
    const approvedLogin = await dispatch(userAuthRouter, 'POST', '/login', {
      username: 'Zhang.San_01@CORP.EXAMPLE',
      password: 'Studio#Pass2026',
    });
    expect(approvedLogin.status).toBe(200);
    expect(approvedLogin.body).toMatchObject({
      username: 'zhang.san_01@corp.example',
      isAdmin: false,
    });
    expect(typeof approvedLogin.body.token).toBe('string');

    // If quota is reduced to 0 later, both login and generation slot reservation are blocked
    await dispatch(
      adminTestRouter,
      'PATCH',
      `/users/${users[0].id}`,
      { dailyGenerationQuota: 0 },
      adminJwt(),
    );
    const zeroQuotaLogin = await dispatch(userAuthRouter, 'POST', '/login', {
      username: 'zhang.san_01@corp.example',
      password: 'Studio#Pass2026',
    });
    expect(zeroQuotaLogin.status).toBe(403);
    expect(String(zeroQuotaLogin.body.error)).toContain('尚未分配可用额度');

    const mockTx = {
      siteConfig: { findMany: vi.fn().mockResolvedValue([]) },
      user: { findUnique: vi.fn().mockResolvedValue(users[0]), updateMany: vi.fn() },
      dailyGenerationQuota: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
      userDailyGenerationQuota: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    };
    await expect(reserveGenerationSlot(mockTx as never, users[0].id)).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it('supports admin rejection and allows a rejected email prefix to re-submit a fresh application', async () => {
    vi.stubEnv('REGISTER_EMAIL_DOMAIN', '@corp.example');
    await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: 'lisi',
      password: 'FirstPass#1',
      confirmPassword: 'FirstPass#1',
    });
    const applicantId = users[0].id;

    const rejectRes = await dispatch(
      adminTestRouter,
      'POST',
      `/users/${applicantId}/reject`,
      {},
      adminJwt(),
    );
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body).toMatchObject({
      approvalStatus: 'rejected',
      isActive: false,
      dailyGenerationQuota: 0,
    });

    const rejectedLogin = await dispatch(userAuthRouter, 'POST', '/login', {
      username: 'lisi@corp.example',
      password: 'FirstPass#1',
    });
    expect(rejectedLogin.status).toBe(403);
    expect(String(rejectedLogin.body.error)).toContain('未通过管理员审核');

    // Re-applying resets to pending with updated password
    const reapplyRes = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: 'lisi@corp.example',
      password: 'SecondPass#2',
      confirmPassword: 'SecondPass#2',
    });
    expect(reapplyRes.status).toBe(201);
    expect(reapplyRes.body).toMatchObject({
      pendingApproval: true,
      username: 'lisi@corp.example',
    });
    expect(users[0].approvalStatus).toBe('pending');
  });

  it('rejects mismatched passwords, short passwords, and >72-byte passwords', async () => {
    vi.stubEnv('REGISTER_EMAIL_DOMAIN', '@corp.example');
    const mismatch = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: 'wangwu',
      password: 'Password123',
      confirmPassword: 'Password456',
    });
    expect(mismatch.status).toBe(400);
    expect(String(mismatch.body.error)).toContain('两次输入的密码不一致');

    const tooShort = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: 'wangwu',
      password: '12345',
      confirmPassword: '12345',
    });
    expect(tooShort.status).toBe(400);

    const tooLong = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: 'wangwu',
      password: 'x'.repeat(73),
      confirmPassword: 'x'.repeat(73),
    });
    expect(tooLong.status).toBe(400);
    expect(users).toHaveLength(0);
  });

  it.each([
    '',
    '   ',
    '@corp.example',
    'alice@gmail.com',
    '.leading',
    'trailing.',
    '-leading',
    'trailing-',
    'double..dot',
    'has space',
    '中文前缀',
    'bad/slash',
    'x'.repeat(49),
  ])('rejects invalid email prefix %j under domain restriction', async invalidPrefix => {
    vi.stubEnv('REGISTER_EMAIL_DOMAIN', '@corp.example');
    const res = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: invalidPrefix,
      password: 'ValidPass123',
      confirmPassword: 'ValidPass123',
    });
    expect(res.status).toBe(400);
    expect(users).toHaveLength(0);
  });

  it('returns 409 when the registered email account is already pending, approved, or used by an administrator', async () => {
    vi.stubEnv('REGISTER_EMAIL_DOMAIN', '@corp.example');
    await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: 'taken',
      password: 'ValidPass123',
      confirmPassword: 'ValidPass123',
    });
    const duplicatePending = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: 'TAKEN',
      password: 'ValidPass123',
      confirmPassword: 'ValidPass123',
    });
    expect(duplicatePending.status).toBe(409);

    admins.push({
      id: randomUUID(),
      username: 'Ops@Corp.Example',
      password: 'hashed-admin-password',
      tokenVersion: 1,
    });
    const duplicateAdmin = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: 'ops',
      password: 'ValidPass123',
      confirmPassword: 'ValidPass123',
    });
    expect(duplicateAdmin.status).toBe(409);
  });

  it('blocks self-registration in personal edition', async () => {
    vi.stubEnv('APP_EDITION', 'personal');
    const res = await dispatch(userAuthRouter, 'POST', '/register', {
      email: 'member01@example.com',
      password: 'ValidPass123',
      confirmPassword: 'ValidPass123',
    });
    expect(res.status).toBe(403);
    expect(users).toHaveLength(0);
  });

  it('allows administrators to manually create email accounts with normalized metadata', async () => {
    const res = await dispatch(
      adminTestRouter,
      'POST',
      '/users',
      {
        username: 'ZhaoLiu@Example.com',
        password: 'AdminCreated#2026',
        dailyGenerationQuota: 30,
        isActive: true,
      },
      adminJwt(),
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      username: 'zhaoliu@example.com',
      approvalStatus: 'approved',
      isActive: true,
      dailyGenerationQuota: 30,
    });
    expect(users[0]).toMatchObject({
      username: 'zhaoliu@example.com',
      email: 'zhaoliu@example.com',
      displayName: 'zhaoliu',
    });
  });

  it('auto-approves self-registration with 50 daily quota and issues session token when register_auto_approve is enabled', async () => {
    mocks.siteConfigFindUnique.mockResolvedValue({ value: 'true' });

    const res = await dispatch(userAuthRouter, 'POST', '/register', {
      email: 'FastUser@Example.com',
      password: 'QuickPass#2026',
      confirmPassword: 'QuickPass#2026',
    });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      pendingApproval: false,
      autoApproved: true,
      dailyGenerationQuota: AUTO_APPROVE_DEFAULT_QUOTA,
      username: 'fastuser@example.com',
      isAdmin: false,
    });
    expect(typeof res.body.token).toBe('string');
    const decoded = jwt.verify(String(res.body.token), mocks.secret) as { userId: string; tokenVersion: number; tokenType: string };
    expect(decoded).toMatchObject({
      userId: users[0].id,
      tokenVersion: 0,
      tokenType: 'user',
    });
    expect(users[0]).toMatchObject({
      username: 'fastuser@example.com',
      approvalStatus: 'approved',
      isActive: true,
      dailyGenerationQuota: 50,
    });

    // Can immediately log in without admin approval
    const loginRes = await dispatch(userAuthRouter, 'POST', '/login', {
      username: 'fastuser@example.com',
      password: 'QuickPass#2026',
    });
    expect(loginRes.status).toBe(200);
    for (const response of [res, loginRes]) {
      expect(response.body.isAdmin).toBe(false);
      expect(response.body).not.toHaveProperty('adminToken');
      expect((await dispatch(adminTestRouter, 'GET', '/users', {}, String(response.body.token))).status).toBe(401);
    }
  });

  it('still issues only a member session when auto-approving a resubmitted application', async () => {
    const application = { email: 'again@example.org', password: 'FixturePass#2026', confirmPassword: 'FixturePass#2026' };
    await dispatch(userAuthRouter, 'POST', '/register', application);
    await dispatch(adminTestRouter, 'POST', `/users/${users[0].id}/reject`, {}, adminJwt());
    mocks.siteConfigFindUnique.mockResolvedValue({ value: 'true' });
    const result = await dispatch(userAuthRouter, 'POST', '/register', application);
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ isAdmin: false, autoApproved: true });
    expect(result.body).not.toHaveProperty('adminToken');
    expect((await dispatch(adminTestRouter, 'GET', '/users', {}, String(result.body.token))).status).toBe(401);
  });

  it('validates register_auto_approve site config boolean values', () => {
    expect(validateSiteConfigPatch({ register_auto_approve: 'true' })).toBe(true);
    expect(validateSiteConfigPatch({ register_auto_approve: 'false' })).toBe(true);
    expect(() => validateSiteConfigPatch({ register_auto_approve: 'yes' })).toThrow('register_auto_approve must be true or false');
  });
});
