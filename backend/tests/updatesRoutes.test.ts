import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ admin: vi.fn(), catalog: vi.fn(), fresh: vi.fn(), status: vi.fn(), call: vi.fn() }));
vi.mock('express-rate-limit', () => ({ default: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../src/utils/prisma', () => ({ prisma: { admin: { findUnique: mocks.admin } } }));
vi.mock('../src/services/buildInfo', () => ({ getBuildInfo: () => ({ version: '1.1.0', buildType: 'release' }), STABLE_VERSION: /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/ }));
vi.mock('../src/services/releaseCatalogue', () => ({ getReleaseCatalogue: mocks.catalog, readReleaseCatalogue: mocks.catalog, freshRelease: mocks.fresh,
  updateRepository: () => 'lc020425-lang/tuhui-studio', compareVersions: (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) }));
vi.mock('../src/services/updaterClient', () => ({ getUpdaterStatus: mocks.status, callUpdater: mocks.call }));
import { updatesRouter } from '../src/routes/updates';
import { errorHandler } from '../src/middleware/errorHandler';
import { getJwtSecret } from '../src/config/environment';
const app = express(); app.use(express.json({ limit: '8kb' })); app.use('/api/admin/updates', updatesRouter); app.use(errorHandler);
const auth = (payload: Record<string, unknown> = { adminId: 'admin-1', tokenVersion: 0 }) => `Bearer ${jwt.sign(payload, getJwtSecret())}`;
beforeEach(() => {
  vi.stubEnv('APP_EDITION', 'team'); vi.stubEnv('ADMIN_USERNAME', 'admin');
  vi.clearAllMocks(); mocks.admin.mockResolvedValue({ id: 'admin-1', username: 'admin', tokenVersion: 0 });
  mocks.catalog.mockResolvedValue({ state: 'ready', releases: [], latest: null }); mocks.fresh.mockResolvedValue({ compatible: true });
  mocks.status.mockResolvedValue({ available: true, rollback: { available: true, version: '1.0.1' }, recoveryRequired: false });
  mocks.call.mockResolvedValue({ operation: { id: 'operation-1', active: true, phase: 'queued' } });
});
afterEach(() => { vi.unstubAllEnvs(); });
describe('administrator version operation admission', () => {
  it('requires a live administrator identity rather than an ordinary user JWT', async () => {
    expect((await request(app).get('/api/admin/updates')).status).toBe(401);
    expect((await request(app).get('/api/admin/updates').set('Authorization', auth({ userId: 'user-1', tokenType: 'user', tokenVersion: 0 }))).status).toBe(401);
    mocks.admin.mockResolvedValue({ id: 'admin-1', tokenVersion: 1 });
    expect((await request(app).get('/api/admin/updates').set('Authorization', auth())).status).toBe(401);
    expect(mocks.catalog).not.toHaveBeenCalled();
  });
  it('returns only status to an authenticated administrator with no-store caching', async () => {
    const response = await request(app).get('/api/admin/updates').set('Authorization', auth());
    expect(response.status).toBe(200); expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.current.version).toBe('1.1.0');
  });
  it.each(['get', 'post'] as const)('personal edition keeps the old host journal visible but disables its %s status operations', async method => {
    vi.stubEnv('APP_EDITION', 'personal');
    mocks.status.mockResolvedValue({ protocol: 1, available: true,
      operation: { id: 'in-flight-operation', active: true, logs: [{ message: 'Waiting for health' }] },
      rollback: { available: true, version: '1.0.1' }, recoveryRequired: false });
    const response = await request(app)[method](`/api/admin/updates${method === 'post' ? '/check' : ''}`)
      .set('Authorization', auth()).send({});
    expect(response.status).toBe(200);
    expect(response.body.updater).toMatchObject({ available: false, reason: 'UPDATER_EDITION_GUARD_REQUIRED',
      operation: { id: 'in-flight-operation', active: true },
      rollback: { available: false, reason: 'UPDATER_EDITION_GUARD_REQUIRED' } });
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it.each(['upgrade', 'rollback'] as const)('personal edition refuses a direct %s request to an older host before accepting privileged work', async kind => {
    vi.stubEnv('APP_EDITION', 'personal');
    const response = await request(app).post(`/api/admin/updates/${kind}`).set('Authorization', auth())
      .send({ version: kind === 'upgrade' ? '1.2.0' : '1.0.1', expectedCurrentVersion: '1.1.0' });
    expect(response.status).toBe(503);
    expect(response.body.error).toBe('UPDATER_EDITION_GUARD_REQUIRED');
    expect(mocks.fresh).not.toHaveBeenCalled();
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it('does not treat an unrelated host capability as personal edition protection', async () => {
    vi.stubEnv('APP_EDITION', 'personal');
    mocks.status.mockResolvedValue({ protocol: 1, available: true, capabilities: ['some-future-feature'],
      rollback: { available: true, version: '1.0.1' }, recoveryRequired: false });
    const response = await request(app).post('/api/admin/updates/rollback').set('Authorization', auth())
      .send({ version: '1.0.1', expectedCurrentVersion: '1.1.0' });
    expect(response.status).toBe(503); expect(mocks.call).not.toHaveBeenCalled();
  });
  it.each(['upgrade', 'rollback'] as const)('personal edition can submit %s to an edition-aware host', async kind => {
    vi.stubEnv('APP_EDITION', 'personal');
    mocks.status.mockResolvedValue({ protocol: 1, available: true, capabilities: ['personal-edition-v1'],
      rollback: { available: true, version: '1.0.1' }, recoveryRequired: false });
    const version = kind === 'upgrade' ? '1.2.0' : '1.0.1';
    const response = await request(app).post(`/api/admin/updates/${kind}`).set('Authorization', auth())
      .send({ version, expectedCurrentVersion: '1.1.0' });
    expect(response.status).toBe(202);
    expect(mocks.call).toHaveBeenCalledWith('/operations', { kind, version, expectedCurrentVersion: '1.1.0', requiredCapability: 'personal-edition-v1' });
  });
  it('personal edition preserves connection errors when there is no host status to inspect', async () => {
    vi.stubEnv('APP_EDITION', 'personal');
    mocks.status.mockResolvedValue({ available: false, reason: '更新服务连接中断',
      rollback: { available: false }, recoveryRequired: false });
    const response = await request(app).get('/api/admin/updates').set('Authorization', auth());
    expect(response.status).toBe(200);
    expect(response.body.updater).toMatchObject({ available: false, reason: '更新服务连接中断' });
  });
  it('keeps legacy host status and rollback available for team edition', async () => {
    const response = await request(app).get('/api/admin/updates').set('Authorization', auth());
    expect(response.status).toBe(200);
    expect(response.body.updater).toMatchObject({ available: true, rollback: { available: true, version: '1.0.1' } });
    const accepted = await request(app).post('/api/admin/updates/rollback').set('Authorization', auth())
      .send({ version: '1.0.1', expectedCurrentVersion: '1.1.0' });
    expect(accepted.status).toBe(202);
  });
  it('force-check rejects client-provided repository/credentials', async () => {
    const response = await request(app).post('/api/admin/updates/check').set('Authorization', auth()).send({ token: 'client-value' });
    expect(response.status).toBe(400); expect(mocks.catalog).not.toHaveBeenCalled();
  });
  it('rejects stale browser version before invoking privileged work', async () => {
    const response = await request(app).post('/api/admin/updates/upgrade').set('Authorization', auth())
      .send({ version: '1.2.0', expectedCurrentVersion: '1.0.0' });
    expect(response.status).toBe(409); expect(mocks.call).not.toHaveBeenCalled();
  });
  it('rejects command/digest injection and extra privileged parameters', async () => {
    const response = await request(app).post('/api/admin/updates/upgrade').set('Authorization', auth())
      .send({ version: '1.2.0', expectedCurrentVersion: '1.1.0', image: 'attacker:latest' });
    expect(response.status).toBe(400); expect(mocks.call).not.toHaveBeenCalled();
  });
  it('requires a fresh compatible target and sends only validated operation identity', async () => {
    const response = await request(app).post('/api/admin/updates/upgrade').set('Authorization', auth())
      .send({ version: '1.2.0', expectedCurrentVersion: '1.1.0' });
    expect(response.status).toBe(202); expect(mocks.fresh).toHaveBeenCalledWith('1.2.0', expect.any(Object));
    expect(mocks.call).toHaveBeenCalledWith('/operations', { kind: 'upgrade', version: '1.2.0', expectedCurrentVersion: '1.1.0' });
  });
  it('does not submit new work while a durable operation is active', async () => {
    mocks.status.mockResolvedValue({ available: true, operation: { active: true } });
    const response = await request(app).post('/api/admin/updates/rollback').set('Authorization', auth())
      .send({ version: '1.0.1', expectedCurrentVersion: '1.1.0' });
    expect(response.status).toBe(409); expect(mocks.call).not.toHaveBeenCalled();
  });
  it('rejects a session revoked while an external release validation was in flight', async () => {
    mocks.fresh.mockImplementationOnce(async () => { mocks.admin.mockResolvedValue({ id: 'admin-1', tokenVersion: 1 }); return { compatible: true }; });
    const response = await request(app).post('/api/admin/updates/upgrade').set('Authorization', auth())
      .send({ version: '1.2.0', expectedCurrentVersion: '1.1.0' });
    expect(response.status).toBe(401); expect(mocks.call).not.toHaveBeenCalled();
  });
  it('does not offer arbitrary old GitHub versions as a verified local rollback', async () => {
    const response = await request(app).post('/api/admin/updates/rollback').set('Authorization', auth())
      .send({ version: '0.9.0', expectedCurrentVersion: '1.1.0' });
    expect(response.status).toBe(409); expect(mocks.call).not.toHaveBeenCalled();
  });
  it('rejects legacy simulated repo-start with 501 instead of fabricating a succeeded update', async () => {
    const response = await request(app).post('/api/admin/updates/repo-start').set('Authorization', auth())
      .send({ targetTag: 'v1.2.4' });
    expect(response.status).toBe(501);
    expect(response.body.error).toContain('宿主机更新服务');
  });
});
