import { randomUUID } from 'node:crypto';
import type { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const models = ['admin', 'user', 'adminUserNote', 'siteConfig', 'commercePlatform', 'productProject', 'creationScheme', 'generatedImage', 'generatedVideo', 'chatAttachment', 'userDailyGenerationQuota', 'dailyGenerationQuota', 'paidImageDispatch', 'paidImageReview'];
  const methods = ['findUnique', 'findFirst', 'findMany', 'groupBy', 'count', 'create', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'];
  return {
    db: Object.fromEntries(models.map(model => [model, Object.fromEntries(methods.map(method => [method, vi.fn()]))])) as any,
    remove: vi.fn(), resolveDirectory: vi.fn(), log: vi.fn(),
    secret: 'account-regression-fixture-not-a-deployment-secret',
  };
});

vi.mock('../src/utils/prisma', () => ({ prisma: mocks.db }));
vi.mock('../src/utils/logger', () => ({ logger: { info: mocks.log, warn: mocks.log, error: mocks.log } }));
vi.mock('../src/config/environment', () => ({
  environment: { isProduction: false },
  getJwtSecret: () => mocks.secret,
  isDefaultAdminPasswordConfigured: () => false,
}));
vi.mock('../src/middleware/rateLimits', () => ({
  loginRateLimit: (_req: any, _res: any, next: any) => next(),
  userLoginRateLimit: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('../src/services/videoStorage', () => ({
  getVideoStorage: () => ({ remove: mocks.remove }),
  resolveVideoStorageDirectory: mocks.resolveDirectory,
  getVideoUploadDirectory: vi.fn(), setVideoUploadDirectory: vi.fn(),
}));
// The account tests must not initialize unrelated queues, providers, storage, or network clients.
vi.mock('../src/services/imageStorage', () => ({}));
vi.mock('../src/services/imageAccess', () => ({}));
vi.mock('../src/services/videoAccess', () => ({}));
vi.mock('../src/services/aiProviders', () => ({}));
vi.mock('../src/services/visionPrompt', () => ({}));
vi.mock('../src/services/aiConcurrency', () => ({}));
vi.mock('../src/queue/concurrencyChannel', () => ({}));
vi.mock('../src/services/imageLifecycle', () => ({}));
vi.mock('../src/services/outboundProxy', () => ({}));
vi.mock('../src/services/productSuitePresets', () => ({
  PRODUCT_SUITE_PLATFORMS: [], isProductSuitePromptItem: () => true,
}));

import { userAuthRouter } from '../src/routes/userAuth';
import { authRouter } from '../src/routes/auth';
import { adminRouter } from '../src/routes/admin';
import { seedAdmin } from '../src/utils/seed';
import { errorHandler } from '../src/middleware/errorHandler';

const adminId = '10000000-0000-4000-8000-000000000001';
const userId = '20000000-0000-4000-8000-000000000001';
const oldPassword = 'fixture-original-password';
const newPassword = 'fixture-replacement-password';
const stalePassword = 'fixture-stale-user-password';
let hashes: { old: string; next: string; stale: string };
type Row = Record<string, any>;
let state: Record<string, Row[]>;
let events: string[];
let failWrite: string | undefined;
let deleteFailure: string | undefined;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'OR') return value.some((entry: Row) => matches(row, entry));
    if (key === 'AND') return value.every((entry: Row) => matches(row, entry));
    if (key === 'NOT') return !matches(row, value);
    if (key === 'paidDispatch' || key === 'paidReview') {
      const relation = state[key === 'paidDispatch' ? 'paidImageDispatch' : 'paidImageReview'].find(item => item.taskId === row.id);
      return value.is === null ? !relation : Boolean(relation && matches(relation, value.is));
    }
    if (value && typeof value === 'object') {
      if ('in' in value) return value.in.includes(row[key]);
      if ('notIn' in value) return !value.notIn.includes(row[key]);
      if ('startsWith' in value) return row[key]?.startsWith(value.startsWith);
      if ('contains' in value) return String(row[key]).toLowerCase().includes(String(value.contains).toLowerCase());
      if ('not' in value) return !matches(row, { [key]: value.not });
    }
    return row[key] === value;
  });
}

function projected(row: Row | undefined, select?: Row) {
  if (!row) return null;
  return structuredClone(select ? Object.fromEntries(Object.keys(select).filter(key => select[key]).map(key => [
    key, key === 'adminNote' && typeof select[key] === 'object'
      ? projected(state.adminUserNote.find(note => note.userId === row.id), select[key].select)
      : row[key],
  ])) : row);
}

function dbError(code: string): Error {
  return Object.assign(new Error(`Injected database failure (${code})`), { code });
}

// Lazy operations match PrismaPromise execution: array transactions must not mutate before BEGIN.
function lazy(action: () => unknown) {
  let promise: Promise<unknown> | undefined;
  const execute = () => promise ??= Promise.resolve().then(action);
  return { then: (ok: any, bad: any) => execute().then(ok, bad), catch: (bad: any) => execute().catch(bad) };
}

function operation(model: string, method: string, args: Row = {}) {
  const rows = state[model];
  const found = rows.find(row => matches(row, args.where));
  if (['findUnique', 'findFirst'].includes(method)) return projected(found, args.select);
  if (method === 'findMany') {
    const matching = rows.filter(row => matches(row, args.where));
    for (const order of [...(Array.isArray(args.orderBy) ? args.orderBy : args.orderBy ? [args.orderBy] : [])].reverse()) {
      const [key, direction] = Object.entries(order)[0];
      matching.sort((a, b) => String(a[key]).localeCompare(String(b[key])) * (direction === 'desc' ? -1 : 1));
    }
    return matching.slice(args.skip || 0, args.take === undefined ? undefined : (args.skip || 0) + args.take).map(row => projected(row, args.select));
  }
  if (method === 'count') return rows.filter(row => matches(row, args.where)).length;
  if (method === 'groupBy') return []; // These account fixtures contain no generated media.
  events.push(`${model}.${method}`);
  if (failWrite === `${model}.${method}`) throw dbError('TEST_WRITE');
  const apply = (row: Row, data: Row) => {
    for (const [key, value] of Object.entries(data)) {
      row[key] = value && typeof value === 'object' && 'increment' in value ? row[key] + value.increment : value;
    }
    return projected(row, args.select);
  };
  if (method === 'updateMany') {
    const matching = rows.filter(row => matches(row, args.where));
    matching.forEach(row => apply(row, args.data));
    return { count: matching.length };
  }
  if (method === 'deleteMany') {
    const matching = rows.filter(row => matches(row, args.where));
    state[model] = rows.filter(row => !matching.includes(row));
    return { count: matching.length };
  }
  if (method === 'update') {
    if (!found) throw dbError('P2025');
    return apply(found, args.data);
  }
  if (method === 'create' || method === 'upsert') {
    if (method === 'upsert' && found) return apply(found, args.update);
    const data = method === 'create' ? args.data : args.create;
    if (rows.some(row => (data.username && row.username === data.username) || (data.key && row.key === data.key))) throw dbError('P2002');
    const row = { id: randomUUID(), tokenVersion: 0, isActive: true, ...data };
    rows.push(row);
    return projected(row, args.select);
  }
  if (method === 'delete') {
    if (!found) throw dbError('P2025');
    if (model === 'user') {
      if (deleteFailure) throw dbError(deleteFailure);
      if (['productProject', 'creationScheme'].some(name => state[name].some(row => row.ownerId === found.id || row.createdById === found.id))) throw dbError('P2003');
      state.generatedVideo = state.generatedVideo.filter(row => row.userId !== found.id);
      state.adminUserNote = state.adminUserNote.filter(note => note.userId !== found.id);
      state.generatedImage.forEach(row => { if (row.userId === found.id) row.userId = null; });
      // Financial journal/review rows reference retained images, not the user.
      // SET NULL on image ownership must NOT cascade away billing evidence.
    }
    state[model] = rows.filter(row => row !== found);
    return projected(found, args.select);
  }
  throw new Error(`Unimplemented mock operation: ${model}.${method}`);
}

// Dispatch the real Express router (including validators and JWT middleware) without opening a socket.
function dispatch(router: Router, method: string, url: string, body: Row = {}, token?: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req: any = { method, url, originalUrl: url, body, query: Object.fromEntries(new URL(url, 'http://fixture.local').searchParams), params: {}, ip: '127.0.0.1', headers: token ? { authorization: `Bearer ${token}` } : {} };
    const res: any = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      set() { return this; },
      json(value: any) { resolve({ status: this.statusCode, body: value }); return this; },
    };
    (router as any).handle(req, res, (error: any) => {
      if (error) errorHandler(error, req, res, reject);
      else reject(new Error(`No route handled ${method} ${url}`));
    });
  });
}

const userToken = (version = state.user[0].tokenVersion) => jwt.sign({ userId, tokenVersion: version, tokenType: 'user' }, mocks.secret);
const adminToken = (version = state.admin[0].tokenVersion) => jwt.sign({ adminId, tokenVersion: version }, mocks.secret);
const login = (password: string, username = 'admin') => dispatch(userAuthRouter, 'POST', '/login', { username, password });
const removeUser = (transferToUserId?: string) => dispatch(adminRouter, 'DELETE', `/users/${userId}${transferToUserId ? `?transferToUserId=${transferToUserId}` : ''}`, {}, adminToken());
// Never include credential material in assertion diffs, even for synthetic fixtures.
const snapshotAccounts = () => JSON.stringify({ admin: state.admin, user: state.user });
const expectAccountsUnchanged = (before: string) => expect(snapshotAccounts() === before).toBe(true);

beforeAll(async () => {
  hashes = { old: await bcrypt.hash(oldPassword, 4), next: await bcrypt.hash(newPassword, 4), stale: await bcrypt.hash(stalePassword, 4) };
});

beforeEach(() => {
  vi.clearAllMocks();
  events = []; failWrite = undefined; deleteFailure = undefined;
  state = {
    admin: [{ id: adminId, username: 'admin', password: hashes.old, tokenVersion: 2, isBootstrap: true }],
    user: [{
      id: userId, username: 'admin', password: hashes.old, tokenVersion: 3, isActive: true,
      displayName: 'Original Name', email: 'original@example.test', dailyGenerationQuota: 50,
      canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true,
      canUseGallery: true, canUseSharedPresets: true,
    }],
    adminUserNote: [], siteConfig: [], commercePlatform: [], productProject: [], creationScheme: [], generatedImage: [], generatedVideo: [], chatAttachment: [], userDailyGenerationQuota: [], dailyGenerationQuota: [], paidImageDispatch: [], paidImageReview: [],
  };
  for (const model of Object.keys(state)) {
    for (const method of Object.keys(mocks.db[model])) mocks.db[model][method].mockImplementation((args: Row) => lazy(() => operation(model, method, args)));
  }
  mocks.db.$transaction = vi.fn(async (action: any) => {
    const before = structuredClone(state);
    events.push('begin');
    try {
      const result = typeof action === 'function' ? await action(mocks.db) : await Promise.all(action);
      events.push('commit');
      return result;
    } catch (error) {
      state = before; events.push('rollback'); throw error;
    }
  });
  mocks.resolveDirectory.mockResolvedValue('fixture-video-directory');
  mocks.remove.mockImplementation(async () => { events.push('video.remove'); return true; });
  vi.stubEnv('ADMIN_USERNAME', 'admin'); vi.stubEnv('ADMIN_PASSWORD', oldPassword);
});
afterEach(() => vi.unstubAllEnvs());

describe('administrator-only account notes', () => {
  const secretNote = '内部客户资料，仅管理员可见';
  const save = (note: unknown, token = adminToken(), id = userId) => dispatch(adminRouter, 'PUT', `/users/${id}/note`, { note }, token);

  it('saves, trims, replaces and clears a private note without changing user sessions or profile fields', async () => {
    const version = state.user[0].tokenVersion;
    expect((await save(`  ${secretNote}\n第二行  `)).body).toMatchObject({ userId, adminNote: `${secretNote}\n第二行` });
    expect(state.adminUserNote).toHaveLength(1);
    expect(state.adminUserNote[0]).toMatchObject({ userId, note: `${secretNote}\n第二行` });
    expect(state.user[0]).not.toHaveProperty('adminNote');
    expect(state.user[0].tokenVersion).toBe(version);
    expect((await save('updated')).body.adminNote).toBe('updated');
    expect(state.adminUserNote).toHaveLength(1);
    expect((await save('   ')).body.adminNote).toBe('');
  });

  it('includes the note only in the administrator user serializer and list', async () => {
    await save(secretNote);
    const response = await dispatch(adminRouter, 'PATCH', `/users/${userId}`, { dailyGenerationQuota: 51 }, adminToken());
    expect(response.status).toBe(200);
    expect(response.body.adminNote).toBe(secretNote);
    const list = await dispatch(adminRouter, 'GET', '/users/usage', {}, adminToken());
    expect(list.status).toBe(200);
    expect(list.body.items.find((item: Row) => item.id === userId).adminNote).toBe(secretNote);
    expect((await dispatch(adminRouter, 'GET', '/users/usage', {}, userToken())).status).toBe(401);
  });

  it('rejects an ordinary user token even for its own account, and anonymous or stale admin tokens', async () => {
    for (const token of [undefined, userToken(), adminToken(0)]) {
      const response = await dispatch(adminRouter, 'PUT', `/users/${userId}/note`, { note: secretNote }, token);
      expect(response.status).toBe(401);
    }
    expect(state.adminUserNote).toEqual([]);
    expect(mocks.db.adminUserNote.upsert).not.toHaveBeenCalled();
  });

  it.each([null, 42, {}, ['text'], 'x'.repeat(501), 'bad\u0000note'])('rejects invalid private notes before writing (%j)', async note => {
    expect((await save(note)).status).toBe(400);
    expect(mocks.db.adminUserNote.upsert).not.toHaveBeenCalled();
  });

  it('requires a UUID, an existing user and a note-only payload', async () => {
    expect((await save(secretNote, adminToken(), 'bad-id')).status).toBe(400);
    expect((await save(secretNote, adminToken(), randomUUID())).status).toBe(404);
    expect((await dispatch(adminRouter, 'PUT', `/users/${userId}/note`, { note: secretNote, username: 'renamed' }, adminToken())).status).toBe(400);
    expect((await dispatch(adminRouter, 'PUT', `/users/${userId}/note`, {}, adminToken())).status).toBe(400);
    expect(state.adminUserNote).toEqual([]);
  });

  it('never returns private notes in login, current-user or profile responses', async () => {
    await save(secretNote);
    const token = userToken();
    const responses = [
      await login(oldPassword),
      await dispatch(userAuthRouter, 'GET', '/me', {}, token),
      await dispatch(userAuthRouter, 'PATCH', '/profile', { displayName: 'Visible name', adminNote: 'forged' }, token),
    ];
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.body).not.toHaveProperty('adminNote');
      expect(response.body).not.toHaveProperty('note');
      expect(JSON.stringify(response.body)).not.toContain(secretNote);
    }
    expect(state.adminUserNote[0].note).toBe(secretNote);
    expect((await dispatch(userAuthRouter, 'PATCH', '/profile', { adminNote: 'forged' }, token)).status).toBe(400);
    expect(state.adminUserNote[0].note).toBe(secretNote);
  });

  it('returns no private data when a note write fails', async () => {
    failWrite = 'adminUserNote.upsert';
    expect((await save(secretNote)).status).toBe(500);
    expect(state.adminUserNote).toEqual([]);
  });
});

describe('managed user status and independent permission updates', () => {
  it.each([false, true])('keeps existing sessions when changing quota (unchanged status submitted: %s)', async includeStatus => {
    const token = userToken();
    const version = state.user[0].tokenVersion;
    const response = await dispatch(adminRouter, 'PATCH', `/users/${userId}`, {
      dailyGenerationQuota: 88, ...(includeStatus ? { isActive: true } : {}),
    }, adminToken());
    expect(response.status).toBe(200);
    expect(state.user[0]).toMatchObject({ dailyGenerationQuota: 88, isActive: true, tokenVersion: version });
    expect((await dispatch(userAuthRouter, 'GET', '/me', {}, token)).status).toBe(200);
  });

  it('revokes old sessions exactly when activation state actually changes', async () => {
    const token = userToken();
    const version = state.user[0].tokenVersion;
    expect((await dispatch(adminRouter, 'PATCH', `/users/${userId}`, { isActive: false }, adminToken())).status).toBe(200);
    expect(state.user[0]).toMatchObject({ isActive: false, tokenVersion: version + 1 });
    expect((await dispatch(userAuthRouter, 'GET', '/me', {}, token)).status).toBe(401);
    expect((await dispatch(adminRouter, 'PATCH', `/users/${userId}`, { isActive: false }, adminToken())).status).toBe(200);
    expect(state.user[0].tokenVersion).toBe(version + 1);
    expect((await dispatch(adminRouter, 'PATCH', `/users/${userId}`, { isActive: true }, adminToken())).status).toBe(200);
    expect(state.user[0].tokenVersion).toBe(version + 2);
    expect((await dispatch(userAuthRouter, 'GET', '/me', {}, token)).status).toBe(401);
  });

  it('does not let a retired suite flag silently disable an explicit preset grant', async () => {
    const response = await dispatch(adminRouter, 'PATCH', `/users/${userId}/permissions`, {
      canUseProductSuite: false, canUseSharedPresets: true,
    }, adminToken());
    expect(response.status).toBe(200);
    expect(state.user[0]).toMatchObject({ canUseProductSuite: false, canUseSharedPresets: true });
  });

  it('rejects missing users before any quota update', async () => {
    expect((await dispatch(adminRouter, 'PATCH', `/users/${randomUUID()}`, { dailyGenerationQuota: 88 }, adminToken())).status).toBe(404);
    expect(state.user[0].dailyGenerationQuota).toBe(50);
  });
});

describe('bootstrap account rotation through seedAdmin', () => {
  it.each(['password', 'username', 'both'])('synchronizes %s and rejects both previously issued tokens', async change => {
    const priorUserToken = userToken(); const priorAdminToken = adminToken();
    if (change !== 'username') vi.stubEnv('ADMIN_PASSWORD', newPassword);
    if (change !== 'password') vi.stubEnv('ADMIN_USERNAME', 'renamed-admin');
    await seedAdmin();
    expect(state.user[0].username).toBe(state.admin[0].username);
    expect(state.user[0].password === state.admin[0].password).toBe(true);
    expect(state.user[0].id).toBe(userId);
    expect(state.admin[0].tokenVersion).toBe(3);
    expect(state.user[0].tokenVersion).toBe(4);
    expect((await dispatch(userAuthRouter, 'GET', '/me', {}, priorUserToken)).status).toBe(401);
    expect((await dispatch(adminRouter, 'GET', '/site-config', {}, priorAdminToken)).status).toBe(401);
    expect(await bcrypt.compare(change === 'username' ? oldPassword : newPassword, state.user[0].password)).toBe(true);
  });

  it('repairs a previously rotated bootstrap User and is idempotent thereafter', async () => {
    state.admin[0].password = hashes.next;
    vi.stubEnv('ADMIN_PASSWORD', newPassword);
    await seedAdmin();
    expect(state.user[0].password === state.admin[0].password).toBe(true);
    expect(state.user[0].tokenVersion).toBe(4);
    const first = snapshotAccounts();
    await seedAdmin();
    expectAccountsUnchanged(first);
    expect((await login(oldPassword)).status).toBe(401);
  });

  it('renames neither table when the target username belongs to an ordinary User', async () => {
    state.user.push({ ...state.user[0], id: randomUUID(), username: 'occupied', password: hashes.stale });
    vi.stubEnv('ADMIN_USERNAME', 'occupied');
    const before = snapshotAccounts();
    await expect(seedAdmin()).rejects.toThrow(/username|in use|conflict/i);
    expectAccountsUnchanged(before);
  });

  it('does not create a bootstrap Admin over an existing ordinary User', async () => {
    state.admin = []; state.user[0].username = 'ordinary';
    vi.stubEnv('ADMIN_USERNAME', 'ordinary');
    await expect(seedAdmin()).rejects.toThrow(/username|in use|conflict/i);
    expect(state.admin).toHaveLength(0);
  });

  it('rolls back the Admin rotation if the associated User update fails', async () => {
    vi.stubEnv('ADMIN_PASSWORD', newPassword); failWrite = 'user.update';
    const before = snapshotAccounts();
    await expect(seedAdmin()).rejects.toThrow();
    expectAccountsUnchanged(before);
  });

  it('preserves a disabled linked User while rotating credentials', async () => {
    state.user[0].isActive = false; vi.stubEnv('ADMIN_PASSWORD', newPassword);
    await seedAdmin();
    expect(state.user[0].isActive).toBe(false);
    expect(state.user[0].password === state.admin[0].password).toBe(true);
  });

  it('creates both bootstrap records in the same transaction on first start', async () => {
    state.admin = []; state.user = [];
    await seedAdmin();
    expect(state.admin).toHaveLength(1); expect(state.user).toHaveLength(1);
    expect(state.admin[0].password === state.user[0].password).toBe(true);
    expect(events.indexOf('user.create')).toBeLessThan(events.indexOf('commit'));
  });

  it('rolls back the linked User when the Admin write fails', async () => {
    vi.stubEnv('ADMIN_PASSWORD', newPassword); failWrite = 'admin.update';
    const before = snapshotAccounts();
    await expect(seedAdmin()).rejects.toThrow();
    expectAccountsUnchanged(before);
  });

  it('preserves legacy default-admin migration while rotating its linked User', async () => {
    state.admin[0].isBootstrap = false;
    state.admin[0].password = await bcrypt.hash('admin123456', 4);
    state.user[0].password = state.admin[0].password;
    await seedAdmin();
    expect(state.admin[0].isBootstrap).toBe(true);
    expect(state.admin[0].password === state.user[0].password).toBe(true);
    expect(await bcrypt.compare(oldPassword, state.user[0].password)).toBe(true);
    expect(state.user[0].tokenVersion).toBe(4);
  });

  it('does not overwrite an administrator who has left bootstrap management', async () => {
    state.admin[0].isBootstrap = false;
    vi.stubEnv('ADMIN_PASSWORD', newPassword);
    const before = snapshotAccounts();
    await seedAdmin();
    expectAccountsUnchanged(before);
  });

  it('keeps sessions valid when bootstrap credentials and linked permissions are unchanged', async () => {
    const before = snapshotAccounts();
    await seedAdmin();
    expectAccountsUnchanged(before);
    expect((await dispatch(userAuthRouter, 'GET', '/me', {}, userToken(3))).status).toBe(200);
  });
});

describe('administrator credential authority and collision policy', () => {
  it.each(['超', 'it', 'a', 'legacy-admin-'.padEnd(64, 'x')])('accepts the existing administrator name %s through unified login', async username => {
    state.admin[0].username = username;
    state.user[0].username = username;
    const response = await login(oldPassword, username);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ username, isAdmin: true });
    expect(Boolean(response.body.adminToken)).toBe(true);
    expect(Boolean(response.body.token)).toBe(true);
  });

  it.each(['超', 'it'])('keeps an ADMIN_USERNAME bootstrap rotation to %s accessible', async username => {
    vi.stubEnv('ADMIN_USERNAME', username);
    await seedAdmin();
    expect(state.admin[0].username).toBe(username);
    expect(state.user[0].username).toBe(username);
    expect((await login(oldPassword, username)).status).toBe(200);
  });

  it.each(['超', 'it'])('does not authorize an ordinary same-name account through the administrator compatibility path (%s)', async username => {
    state.user[0].username = username;
    const before = snapshotAccounts();
    const response = await login(oldPassword, username);
    expect(response.status).toBe(400);
    expect(Boolean(response.body.adminToken)).toBe(false);
    expect(Boolean(response.body.token)).toBe(false);
    expectAccountsUnchanged(before);
  });

  it.each(['超', 'it'])('keeps ordinary-user creation strict for %s', async username => {
    const response = await dispatch(adminRouter, 'POST', '/users', {
      username, password: newPassword, dailyGenerationQuota: 50,
    }, adminToken());
    expect(response.status).toBe(400);
    expect(state.user).toHaveLength(1);
  });

  it.each(['bad\u0000name', 'bad\nname', '\radmin', 'admin\n', 'admin\u007f', 'x'.repeat(65)])('rejects control characters or oversized administrator input (%j)', async username => {
    state.admin[0].username = username;
    state.user[0].username = username;
    const before = snapshotAccounts();
    expect((await login(oldPassword, username)).status).toBe(400);
    expectAccountsUnchanged(before);
  });

  it('does not trust a legacy same-name User password for a Chinese administrator', async () => {
    state.admin[0].username = '管理员';
    state.user[0].username = '管理员';
    state.user[0].password = hashes.stale;
    const before = snapshotAccounts();
    expect((await login(stalePassword, '管理员')).status).toBe(401);
    expectAccountsUnchanged(before);
  });

  it('never authorizes an administrator or rewrites Admin from a stale User password', async () => {
    state.user[0].password = hashes.stale;
    const before = snapshotAccounts();
    const response = await login(stalePassword);
    expect(response.status).toBe(401);
    expect(Boolean(response.body.adminToken)).toBe(false);
    expectAccountsUnchanged(before);
  });

  it('migrates a stale same-name User only after proving the Admin password, revoking its old token', async () => {
    state.user[0].password = hashes.stale;
    const oldToken = userToken();
    const response = await login(oldPassword);
    expect(response.status).toBe(200);
    expect(response.body.isAdmin).toBe(true);
    expect(state.user[0].password === state.admin[0].password).toBe(true);
    expect((await dispatch(userAuthRouter, 'GET', '/me', {}, oldToken)).status).toBe(401);
  });

  it('does not reactivate a disabled same-name User on login', async () => {
    state.user[0].isActive = false;
    const response = await login(oldPassword);
    expect(response.status).toBe(403);
    expect(state.user[0].isActive).toBe(false);
  });

  it('rejects stale User credentials on the linked password-change path', async () => {
    state.user[0].password = hashes.stale;
    const before = snapshotAccounts();
    const response = await dispatch(userAuthRouter, 'POST', '/change-password', { currentPassword: stalePassword, newPassword }, userToken());
    expect(response.status).toBe(400);
    expectAccountsUnchanged(before);
  });

  it('reserves administrator usernames when creating ordinary Users', async () => {
    state.user = [];
    const response = await dispatch(adminRouter, 'POST', '/users', { username: 'admin', password: newPassword, dailyGenerationQuota: 50 }, adminToken());
    expect(response.status).toBe(409);
    expect(state.user).toHaveLength(0);
  });

  it('retains ordinary user login and rejects inactive ordinary accounts', async () => {
    state.user[0].username = 'ordinary';
    const response = await login(oldPassword, 'ordinary');
    expect(response.status).toBe(200); expect(response.body.isAdmin).toBe(false);
    state.user[0].isActive = false;
    expect((await login(oldPassword, 'ordinary')).status).toBe(401);
  });

  it('still creates a missing linked User on successful administrator login', async () => {
    state.user = [];
    expect((await login(oldPassword)).status).toBe(200);
    expect(state.user).toHaveLength(1);
    expect(state.user[0].password === state.admin[0].password).toBe(true);
  });
});

describe('password changes keep both account records and token versions atomic', () => {
  const change = (route: string) => route === 'user'
    ? dispatch(userAuthRouter, 'POST', '/change-password', { currentPassword: oldPassword, newPassword }, userToken())
    : route === 'admin'
      ? dispatch(authRouter, 'POST', '/change-password', { oldPassword, newPassword }, adminToken())
      : dispatch(adminRouter, 'POST', `/users/${userId}/reset-password`, { newPassword }, adminToken());

  it.each(['user', 'admin', 'reset'])('%s password change rotates both records and invalidates both old tokens', async route => {
    const oldUserToken = userToken(); const oldAdminToken = adminToken();
    expect((await change(route)).status).toBe(200);
    expect(state.user[0].password === state.admin[0].password).toBe(true);
    expect(await bcrypt.compare(newPassword, state.admin[0].password)).toBe(true);
    expect(state.admin[0].tokenVersion).toBe(3); expect(state.user[0].tokenVersion).toBe(4);
    expect(state.admin[0].isBootstrap).toBe(false);
    expect((await dispatch(userAuthRouter, 'GET', '/me', {}, oldUserToken)).status).toBe(401);
    expect((await dispatch(adminRouter, 'GET', '/site-config', {}, oldAdminToken)).status).toBe(401);
  });

  it.each(['user', 'admin', 'reset'])('%s change rolls back both records if its second write fails', async route => {
    failWrite = route === 'admin' ? 'user.updateMany' : 'admin.update';
    const before = snapshotAccounts();
    expect((await change(route)).status).toBe(500);
    expectAccountsUnchanged(before);
  });

  it('admin password change does not re-enable a disabled linked User', async () => {
    state.user[0].isActive = false;
    expect((await change('admin')).status).toBe(200);
    expect(state.user[0].isActive).toBe(false);
  });

  it.each(['user', 'admin', 'reset'])('%s change cannot overwrite a concurrent password rotation', async route => {
    const transaction = mocks.db.$transaction.getMockImplementation();
    let concurrent = '';
    mocks.db.$transaction.mockImplementationOnce((action: any) => {
      state.admin[0].password = hashes.stale; state.admin[0].tokenVersion += 1;
      state.user[0].password = hashes.stale; state.user[0].tokenVersion += 1;
      concurrent = snapshotAccounts();
      return transaction(action);
    });
    const response = await change(route);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expectAccountsUnchanged(concurrent);
  });
});

describe('PATCH /profile is a partial update', () => {
  it.each([
    [{ displayName: ' New Name ' }, { displayName: 'New Name', email: 'original@example.test' }],
    [{ email: 'new@example.test' }, { displayName: 'Original Name', email: 'new@example.test' }],
  ])('preserves omitted fields for %j', async (body, expected) => {
    const response = await dispatch(userAuthRouter, 'PATCH', '/profile', body, userToken());
    expect(response.status).toBe(200); expect(response.body).toMatchObject(expected);
    expect(state.user[0]).toMatchObject(expected);
  });

  it('rejects an empty body without clearing existing profile data', async () => {
    const before = snapshotAccounts();
    expect((await dispatch(userAuthRouter, 'PATCH', '/profile', {}, userToken())).status).toBe(400);
    expectAccountsUnchanged(before);
  });

  it.each([null, '', '   '])('allows explicit %j to clear a field without clearing the other', async value => {
    const response = await dispatch(userAuthRouter, 'PATCH', '/profile', { displayName: value }, userToken());
    expect(response.status).toBe(200);
    expect(state.user[0]).toMatchObject({ displayName: null, email: 'original@example.test' });
  });

  it('clears email explicitly and still rejects invalid submitted fields', async () => {
    const cleared = await dispatch(userAuthRouter, 'PATCH', '/profile', { email: null }, userToken());
    expect(cleared.status).toBe(200);
    expect(state.user[0]).toMatchObject({ displayName: 'Original Name', email: null });
    expect((await dispatch(userAuthRouter, 'PATCH', '/profile', { email: 'not-an-address' }, userToken())).status).toBe(400);
  });
});

describe('DELETE /users/:id protects Restrict references and commits before file cleanup', () => {
  beforeEach(() => {
    state.user[0].username = 'ordinary';
    state.generatedImage = [{ id: randomUUID(), userId }, { id: randomUUID(), userId }];
    state.generatedVideo = [{ id: randomUUID(), userId, status:'completed', archiveReviewRequired:false, videoUrl: '/videos/fixture.mp4', storageDir: './fixture-videos' }];
  });

  it.each([
    ['productProject', 'ownerId'], ['productProject', 'createdById'],
    ['creationScheme', 'ownerId'], ['creationScheme', 'createdById'],
  ])('returns 409 before any side effect for %s.%s (including archived records)', async (model, field) => {
    state[model].push({ id: randomUUID(), [field]: userId, archivedAt: new Date() });
    const before = snapshotAccounts();
    const response = await removeUser();
    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/transfer|移交/i);
    expect(response.body.code).toBe('ACCOUNT_TRANSFER_REQUIRED');
    expect(response.body.references).toEqual({ projects: Number(model === 'productProject'), schemes: Number(model === 'creationScheme') });
    expectAccountsUnchanged(before);
    expect(mocks.db.user.update).not.toHaveBeenCalled();
    expect(mocks.db.user.delete).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it.each([['P2003', 409], ['TEST_DELETE', 500], ['P2025', 404]] as const)('does not remove files or deactivate the user when database deletion fails: %s', async (code, status) => {
    deleteFailure = code;
    const before = snapshotAccounts();
    expect((await removeUser()).status).toBe(status);
    expectAccountsUnchanged(before);
    expect(state.siteConfig).toHaveLength(0);
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it.each([
    {status:'completed',videoUrl:'https://remote.invalid/original'},
    {status:'completed',videoUrl:''},
    {status:'completed',archiveReviewRequired:true},
    {status:'queued'},
  ])('refuses account cleanup before any file removal for unresolved video %j',async patch=>{
    Object.assign(state.generatedVideo[0],patch);const before=snapshotAccounts();
    expect((await removeUser()).status).toBe(409);expectAccountsUnchanged(before);
    expect(mocks.db.user.delete).not.toHaveBeenCalled();expect(mocks.remove).not.toHaveBeenCalled();
  });
  it('retains images and deletes local video files only after database commit', async () => {
    const response = await removeUser();
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ success: true, username: 'ordinary', retainedImages: 2 });
    expect(state.user).toHaveLength(0); expect(state.generatedImage).toHaveLength(2);
    expect(state.generatedImage.every(row => row.userId === null)).toBe(true);
    expect(events.indexOf('user.delete')).toBeLessThan(events.indexOf('video.remove'));
    expect(events.indexOf('commit')).toBeLessThan(events.indexOf('video.remove'));
  });

  it('transfers all four references, including archived records, in the deletion transaction', async () => {
    const recipientId = randomUUID();
    const unrelatedId = randomUUID();
    state.user.push({ ...state.user[0], id: recipientId, username: 'recipient' });
    for (const model of ['productProject', 'creationScheme']) {
      state[model] = [
        { id: randomUUID(), ownerId: userId, createdById: userId, archivedAt: new Date(), revision: 2 },
        { id: randomUUID(), ownerId: userId, createdById: unrelatedId, revision: 3 },
        { id: randomUUID(), ownerId: unrelatedId, createdById: userId, revision: 4 },
        { id: randomUUID(), ownerId: unrelatedId, createdById: unrelatedId, revision: 5 },
      ];
    }
    const response = await removeUser(recipientId);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ success: true, retainedImages: 2 });
    expect(state.user.map(row => row.id)).toEqual([recipientId]);
    for (const model of ['productProject', 'creationScheme']) {
      expect(state[model]).toHaveLength(4);
      expect(state[model].map(row => [row.ownerId, row.createdById])).toEqual([
        [recipientId, recipientId], [recipientId, unrelatedId], [unrelatedId, recipientId], [unrelatedId, unrelatedId],
      ]);
      // A record referenced in both fields is one ownership change, not two revisions.
      expect(state[model].map(row => row.revision)).toEqual([3, 4, 5, 5]);
    }
    expect(events.indexOf('commit')).toBeLessThan(events.indexOf('video.remove'));
  });

  it.each(['self', 'missing', 'disabled'])('rejects a %s recipient without mutating either account or references', async kind => {
    const target = kind === 'self' ? userId : randomUUID();
    if (kind === 'disabled') state.user.push({ ...state.user[0], id: target, username: 'disabled', isActive: false });
    state.productProject.push({ id: randomUUID(), ownerId: userId, createdById: userId, revision: 1 });
    const before = JSON.stringify(state);
    expect((await removeUser(target)).status).toBe(400);
    expect(JSON.stringify(state) === before).toBe(true);
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('validates the recipient UUID before invoking deletion', async () => {
    expect((await removeUser('not-a-uuid')).status).toBe(400);
    expect(mocks.db.user.delete).not.toHaveBeenCalled();
  });

  it.each(['productProject.updateMany', 'creationScheme.updateMany', 'siteConfig.upsert', 'user.delete'])('rolls back transfer and deletion when %s fails', async failure => {
    const target = randomUUID();
    state.user.push({ ...state.user[0], id: target, username: 'recipient' });
    for (const model of ['productProject', 'creationScheme']) state[model].push({ id: randomUUID(), ownerId: userId, createdById: userId, revision: 1 });
    const before = JSON.stringify(state);
    failWrite = failure;
    expect((await removeUser(target)).status).toBe(500);
    expect(JSON.stringify(state) === before).toBe(true);
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('returns counts and searches eligible recipients without exposing account secrets', async () => {
    state.user.push(
      { ...state.user[0], id: randomUUID(), username: 'Recipient', password: 'non-login-fixture' },
      { ...state.user[0], id: randomUUID(), username: 'recipient-disabled', isActive: false },
      { ...state.user[0], id: randomUUID(), username: 'other' },
    );
    state.productProject.push({ id: randomUUID(), ownerId: userId, createdById: userId, archivedAt: new Date() });
    const response = await dispatch(adminRouter, 'GET', `/users/${userId}/deletion-options?search=recipient`, {}, adminToken());
    expect(response.status).toBe(200);
    expect(response.body.references).toEqual({ projects: 1, schemes: 0 });
    expect(response.body.candidates).toEqual([{ id: state.user[1].id, username: 'Recipient' }]);
    expect(response.body.hasMore).toBe(false);
    expect(events).toEqual([]);
  });

  it('limits candidate results and protects both deletion endpoints with administrator authentication', async () => {
    for (let i = 0; i < 52; i++) state.user.push({ ...state.user[0], id: randomUUID(), username: `recipient-${String(i).padStart(2, '0')}` });
    const response = await dispatch(adminRouter, 'GET', `/users/${userId}/deletion-options`, {}, adminToken());
    expect(response.status).toBe(200);
    expect(response.body.candidates).toHaveLength(50);
    expect(response.body.hasMore).toBe(true);
    for (const [method, path] of [['GET', `/users/${userId}/deletion-options`], ['DELETE', `/users/${userId}`]]) {
      expect((await dispatch(adminRouter, method, path, {}, userToken())).status).toBe(401);
    }
  });

  it.each(['false', 'throw'])('reports retryable post-commit cleanup %s and retries from a durable manifest after the user is gone', async failure => {
    if (failure === 'false') mocks.remove.mockResolvedValueOnce(false);
    else mocks.remove.mockRejectedValueOnce(new Error('fixture file locked'));
    const failed = await removeUser();
    expect(failed.status).toBe(503);
    expect(failed.body).toMatchObject({ userDeleted: true, cleanupPending: true, retryable: true, retainedImages: 2 });
    expect(state.user).toHaveLength(0);
    expect(state.siteConfig.some(row => row.value.includes('/videos/fixture.mp4'))).toBe(true);
    const config = await dispatch(adminRouter, 'GET', '/site-config', {}, adminToken());
    expect(JSON.stringify(config.body)).not.toContain('/videos/fixture.mp4');
    const retried = await removeUser();
    expect(retried.status).toBe(200); expect(retried.body.retainedImages).toBe(2);
    expect(mocks.remove).toHaveBeenCalledTimes(2);
    expect(state.siteConfig.some(row => row.value.includes('/videos/fixture.mp4'))).toBe(false);
  });

  it('does not delete the user or files if the durable cleanup manifest cannot be saved', async () => {
    failWrite = 'siteConfig.upsert';
    const before = snapshotAccounts();
    expect((await removeUser()).status).toBe(500);
    expectAccountsUnchanged(before);
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('keeps cleanup retryable when deleting the completed manifest fails', async () => {
    failWrite = 'siteConfig.deleteMany';
    const response = await removeUser();
    expect(response.status).toBe(503);
    expect(response.body.userDeleted).toBe(true);
    expect(state.user).toHaveLength(0);
    failWrite = undefined;
    expect((await removeUser()).status).toBe(200);
    expect(state.siteConfig).toHaveLength(0);
  });

  it('pins the resolved video directory so a settings change cannot make retries forget old files', async () => {
    state.generatedVideo[0].storageDir = '';
    mocks.resolveDirectory.mockResolvedValueOnce('original-video-directory');
    mocks.remove.mockResolvedValueOnce(false);
    expect((await removeUser()).status).toBe(503);
    const pending = JSON.parse(state.siteConfig[0].value);
    expect(pending.localVideos[0].storageDir).toBe('original-video-directory');
    mocks.resolveDirectory.mockResolvedValue('different-video-directory');
    expect((await removeUser()).status).toBe(200);
    expect(mocks.resolveDirectory).toHaveBeenCalledTimes(1);
  });
});

describe('per-account image execution setting', () => {
  it('defaults existing accounts to browser-direct and lets the admin move one to server execution', async () => {
    const moved = await dispatch(adminRouter, 'PATCH', `/users/${userId}`, { imageExecution: 'server' }, adminToken());
    expect(moved.status).toBe(200);
    expect(moved.body.imageExecution).toBe('server');
    expect(state.user[0].imageExecution).toBe('server');
    // Changing where requests run is not a credential change, so sessions stay valid.
    expect(state.user[0].tokenVersion).toBe(3);
    expect((await dispatch(adminRouter, 'PATCH', `/users/${userId}`, { imageExecution: 'relay' }, adminToken())).status).toBe(400);
    expect((await dispatch(adminRouter, 'PATCH', `/users/${userId}`, { imageExecution: 'browser' }, adminToken())).status).toBe(400);
  });
});

describe('current profile site quota', () => {
  it('returns zero usage and the default site cap when no records exist', async () => {
    const response = await dispatch(userAuthRouter, 'GET', '/me', {}, userToken());
    expect(response.status).toBe(200);
    expect(response.body.quota).toEqual({ used: 0, limit: 50, remaining: 50, site: { used: 0, limit: 50, remaining: 50 } });
  });
  it.each([[48, 2], [60, 0]])('returns current site usage %s and clamps remaining slots', async (count, remaining) => {
    const now = new Date();
    const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
    state.dailyGenerationQuota.push({ date, count });
    state.siteConfig.push({ key: 'max_daily_gen', value: '50' });
    const response = await dispatch(userAuthRouter, 'GET', '/me', {}, userToken());
    expect(response.status).toBe(200);
    expect(response.body.quota.site).toEqual({ used: count, limit: 50, remaining });
    expect(events).toEqual([]);
  });
  it('uses the configured site cap without changing the personal quota', async () => {
    state.siteConfig.push({ key: 'max_daily_gen', value: '200' });
    const response = await dispatch(userAuthRouter, 'GET', '/me', {}, userToken());
    expect(response.body.quota).toMatchObject({ limit: 50, site: { used: 0, limit: 200, remaining: 200 } });
  });
});


describe('personal edition account routes', () => {
  beforeEach(() => { vi.stubEnv('APP_EDITION', 'personal'); });

  it('accepts owner login on both endpoints and refuses other Admin and User credentials', async () => {
    expect((await login(oldPassword)).status).toBe(200);
    expect((await dispatch(authRouter, 'POST', '/login', { username: 'admin', password: oldPassword })).status).toBe(200);
    state.user.push({ ...state.user[0], id: randomUUID(), username: 'member' });
    state.admin.push({ ...state.admin[0], id: randomUUID(), username: 'another-admin' });
    for (const username of ['member', 'another-admin']) {
      expect((await login(oldPassword, username)).status).toBe(401);
      expect((await dispatch(authRouter, 'POST', '/login', { username, password: oldPassword })).status).toBe(401);
    }
  });

  it('does not turn a same-name ordinary user into the owner when Admin is absent', async () => {
    state.admin = [];
    expect((await login(oldPassword)).status).toBe(401);
    expect((await dispatch(userAuthRouter, 'PATCH', '/profile', { displayName: 'unauthorized' }, userToken())).status).toBe(401);
    expect(state.user[0].displayName).toBe('Original Name');
  });

  it('requires verified Admin login before legacy same-name user credentials become usable', async () => {
    state.user[0].password = hashes.stale;
    const prior = userToken();
    expect((await login(stalePassword)).status).toBe(401);
    expect((await dispatch(userAuthRouter, 'PATCH', '/profile', { displayName: 'unauthorized' }, prior)).status).toBe(401);
    const verified = await login(oldPassword);
    expect(verified.status).toBe(200);
    expect((await dispatch(userAuthRouter, 'PATCH', '/profile', { displayName: 'owner' }, verified.body.token)).status).toBe(200);
    expect((await dispatch(userAuthRouter, 'PATCH', '/profile', { displayName: 'stale' }, prior)).status).toBe(401);
  });

  it('blocks member creation and activation, preserves history, and permits deliberate deactivation', async () => {
    const memberId = randomUUID();
    state.user.push({ ...state.user[0], id: memberId, username: 'member', isActive: false });
    const before = state.user.length;
    expect((await dispatch(adminRouter, 'POST', '/users', { username: 'new-member', password: oldPassword, dailyGenerationQuota: 20 }, adminToken())).status).toBe(403);
    expect(state.user.length).toBe(before);
    expect((await dispatch(adminRouter, 'PATCH', `/users/${memberId}`, { isActive: true }, adminToken())).status).toBe(403);
    expect(state.user.find(row => row.id === memberId)!.isActive).toBe(false);
    expect((await dispatch(adminRouter, 'PATCH', `/users/${memberId}`, { dailyGenerationQuota: 30 }, adminToken())).status).toBe(200);
    state.user.find(row => row.id === memberId)!.isActive = true;
    expect((await dispatch(adminRouter, 'PATCH', `/users/${memberId}`, { isActive: false }, adminToken())).status).toBe(200);
  });

  it('prevents disabling the personal owner without implicitly restoring a historically disabled one', async () => {
    expect((await dispatch(adminRouter, 'PATCH', `/users/${userId}`, { isActive: false }, adminToken())).status).toBe(400);
    expect(state.user[0].isActive).toBe(true);
    state.user[0].isActive = false;
    expect((await login(oldPassword)).status).toBe(403);
    expect(state.user[0].isActive).toBe(false);
    // Explicit administrator recovery remains available to the configured owner.
    expect((await dispatch(adminRouter, 'PATCH', `/users/${userId}`, { isActive: true }, adminToken())).status).toBe(200);
    expect((await login(oldPassword)).status).toBe(200);
  });

  it('protects the owner from account deletion and only offers the owner for deliberate historical transfers', async () => {
    const before = snapshotAccounts();
    expect((await dispatch(adminRouter, 'DELETE', `/users/${userId}`, {}, adminToken())).status).toBe(400);
    expect((await dispatch(adminRouter, 'GET', `/users/${userId}/deletion-options`, {}, adminToken())).status).toBe(400);
    expectAccountsUnchanged(before);
    expect(mocks.remove).not.toHaveBeenCalled();

    const memberId = randomUUID();
    const anotherId = randomUUID();
    state.user.push({ ...state.user[0], id: memberId, username: 'member' });
    state.user.push({ ...state.user[0], id: anotherId, username: 'another' });
    const options = await dispatch(adminRouter, 'GET', `/users/${memberId}/deletion-options`, {}, adminToken());
    expect(options.status).toBe(200);
    expect(options.body.candidates.map((row: Row) => row.id)).toEqual([userId]);
    expect((await dispatch(adminRouter, 'DELETE', `/users/${memberId}?transferToUserId=${anotherId}`, {}, adminToken())).status).toBe(400);
    expect(state.user.some(row => row.id === memberId)).toBe(true);
    expect((await dispatch(adminRouter, 'DELETE', `/users/${memberId}?transferToUserId=${userId}`, {}, adminToken())).status).toBe(200);
    expect(state.user.some(row => row.id === memberId)).toBe(false);
  });
});
