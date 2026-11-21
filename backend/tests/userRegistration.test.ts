import { randomUUID } from 'node:crypto';
import type { Router } from 'express';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  adminFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
  userCreate: vi.fn(),
  secret: 'user-registration-test-fixture-not-a-real-secret',
}));

vi.mock('../src/utils/prisma', () => ({
  prisma: {
    admin: { findUnique: mocks.adminFindUnique },
    user: {
      findUnique: mocks.userFindUnique,
      create: mocks.userCreate,
    },
  },
}));

vi.mock('../src/config/environment', () => ({
  environment: { isProduction: false },
  getJwtSecret: () => mocks.secret,
  isDefaultAdminPasswordConfigured: () => false,
}));

vi.mock('../src/middleware/rateLimits', () => ({
  userLoginRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
  userRegisterRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import { CORPORATE_EMAIL_DOMAIN, userAuthRouter } from '../src/routes/userAuth';
import { errorHandler } from '../src/middleware/errorHandler';

interface StoredUser {
  id: string;
  username: string;
  email: string | null;
  displayName: string | null;
  password: string;
  imageExecution: string;
  isActive: boolean;
  tokenVersion: number;
}

let users: StoredUser[];
let admins: Array<{ id: string; username: string; password: string; tokenVersion: number }>;

function dispatch(
  router: Router,
  method: string,
  url: string,
  body: Record<string, unknown> = {},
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
      headers: {},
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

beforeEach(() => {
  vi.clearAllMocks();
  users = [];
  admins = [];

  mocks.adminFindUnique.mockImplementation(async ({ where }: { where: { username: string } }) => (
    admins.find(admin => admin.username === where.username) ?? null
  ));
  mocks.userFindUnique.mockImplementation(async ({ where }: { where: { username: string } }) => (
    users.find(user => user.username === where.username) ?? null
  ));
  mocks.userCreate.mockImplementation(async ({ data }: { data: Omit<StoredUser, 'id' | 'tokenVersion'> }) => {
    if (users.some(user => user.username === data.username)) {
      throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    }
    const created: StoredUser = {
      id: randomUUID(),
      tokenVersion: 0,
      ...data,
    };
    users.push(created);
    return { id: created.id, username: created.username, tokenVersion: created.tokenVersion };
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/user-auth/register and @cqyxcy.com login', () => {
  it('registers a normalized @cqyxcy.com account and supports case-insensitive email login', async () => {
    expect(CORPORATE_EMAIL_DOMAIN).toBe('@cqyxcy.com');
    const registerRes = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: '  Zhang.San_01  ',
      password: 'Studio#Pass2026',
      confirmPassword: 'Studio#Pass2026',
    });

    expect(registerRes.status).toBe(201);
    expect(registerRes.body.username).toBe('zhang.san_01@cqyxcy.com');
    expect(registerRes.body.isAdmin).toBe(false);
    expect(typeof registerRes.body.token).toBe('string');

    const payload = jwt.verify(String(registerRes.body.token), mocks.secret) as {
      userId: string;
      tokenType: string;
      tokenVersion: number;
    };
    expect(payload.tokenType).toBe('user');
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      id: payload.userId,
      username: 'zhang.san_01@cqyxcy.com',
      email: 'zhang.san_01@cqyxcy.com',
      displayName: 'zhang.san_01',
      imageExecution: 'server',
      isActive: true,
    });
    expect(users[0].password).not.toBe('Studio#Pass2026');

    const exactLogin = await dispatch(userAuthRouter, 'POST', '/login', {
      username: 'zhang.san_01@cqyxcy.com',
      password: 'Studio#Pass2026',
    });
    expect(exactLogin.status).toBe(200);
    expect(exactLogin.body).toMatchObject({
      username: 'zhang.san_01@cqyxcy.com',
      isAdmin: false,
    });

    const mixedCaseLogin = await dispatch(userAuthRouter, 'POST', '/login', {
      username: 'Zhang.San_01@CQYXCY.COM',
      password: 'Studio#Pass2026',
    });
    expect(mixedCaseLogin.status).toBe(200);
    expect(mixedCaseLogin.body).toMatchObject({
      username: 'zhang.san_01@cqyxcy.com',
      isAdmin: false,
    });
  });

  it('strips an accidentally pasted @cqyxcy.com suffix and supports short 1-2 char prefixes', async () => {
    const pastedSuffix = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: 'li@cqyxcy.com',
      password: '123456',
      confirmPassword: '123456',
    });
    expect(pastedSuffix.status).toBe(201);
    expect(pastedSuffix.body.username).toBe('li@cqyxcy.com');

    const singleChar = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: 'a',
      password: '123456',
      confirmPassword: '123456',
    });
    expect(singleChar.status).toBe(201);
    expect(singleChar.body.username).toBe('a@cqyxcy.com');
  });

  it('rejects mismatched passwords, short passwords, and >72-byte passwords', async () => {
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
    '@cqyxcy.com',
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
  ])('rejects invalid email prefix %j', async invalidPrefix => {
    const res = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: invalidPrefix,
      password: 'ValidPass123',
      confirmPassword: 'ValidPass123',
    });
    expect(res.status).toBe(400);
    expect(users).toHaveLength(0);
  });

  it('returns 409 when the @cqyxcy.com account is already used by a user or administrator', async () => {
    await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: 'taken',
      password: 'ValidPass123',
      confirmPassword: 'ValidPass123',
    });
    const duplicateUser = await dispatch(userAuthRouter, 'POST', '/register', {
      emailPrefix: 'TAKEN',
      password: 'ValidPass123',
      confirmPassword: 'ValidPass123',
    });
    expect(duplicateUser.status).toBe(409);

    admins.push({
      id: randomUUID(),
      username: 'ops@cqyxcy.com',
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
      emailPrefix: 'member01',
      password: 'ValidPass123',
      confirmPassword: 'ValidPass123',
    });
    expect(res.status).toBe(403);
    expect(users).toHaveLength(0);
  });
});
