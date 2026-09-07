import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./databaseFixture')).allocateDatabaseFixture());
const holder = vi.hoisted(() => ({ db: null as unknown as import('@prisma/client').PrismaClient }));
vi.mock('../src/utils/prisma', () => ({ get prisma() { return holder.db; } }));
import { PrismaClient } from '@prisma/client';
import { copyFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app';
import { getJwtSecret } from '../src/config/environment';

const build = { version: '2.3.4', revision: 'a'.repeat(40), builtAt: '2026-09-07T00:00:00.000Z', schemaFingerprint: 'b'.repeat(64), dataEpoch: 1 };
const devBuild = { version: '0.0.0-dev', revision: 'unknown', builtAt: null, schemaFingerprint: 'unknown', dataEpoch: null };
const machineToken = 'fixture-machine-only-' + 'c'.repeat(48);
let db: PrismaClient;
let admin: { id: string; tokenVersion: number };
let user: { id: string; tokenVersion: number };
let server: Server | undefined;
let payload: unknown;
let upstreamStatus: number;
let seen: Array<{ method: string; path: string; authorization?: string; body: string }>;
const auth = (account = admin) => 'Bearer ' + jwt.sign({ userId: account.id, tokenVersion: account.tokenVersion, tokenType: 'user', roles: ['admin'] }, getJwtSecret(), { algorithm: 'HS256', expiresIn: '1h' });
const file = (name: string, value: string) => { const p = path.join(fixture.fixture, randomUUID() + '-' + name); writeFileSync(p, value); return p; };
function hold() { vi.stubEnv('UPDATE_MAINTENANCE_FILE', file('maintenance.lock', 'hold')); }
async function updater() {
  vi.stubEnv('UPDATE_TOKEN_FILE', file('token', machineToken + '\n'));
  server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      seen.push({ method: req.method!, path: req.url!, authorization: req.headers.authorization, body });
      res.writeHead(upstreamStatus, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  vi.stubEnv('UPDATE_UPDATER_URL', `http://127.0.0.1:${(server.address() as { port: number }).port}`);
}
beforeEach(async () => {
  const database = path.join(fixture.fixture, randomUUID() + '.db');
  copyFileSync(path.join(fixture.fixture, 'fixture.db'), database);
  db = new PrismaClient({ datasources: { db: { url: 'file:' + database.replace(/\\/g, '/') } } });
  holder.db = db;
  admin = await db.user.create({ data: { username: 'fixture-admin', password: 'not-a-login', roles: { create: { role: 'admin' } } } });
  // The identity schema deliberately forbids disabling or demoting the last administrator.
  await db.user.create({ data: { username: 'fixture-spare-admin', password: 'not-a-login', roles: { create: { role: 'admin' } } } });
  user = await db.user.create({ data: { username: 'fixture-user', password: 'not-a-login' } });
  for (const key of ['UPDATE_UPDATER_URL', 'UPDATE_TOKEN_FILE', 'APP_BUILD_INFO_FILE']) vi.stubEnv(key, '');
  vi.stubEnv('UPDATE_MAINTENANCE_FILE', path.join(fixture.fixture, randomUUID() + '-absent.lock'));
  payload = { current: { ...build, version: '9.9.9' }, updater: { configured: true, available: true }, rollback: { available: false, reason: 'No compatible previous release recorded.' } };
  upstreamStatus = 200;
  seen = [];
});
afterEach(async () => {
  if (server) { await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve())); server = undefined; }
  await db.$disconnect();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('administrator update bridge (offline disposable SQLite)', () => {
  it('reports truthful disabled development metadata without contacting a provider', async () => {
    const res = await request(createApp()).get('/api/admin/updates').set('Authorization', auth()).expect(200);
    expect(res.body).toMatchObject({ current: devBuild, updater: { configured: false, available: false }, rollback: { available: false } });
    expect(res.body.updater.reason).toMatch(/配置/);
    expect(res.body.rollback.reason).toMatch(/回滚/);
    expect(res.body.release).toBeUndefined();
    expect(res.headers['cache-control']).toContain('no-store');
  });
  it('requires a current database administrator, never JWT role claims', async () => {
    const app = createApp();
    await request(app).get('/api/admin/updates').expect(401);
    await request(app).get('/api/admin/updates').set('Authorization', auth(user)).expect(403);
    const token = auth();
    await db.userRole.deleteMany({ where: { userId: admin.id } });
    await request(app).get('/api/admin/updates').set('Authorization', token).expect(403);
    await request(app).post('/api/admin/updates/check').set('Authorization', token).send({}).expect(403);
  });
  it('rejects disabled and session-revoked administrator accounts', async () => {
    const app = createApp(), token = auth();
    await db.user.update({ where: { id: admin.id }, data: { tokenVersion: 1 } });
    await request(app).get('/api/admin/updates').set('Authorization', token).expect(401);
    await db.user.update({ where: { id: admin.id }, data: { tokenVersion: 0, isActive: false } });
    await request(app).post('/api/admin/updates/check').set('Authorization', token).send({}).expect(401);
  });
  it('always reads its own current build file, not the updater current record', async () => {
    await updater();
    const buildFile = file('release.json', JSON.stringify({ ...build, token: machineToken }));
    vi.stubEnv('APP_BUILD_INFO_FILE', buildFile);
    const app = createApp();
    const res = await request(app).get('/api/admin/updates').set('Authorization', auth()).expect(200);
    expect(res.body.current).toEqual(build);
    expect(res.body.updater).toMatchObject({ configured: true, available: true });
    expect(seen).toEqual([{ method: 'GET', path: '/v1/status', authorization: 'Bearer ' + machineToken, body: '' }]);
    writeFileSync(buildFile, JSON.stringify({ ...build, version: '2.3.5' }));
    expect((await request(app).get('/api/admin/updates').set('Authorization', auth())).body.current.version).toBe('2.3.5');
    writeFileSync(buildFile, '{bad');
    expect((await request(app).get('/api/admin/updates').set('Authorization', auth())).body.current).toEqual(devBuild);
  });
  it('sends only fixed commands and strict version bodies under maintenance', async () => {
    await updater(); hold();
    const app = createApp();
    for (const [command, body] of [['check', {}], ['upgrade', { version: '2.3.4' }], ['rollback', { version: '2.3.3' }]] as const) {
      await request(app).post('/api/admin/updates/' + command).set('Authorization', auth()).send(body).expect(200);
    }
    expect(seen.map(row => [row.method, row.path, JSON.parse(row.body)])).toEqual([
      ['POST', '/v1/check', {}], ['POST', '/v1/upgrade', { version: '2.3.4' }], ['POST', '/v1/rollback', { version: '2.3.3' }],
    ]);
    await request(app).post('/api/admin/updates/upgrade').send({ version: '2.3.4' }).expect(401);
    await request(app).post('/api/admin/updates/rollback').set('Authorization', auth(user)).send({ version: '2.3.4' }).expect(403);
    await request(app).post('/api/user-auth/change-password').set('Authorization', auth()).send({}).expect(503);
    await request(app).get('/api/videos').set('Authorization', auth()).expect(503);
    await request(app).get('/api/user-auth/me').set('Authorization', auth()).expect(200);
    await request(app).get('/api/user-auth/me').expect(401);
  });
  it.each([
    ['check', { url: 'http://attacker.invalid' }], ['check', []], ['upgrade', {}],
    ['upgrade', { version: 'v2.3.4' }], ['upgrade', { version: '2.3.4-beta' }],
    ['upgrade', { version: '02.3.4' }], ['upgrade', { version: '2.3.4\n' }],
    ['rollback', { version: '2.3.4', token: 'browser-token' }], ['upgrade', { version: 234 }],
  ])('rejects invalid %s input without upstream effects: %j', async (command, body) => {
    await updater();
    await request(createApp()).post('/api/admin/updates/' + command).set('Authorization', auth()).send(body).expect(400);
    expect(seen).toHaveLength(0);
  });
  it('caps bodies at 4 KiB and hides parser errors and submitted data', async () => {
    await updater(); const app = createApp();
    const big = await request(app).post('/api/admin/updates/check').set('Authorization', auth()).send({ data: 'x'.repeat(4096) }).expect(413);
    const bad = await request(app).post('/api/admin/updates/check').set('Authorization', auth()).set('Content-Type', 'application/json').send('{"token":"' + machineToken).expect(400);
    expect(JSON.stringify([big.body, bad.body])).not.toContain(machineToken);
    expect(seen).toHaveLength(0);
  });
  it('degrades upstream failures safely and never relays raw upstream errors', async () => {
    await updater(); payload = { error: machineToken + ' docker stderr /secrets/token', code: 'UNKNOWN_PRIVATE_ERROR' }; upstreamStatus = 500;
    const app = createApp();
    const status = await request(app).get('/api/admin/updates').set('Authorization', auth()).expect(200);
    expect(status.body).toMatchObject({ current: devBuild, updater: { configured: true, available: false }, rollback: { available: false } });
    const control = await request(app).post('/api/admin/updates/check').set('Authorization', auth()).send({}).expect(503);
    expect(control.body).toMatchObject({ error: expect.any(String), code: expect.any(String) });
    expect(JSON.stringify([status.body, control.body])).not.toMatch(/docker stderr|\/secrets\/token/);
    expect(JSON.stringify([status.body, control.body])).not.toContain(machineToken);
  });
});

describe('pre-gate machine-only drain status', () => {
  it('is authenticated independently of JWTs even during a startup hold', async () => {
    hold(); vi.stubEnv('UPDATE_TOKEN_FILE', file('token', machineToken)); vi.stubEnv('APP_BUILD_INFO_FILE', file('release.json', JSON.stringify(build)));
    const app = createApp();
    await request(app).get('/api/internal/update/status').expect(401);
    await request(app).get('/api/internal/update/status').set('Authorization', auth()).expect(401);
    await request(app).get('/api/internal/update/status').set('Authorization', 'Bearer bad-token').expect(401);
    const res = await request(app).get('/api/internal/update/status').set('Authorization', 'Bearer ' + machineToken).expect(200);
    expect(res.body).toMatchObject({ current: build, maintenance: { enabled: true, requests: 0, jobs: 0, uncertain: false }, blockingJobs: 0, queuedJobs: 0 });
    expect(res.headers['cache-control']).toContain('no-store');
  });
  it('counts legacy pending images, queued/active videos, and missing tables fail closed', async () => {
    vi.stubEnv('UPDATE_TOKEN_FILE', file('token', machineToken)); hold();
    await db.generatedImage.createMany({ data: ['pending', 'running', 'completed'].map(status => ({ status, provider: 'fixture', model: 'fake', prompt: 'offline', imageUrl: '' })) });
    await db.generatedVideo.createMany({ data: ['queued', 'in_progress', 'completed'].map(status => ({ userId: user.id, status, provider: 'fixture', model: 'fake', prompt: 'offline' })) });
    const app = createApp();
    const res = await request(app).get('/api/internal/update/status').set('Authorization', 'Bearer ' + machineToken).expect(200);
    expect(res.body.blockingJobs).toBe(4);
    expect(res.body.maintenance.drained).toBe(false);
    await db.$executeRawUnsafe('ALTER TABLE ImageJob RENAME TO FixtureMissingImageJob');
    const failed = await request(app).get('/api/internal/update/status').set('Authorization', 'Bearer ' + machineToken).expect(503);
    expect(failed.body).toMatchObject({ code: expect.any(String) });
    expect(JSON.stringify(failed.body)).not.toMatch(/Prisma|SELECT|FixtureMissingImageJob/);
  });
});

// Build compatibility metadata must be explicit; absence cannot imply a compatible data epoch.
describe('build metadata data epoch', () => {
  it.each([undefined, null, 0, -1, 1.5, '1'])('does not claim a published build with an invalid data epoch %j', async dataEpoch => {
    vi.stubEnv('APP_BUILD_INFO_FILE', file('release.json', JSON.stringify({ ...build, dataEpoch })));
    const res = await request(createApp()).get('/api/admin/updates').set('Authorization', auth()).expect(200);
    expect(res.body.current).toEqual(devBuild);
  });
});

describe('bounded protocol and failure isolation', () => {
  it('rejects an empty body rather than treating it as an explicit check object', async () => {
    await updater();
    await request(createApp()).post('/api/admin/updates/check').set('Authorization', auth()).set('Content-Type', 'application/json').expect(400);
    expect(seen).toHaveLength(0);
  });
  it('rejects oversized version components just like the independent updater', async () => {
    await updater();
    await request(createApp()).post('/api/admin/updates/upgrade').set('Authorization', auth()).send({ version: '100000000.1.0' }).expect(400);
    expect(seen).toHaveLength(0);
  });
  it('does not admit case-variant business mutations through the maintenance gate', async () => {
    hold();
    await request(createApp()).post('/API/user-auth/change-password').set('Authorization', auth()).send({}).expect(503);
  });
  it('treats a missing configured control mount as unsafe rather than an absent hold', async () => {
    vi.stubEnv('UPDATE_MAINTENANCE_FILE', path.join(fixture.fixture, 'missing-control-mount', 'maintenance.lock'));
    await request(createApp()).post('/api/generate').send({}).expect(503);
  });
  it('serves health using the same current build file, with no false package release', async () => {
    const app = createApp();
    expect((await request(app).get('/api/health').expect(200)).body.version).toBe('0.0.0-dev');
    vi.stubEnv('APP_BUILD_INFO_FILE', file('release.json', JSON.stringify(build)));
    expect((await request(app).get('/api/health').expect(200)).body.version).toBe(build.version);
  });
  it('maps the updater safety-denial codes to fixed actionable errors instead of leaking messages', async () => {
    await updater(); upstreamStatus = 400;
    for (const code of ['BUSY', 'RECOVERY_REQUIRED', 'CHECK_REQUIRED', 'VERSION_ORDER', 'ROLLBACK_UNSAFE']) {
      payload = { code, error: machineToken + ' private upstream output' };
      const res = await request(createApp()).post('/api/admin/updates/rollback').set('Authorization', auth()).send({ version: '2.3.3' }).expect(409);
      expect(res.body.code).toBe(code);
      expect(res.body.error).not.toContain(machineToken);
    }
  });
  it('returns release text, epoch, operation and rollback in the exact UI shape with no raw process output', async () => {
    await updater();
    const release = { ...build, image: 'ghcr.io/fixture/app@sha256:' + 'd'.repeat(64), publishedAt: build.builtAt, notes: '<script>not executed</script>\nPlain release notes', url: 'https://github.com/fixture/app/releases/tag/v2.3.4' };
    const operation = { id: 'f'.repeat(32), kind: 'upgrade', phase: 'replacing', active: true, startedAt: build.builtAt, updatedAt: build.builtAt, targetVersion: build.version, logs: [{ at: build.builtAt, level: 'info', message: 'docker stderr: private-process-data' }], error: 'private-process-data', private: 'not protocol' };
    payload = { current: build, updater: { configured: true, available: true }, release: { ...release, secret: 'discard' }, operation, rollback: { available: true, version: '2.3.3' }, secret: 'discard' };
    const res = await request(createApp()).get('/api/admin/updates').set('Authorization', auth()).expect(200);
    expect(res.body.release).toEqual(release);
    expect(res.body.operation).toMatchObject({ id: operation.id, phase: 'replacing', active: true, targetVersion: build.version, logs: [{ at: build.builtAt, level: 'info', message: expect.any(String) }], error: expect.any(String) });
    expect(res.body.rollback).toEqual({ available: true, version: '2.3.3' });
    expect(JSON.stringify(res.body)).not.toMatch(/private-process-data|not protocol|discard/);
  });
  it('rejects invalid successful upstream payloads and credential reflections', async () => {
    await updater();
    for (const body of [{}, { current: build }, { updater: { configured: true, available: true }, rollback: { available: true, version: '../../bad' } }, { updater: { configured: true, available: true }, rollback: { available: false }, unknown: machineToken }]) {
      payload = body;
      const res = await request(createApp()).get('/api/admin/updates').set('Authorization', auth()).expect(200);
      expect(res.body.updater).toMatchObject({ configured: true, available: false });
      expect(JSON.stringify(res.body)).not.toContain(machineToken);
    }
  });
  it('does not follow redirects or retry failed control requests', async () => {
    await updater(); upstreamStatus = 302; payload = { location: 'http://other.invalid', token: machineToken };
    await request(createApp()).post('/api/admin/updates/upgrade').set('Authorization', auth()).send({ version: '2.3.4' }).expect(503);
    expect(seen).toHaveLength(1);
  });
  it('catches DB authentication errors even outside production without leaking internals', async () => {
    await updater();
    vi.spyOn(db.user, 'findUnique').mockRejectedValueOnce(new Error('private SQL and token ' + machineToken));
    const res = await request(createApp()).get('/api/admin/updates').set('Authorization', auth()).expect(503);
    expect(res.body.code).toBe('UPDATE_AUTH_UNAVAILABLE');
    expect(JSON.stringify(res.body)).not.toContain(machineToken);
    expect(seen).toHaveLength(0);
  });
  it('rejects missing machine credentials and exact-route or query tampering before upstream work', async () => {
    await request(createApp()).get('/api/internal/update/status').set('Authorization', 'Bearer ' + machineToken).expect(401);
    await updater(); const app = createApp();
    for (const suffix of ['/check/', '/check/extra', '/upgrade/path', '/cancel']) {
      await request(app).post('/api/admin/updates' + suffix).set('Authorization', auth()).send({}).expect(404);
    }
    await request(app).post('/api/admin/updates/check?url=http://attacker.invalid').set('Authorization', auth()).send({}).expect(400);
    await request(app).get('/api/internal/update/status?token=anything').set('Authorization', 'Bearer ' + machineToken).expect(400);
    expect(seen).toHaveLength(0);
  });
});

async function persistentJobs() {
  const platform = await db.commercePlatform.create({ data: { name: 'Fixture platform' } });
  const project = await db.productProject.create({ data: { sku: randomUUID(), name: 'Fixture product', ownerId: user.id, createdById: user.id } });
  const scheme = await db.creationScheme.create({ data: { name: 'Fixture scheme', projectId: project.id, platformId: platform.id, ownerId: user.id, createdById: user.id } });
  await db.creationWorkspace.create({ data: { schemeId: scheme.id, input: '{}', dependencyStamp: '{}' } });
  const runData = { schemeId: scheme.id, inputRevision: 1, requestFingerprint: 'fixture', inputSnapshot: '{}', modelSelection: 'fixture', provider: 'fixture', createdById: user.id, sessionVersion: 0, leaseOwner: 'fixture-instance', leaseExpiresAt: new Date(0) };
  const run = await db.creationPlanningRun.create({ data: { ...runData, requestKey: randomUUID(), status: 'succeeded' } });
  const direction = await db.creationDirectionChoice.create({ data: { schemeId: scheme.id, runId: run.id, directionId: 'fixture', inputRevision: 1, content: '{}', createdById: user.id } });
  const batch = await db.imageJobBatch.create({ data: { schemeId: scheme.id, inputRevision: 1, directionChoiceId: direction.id, createdById: user.id, sessionVersion: 0, requestKey: randomUUID(), requestFingerprint: 'fixture', inputSnapshot: '{}' } });
  return { batch, runData };
}
describe('persistent drain blockers are not just in-memory activity', () => {
  it('distinguishes clean queued images from running, saving, stale leases and uncertain outcomes', async () => {
    vi.stubEnv('UPDATE_TOKEN_FILE', file('token', machineToken)); hold();
    const { batch, runData } = await persistentJobs();
    const states = [
      { status: 'queued' }, { status: 'failed' },
      { status: 'generating', holdsModelSlot: true }, { status: 'saving', stagingReceipt: '{}' }, { status: 'interrupted', holdsModelSlot: true },
      { status: 'interrupted', holdsModelSlot: false }, { status: 'queued', modelAttempts: 1 },
      { status: 'failed', leaseToken: 'uncleared-lease', leaseExpiresAt: new Date(0) },
    ];
    await db.imageJob.createMany({ data: states.map((state, ordinal) => ({ batchId: batch.id, ownerId: user.id, ordinal, provider: 'fixture', descriptor: '{}', notBefore: new Date(0), ...state })) });
    for (const status of ['running', 'interrupted', 'failed']) await db.creationPlanningRun.create({ data: { ...runData, status, requestKey: randomUUID() } });
    const res = await request(createApp()).get('/api/internal/update/status').set('Authorization', 'Bearer ' + machineToken).expect(200);
    expect(res.body).toMatchObject({ blockingJobs: 8, queuedJobs: 1, maintenance: { uncertain: true, drained: false, jobs: 0, requests: 0 } });
    expect(await db.imageJob.count()).toBe(states.length);
    expect(await db.creationPlanningRun.count({ where: { status: 'running' } })).toBe(1); // Polling never recovers an expired model lease.
  });
  it('allows preserved pristine queued images to drain and read-only session polling does not reset quiet time', async () => {
    vi.stubEnv('UPDATE_TOKEN_FILE', file('token', machineToken)); hold();
    const { batch } = await persistentJobs();
    await db.imageJob.create({ data: { batchId: batch.id, ownerId: user.id, ordinal: 0, provider: 'fixture', descriptor: '{}', notBefore: new Date(0) } });
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 6000);
    const app = createApp();
    for (let n = 0; n < 3; n++) {
      await request(app).get('/api/user-auth/me').set('Authorization', auth()).expect(200);
      await request(app).get('/api/admin/updates').set('Authorization', auth()).expect(200);
      const res = await request(app).get('/api/internal/update/status').set('Authorization', 'Bearer ' + machineToken).expect(200);
      expect(res.body).toMatchObject({ blockingJobs: 0, queuedJobs: 1, maintenance: { uncertain: false, drained: true, requests: 0, jobs: 0 } });
    }
    expect(await db.imageJob.count({ where: { status: 'queued', modelAttempts: 0 } })).toBe(1);
  });
  it.each(['GeneratedImage', 'GeneratedVideo', 'CreationPlanningRun'])('does not silently ignore an absent required %s table', async table => {
    vi.stubEnv('UPDATE_TOKEN_FILE', file('token', machineToken)); hold();
    await db.$executeRawUnsafe(`ALTER TABLE ${table} RENAME TO FixtureUnavailable`);
    const res = await request(createApp()).get('/api/internal/update/status').set('Authorization', 'Bearer ' + machineToken).expect(503);
    expect(res.body.code).toBe('UPDATE_STATUS_UNAVAILABLE');
    expect(res.body).not.toHaveProperty('blockingJobs');
  });
});

describe('release storage safety', () => {
  it('does not claim that Windows/local development storage is Docker-persistent', async () => {
    vi.stubEnv('UPDATE_TOKEN_FILE', file('token', machineToken));
    const res = await request(createApp()).get('/api/internal/update/status').set('Authorization', 'Bearer ' + machineToken).expect(200);
    expect(res.body.storageSafe).toBe(false);
    expect(res.body).not.toHaveProperty('databaseUrl');
  });
});

describe('storage containment with synthetic Linux path resolution and a real disposable database', () => {
  const configuration = { databaseUrl: 'file:/data/app.db', imageDirectory: '/data/uploads', videoDirectory: '/data/videos' };
  const resolveFixturePath = (directory: string) => directory;
  it('permits only the fixed DB and persisted effective directories, including historical directory checks', async () => {
    const { releaseStorageSafe } = await import('../src/updates/storage');
    expect(await releaseStorageSafe(db, configuration, resolveFixturePath)).toBe(true);
    await db.generatedImage.create({ data: { provider: 'fixture', model: 'fixture', prompt: 'offline', imageUrl: '', storageDir: '/data/old-images' } });
    expect(await releaseStorageSafe(db, configuration, resolveFixturePath)).toBe(true);
    await db.generatedVideo.create({ data: { userId: user.id, provider: 'fixture', model: 'fixture', prompt: 'offline', storageDir: '/app/videos' } });
    expect(await releaseStorageSafe(db, configuration, resolveFixturePath)).toBe(false);
  });
  it.each(['/app/uploads', '/database/uploads', '/data/../tmp', './uploads', 'C:\\data\\uploads'])('refuses the actual configured or recorded unsafe image directory %s', async directory => {
    const { releaseStorageSafe } = await import('../src/updates/storage');
    expect(await releaseStorageSafe(db, { ...configuration, imageDirectory: directory }, resolveFixturePath)).toBe(false);
    await db.generatedImage.create({ data: { provider: 'fixture', model: 'fixture', prompt: 'offline', imageUrl: '', storageDir: directory } });
    expect(await releaseStorageSafe(db, configuration, resolveFixturePath)).toBe(false);
  });
  it('rejects DB URL variants, escaping symlinks, and unresolvable storage', async () => {
    const { releaseStorageSafe } = await import('../src/updates/storage');
    for (const databaseUrl of ['file:/app/app.db', 'file:/data/app.db?mode=rw', 'file:./data/app.db', 'file:///data/app.db']) {
      expect(await releaseStorageSafe(db, { ...configuration, databaseUrl }, resolveFixturePath)).toBe(false);
    }
    expect(await releaseStorageSafe(db, configuration, p => p === '/data/uploads' ? '/ephemeral/uploads' : p)).toBe(false);
    expect(await releaseStorageSafe(db, configuration, () => { throw new Error('ENOENT fixture'); })).toBe(false);
  });
});

describe('final administrator authorization at the control boundary', () => {
  it('rechecks roles after parsing so revocation during an admitted request cannot dispatch an upgrade', async () => {
    await updater();
    let revokedAfterInitialRead = false;
    // Middleware supports async work without replacing Prisma's fluent delegate return type.
    // Return the initial admin snapshot only after revocation; the control must read again.
    db.$use(async (params, next) => {
      const result = await next(params);
      if (!revokedAfterInitialRead && params.model === 'User' && params.action === 'findUnique' && params.args?.where?.id === admin.id) {
        revokedAfterInitialRead = true;
        await db.userRole.deleteMany({ where: { userId: admin.id } });
      }
      return result;
    });
    await request(createApp()).post('/api/admin/updates/upgrade').set('Authorization', auth()).send({ version: build.version }).expect(403);
    expect(revokedAfterInitialRead).toBe(true);
    expect(await db.userRole.count({ where: { userId: admin.id, role: 'admin' } })).toBe(0);
    expect(seen).toHaveLength(0);
  });
});

describe('safe stage history and recovery UI extensions', () => {
  it.each([true, false])('preserves the exact recoveryRequired boolean %j and reconstructs only known log phases', async recoveryRequired => {
    await updater();
    const phases = ['pulling', 'validating', 'draining', 'backup', 'preflight', 'replacing', 'health', 'resuming', 'completed', 'failed', 'interrupted'];
    payload = { current: build, updater: { configured: true, available: true }, rollback: { available: false }, operation: {
      id: 'f'.repeat(32), kind: 'upgrade', phase: 'failed', active: false, startedAt: build.builtAt, updatedAt: build.builtAt, targetVersion: build.version, recoveryRequired,
      logs: [...phases, 'untrusted-private-phase', undefined].map(phase => ({ at: build.builtAt, level: 'info', phase, message: 'UNTRUSTED PRIVATE UPSTREAM TEXT' })),
    } };
    const res = await request(createApp()).get('/api/admin/updates').set('Authorization', auth()).expect(200);
    expect(res.body.operation.recoveryRequired).toBe(recoveryRequired);
    expect(res.body.operation.logs.slice(0, phases.length).map((log: { phase: string }) => log.phase)).toEqual(phases);
    expect(new Set(res.body.operation.logs.slice(0, phases.length).map((log: { message: string }) => log.message)).size).toBe(phases.length);
    expect(res.body.operation.logs.slice(phases.length).every((log: object) => !('phase' in log))).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/UNTRUSTED PRIVATE|untrusted-private-phase/);
  });
  it('does not coerce a string recovery flag into a permission to retry', async () => {
    await updater();
    payload = { current: build, updater: { configured: true, available: true }, rollback: { available: false }, operation: {
      id: 'f'.repeat(32), kind: 'upgrade', phase: 'failed', active: false, startedAt: build.builtAt, updatedAt: build.builtAt, targetVersion: build.version, recoveryRequired: 'false', logs: [],
    } };
    const res = await request(createApp()).get('/api/admin/updates').set('Authorization', auth()).expect(200);
    expect(res.body.updater.available).toBe(false);
    expect(res.body.operation).toBeUndefined();
  });
});

describe('updater command timeout budgets', () => {
  it.each([
    ['check', 65_000], ['status', 10_000], ['upgrade', 10_000], ['rollback', 10_000],
  ] as const)('uses the %s command budget (%i ms)', async (command, expectedTimeout) => {
    await updater();
    const client = await import('../src/updates/client');
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const body = command === 'status' ? undefined : command === 'check' ? {} : { version: build.version };
    const result = await client.callUpdater(command, body);
    expect(result.status.updater.available).toBe(true);
    expect(timer).toHaveBeenCalledWith(expect.any(Function), expectedTimeout);
    expect(client).toHaveProperty('updaterTimeoutMs', expect.any(Function));
    expect(client.updaterTimeoutMs(command)).toBe(expectedTimeout);
    expect(seen).toHaveLength(1);
  });
});
