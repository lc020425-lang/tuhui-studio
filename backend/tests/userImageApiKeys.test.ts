import { existsSync, readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  adminFind: vi.fn(), userFind: vi.fn(), userUpdate: vi.fn(), configFind: vi.fn(), transaction: vi.fn(),
  secret: 'retired-image-key-regression-fixture-not-a-deployment-secret',
}));
vi.mock('../src/utils/prisma', () => ({ prisma: {
  admin: { findUnique: mocks.adminFind },
  user: { findUnique: mocks.userFind, update: mocks.userUpdate },
  apiConfig: { findMany: mocks.configFind, findUnique: mocks.configFind },
  $transaction: mocks.transaction,
} }));
vi.mock('../src/config/environment', () => ({
  environment: { isProduction: false }, getJwtSecret: () => mocks.secret,
}));
vi.mock('../src/config/applicationEdition', () => ({ isPersonalEdition: () => false, editionAllowsUsername: () => true }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../src/services/imageStorage', () => ({}));
vi.mock('../src/services/videoStorage', () => ({}));
vi.mock('../src/services/imageAccess', () => ({}));
vi.mock('../src/services/videoAccess', () => ({}));
vi.mock('../src/services/aiProviders', () => ({}));
vi.mock('../src/services/visionPrompt', () => ({}));
vi.mock('../src/services/aiConcurrency', () => ({}));
vi.mock('../src/queue/concurrencyChannel', () => ({}));
vi.mock('../src/services/imageLifecycle', () => ({}));
vi.mock('../src/services/outboundProxy', () => ({}));
vi.mock('../src/services/productSuitePresets', () => ({ PRODUCT_SUITE_PLATFORMS: [], isProductSuitePromptItem: () => true }));

import { adminRouter } from '../src/routes/admin';

const userId = '20000000-0000-4000-8000-000000000001';
const adminId = '10000000-0000-4000-8000-000000000001';
const source = (relativePath: string) => readFileSync(new URL(relativePath, import.meta.url), 'utf8');

function dispatch(method: string, body: unknown = {}, authorized = true): Promise<{ status: number; body: Record<string, unknown>; headers: Record<string, string> }> {
  return new Promise((resolve, reject) => {
    const url = `/users/${userId}/image-api-keys`;
    const token = jwt.sign({ adminId, tokenVersion: 1 }, mocks.secret);
    const req = { method, url, originalUrl: url, body, query: {}, params: {}, headers: authorized ? { authorization: `Bearer ${token}` } : {} };
    const headers: Record<string, string> = {};
    const res = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      set(name: string, value: string) { headers[name] = value; return this; },
      json(value: unknown) { resolve({ status: this.statusCode, body: value as Record<string, unknown>, headers }); return this; },
    };
    (adminRouter as unknown as { handle: (r: unknown, s: unknown, next: (error?: unknown) => void) => void }).handle(req, res, (error: unknown) => reject(error ?? new Error('退役接口未处理请求')));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.adminFind.mockResolvedValue({ id: adminId, username: 'admin', tokenVersion: 1 });
  mocks.userFind.mockRejectedValue(new Error('退役接口不得读取个人密钥'));
  mocks.userUpdate.mockRejectedValue(new Error('退役接口不得写入个人密钥'));
  mocks.configFind.mockRejectedValue(new Error('退役接口不得访问模型通道'));
  mocks.transaction.mockRejectedValue(new Error('退役接口不得执行数据变更'));
});

describe('个人生图 Key 功能退役防回归', () => {
  it.each(['GET', 'PUT'])('%s 旧接口返回 410，且不读取或写入历史密钥', async method => {
    const response = await dispatch(method, { provider: 'custom-retired-images', apiKey: 'retired-fixture-key' });
    expect(response).toMatchObject({ status: 410, headers: { 'Cache-Control': 'no-store' } });
    expect(response.body.error).toContain('模型通道');
    expect(response.body).not.toHaveProperty('apiKey');
    expect(mocks.adminFind).toHaveBeenCalledOnce();
    expect(mocks.userFind).not.toHaveBeenCalled();
    expect(mocks.userUpdate).not.toHaveBeenCalled();
    expect(mocks.configFind).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('不再解析或验证旧接口提交的个人密钥字段', async () => {
    const response = await dispatch('PUT', { provider: null, apiKey: { invalid: true } });
    expect(response.status).toBe(410);
    expect(mocks.userUpdate).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it.each(['GET', 'PUT'])('%s 旧接口仍要求管理员身份', async method => {
    expect((await dispatch(method, {}, false)).status).toBe(401);
    expect(mocks.adminFind).not.toHaveBeenCalled();
    expect(mocks.userFind).not.toHaveBeenCalled();
    expect(mocks.userUpdate).not.toHaveBeenCalled();
  });

  it('删除个人密钥服务，生成与后台不再依赖历史密钥列', () => {
    expect(existsSync(new URL('../src/services/userImageApiKeys.ts', import.meta.url))).toBe(false);
    for (const relativePath of ['../src/services/generationRunner.ts', '../src/routes/admin.ts', '../src/modules/admin/accounts.http.ts', '../src/modules/admin/account.view.ts']) {
      expect(source(relativePath)).not.toMatch(/userImageApiKeys|imageApiKeys|getUserImageApiKey|listUserImageApiKeys|saveUserImageApiKey|normalizeImageExecution/);
    }
    expect(source('../src/modules/admin/account.view.ts')).toContain("imageExecution: 'server'");
  });

  it('保留数据库历史密钥列，不删除已有数据', () => {
    expect(source('../prisma/schema.prisma')).toMatch(/imageApiKeys\s+String\s+@default\("\{\}"\)/);
  });
});
