import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ user: { findUnique: vi.fn() }, admin: { findUnique: vi.fn() } }));
vi.mock('../src/utils/prisma', () => ({ prisma: db }));

import { applicationProfile, editionAllowsUsername, getApplicationEdition } from '../src/config/applicationEdition';
import { validateEnvironment } from '../src/config/environment';
import {
  AUTH_SESSION_MAX_AGE_SECONDS,
  authMiddleware,
  isAuthTokenFresh,
  requireSessionUnlessLoopback,
  userAuthMiddleware,
} from '../src/middleware/auth';

const secret = 'edition-fixture-signing-secret-not-for-deployment';
const owner = '工作室';
const credentialHash = 'same-verified-admin-and-user-fixture-hash';
const token = (kind: 'user' | 'admin', version = 3) => jwt.sign(kind === 'user'
  ? { userId: 'owner-user', tokenVersion: version, tokenType: 'user' }
  : { adminId: 'owner-admin', tokenVersion: version }, secret);

function invoke(middleware: typeof authMiddleware, bearer?: string, extra: Record<string, unknown> = {}) {
  return new Promise<{ status: number; body?: unknown }>((resolve, reject) => {
    const req: any = {
      headers: { 'x-forwarded-for': '203.0.113.7', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
      socket: { remoteAddress: '127.0.0.1' }, ...extra,
    };
    const res: any = {
      statusCode: 200,
      status(value: number) { this.statusCode = value; return this; },
      json(body: unknown) { resolve({ status: this.statusCode, body }); return this; },
    };
    Promise.resolve(middleware(req, res, (error?: unknown) => error ? reject(error) : resolve({ status: 200 }))).catch(reject);
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('APP_EDITION', 'personal');
  vi.stubEnv('ADMIN_USERNAME', owner);
  vi.stubEnv('TEAM_NAME', '');
  vi.stubEnv('JWT_SECRET', secret);
  vi.stubEnv('API_CONFIG_ENCRYPTION_KEY', 'edition-fixture-config-key-not-for-deployment');
  db.user.findUnique.mockResolvedValue({ id: 'owner-user', username: owner, password: credentialHash, tokenVersion: 3, isActive: true });
  db.admin.findUnique.mockResolvedValue({ id: 'owner-admin', username: owner, password: credentialHash, tokenVersion: 3 });
});
afterEach(() => vi.unstubAllEnvs());

describe('edition configuration and safe public profile', () => {
  it('keeps existing deployments in team mode and exports no owner or credentials', () => {
    vi.stubEnv('APP_EDITION', undefined);
    vi.stubEnv('TEAM_NAME', '  商品设计组  ');
    expect(getApplicationEdition()).toBe('team');
    expect(applicationProfile()).toEqual({ app_edition: 'team', edition_label: '团队版', team_name: '商品设计组' });
    expect(editionAllowsUsername('another-member')).toBe(true);
  });
  it('returns the personal display profile without the configured owner name', () => {
    expect(applicationProfile()).toEqual({ app_edition: 'personal', edition_label: '个人版', team_name: '' });
    expect(editionAllowsUsername(owner)).toBe(true);
    expect(editionAllowsUsername('admin')).toBe(false);
    expect(editionAllowsUsername(undefined)).toBe(false);
  });
  it.each(['TEAM', 'Personal', ' team ', ' ', 'enterprise'])('rejects invalid APP_EDITION at startup: %j', value => {
    vi.stubEnv('APP_EDITION', value);
    expect(() => validateEnvironment()).toThrow('APP_EDITION must be personal or team');
  });
  it.each(['a'.repeat(65), 'team\tsecret', 'team\n'])('rejects invalid team names without echoing configuration', value => {
    vi.stubEnv('TEAM_NAME', value);
    expect(() => applicationProfile()).toThrow('TEAM_NAME must contain at most 64 characters without control characters');
  });
  it.each([' owner', 'owner ', 'a'.repeat(65), 'owner\nname'])('rejects personal owners that cannot match normalized login: %j', value => {
    vi.stubEnv('ADMIN_USERNAME', value);
    expect(() => validateEnvironment()).toThrow('Personal edition ADMIN_USERNAME');
  });
});

describe('three-day authentication session lifetime', () => {
  it('accepts tokens through the boundary and rejects older tokens', () => {
    const now = Math.floor(Date.now() / 1000);
    expect(isAuthTokenFresh(now - AUTH_SESSION_MAX_AGE_SECONDS, now)).toBe(true);
    expect(isAuthTokenFresh(now - AUTH_SESSION_MAX_AGE_SECONDS - 1, now)).toBe(false);
    expect(isAuthTokenFresh(undefined, now)).toBe(false);
  });
});

describe('personal identity enforcement on current database records', () => {
  it.each(['user', 'admin'] as const)('accepts the owner %s JWT on its API and remote status endpoint', async kind => {
    expect((await invoke(kind === 'user' ? userAuthMiddleware : authMiddleware, token(kind))).status).toBe(200);
    expect((await invoke(requireSessionUnlessLoopback, token(kind))).status).toBe(200);
  });
  it.each(['user', 'admin'] as const)('rejects previously valid non-owner %s JWT on API and remote status', async kind => {
    db[kind].findUnique.mockResolvedValue({ id: 'another', username: 'another', password: credentialHash, tokenVersion: 3, isActive: true });
    expect((await invoke(kind === 'user' ? userAuthMiddleware : authMiddleware, token(kind))).status).toBe(401);
    expect((await invoke(requireSessionUnlessLoopback, token(kind))).status).toBe(401);
  });
  it.each([null, { id: 'owner-admin', password: 'different-historical-credential-hash' }])('rejects a same-name user without a verified Admin link', async admin => {
    db.admin.findUnique.mockResolvedValue(admin);
    expect((await invoke(userAuthMiddleware, token('user'))).status).toBe(401);
    expect((await invoke(requireSessionUnlessLoopback, token('user'))).status).toBe(401);
  });
  it('continues to reject stale credentials and disabled owner accounts', async () => {
    expect((await invoke(userAuthMiddleware, token('user', 2))).status).toBe(401);
    expect((await invoke(authMiddleware, token('admin', 2))).status).toBe(401);
    db.user.findUnique.mockResolvedValue({ id: 'owner-user', username: owner, password: credentialHash, tokenVersion: 3, isActive: false });
    expect((await invoke(userAuthMiddleware, token('user'))).status).toBe(401);
  });
  it('does not let prefilled request identity fields bypass personal authentication', async () => {
    expect((await invoke(authMiddleware, undefined, { adminId: 'previously-set' })).status).toBe(401);
    expect((await invoke(userAuthMiddleware, undefined, { userId: 'previously-set', userPermissions: {} })).status).toBe(401);
  });
  it('keeps direct loopback healthchecks working while forwarded anonymous requests fail', async () => {
    expect((await invoke(requireSessionUnlessLoopback, undefined, { headers: {} })).status).toBe(200);
    expect((await invoke(requireSessionUnlessLoopback)).status).toBe(401);
    expect(db.user.findUnique).not.toHaveBeenCalled();
    expect(db.admin.findUnique).not.toHaveBeenCalled();
  });
  it('preserves ordinary team member access without querying an Admin link', async () => {
    vi.stubEnv('APP_EDITION', 'team');
    db.user.findUnique.mockResolvedValue({ id: 'member', username: 'another', tokenVersion: 3, isActive: true });
    expect((await invoke(userAuthMiddleware, token('user'))).status).toBe(200);
    expect(db.admin.findUnique).not.toHaveBeenCalled();
  });
});
