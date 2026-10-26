import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ user: vi.fn(), admin: vi.fn(), secret: 'status-auth-test-only-secret' }));
vi.mock('../src/utils/prisma', () => ({ prisma: { user: { findUnique: mocks.user }, admin: { findUnique: mocks.admin } } }));
vi.mock('../src/config/environment', () => ({ getJwtSecret: () => mocks.secret }));
import { requireSessionUnlessLoopback } from '../src/middleware/auth';
const app = express();
app.set('trust proxy', 'loopback');
app.get(['/api/health', '/api/runtime-status'], requireSessionUnlessLoopback, (_req, res) => res.json({ ok: true }));
beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue({ id: 'user', isActive: true, tokenVersion: 1 });
  mocks.admin.mockResolvedValue({ id: 'admin', tokenVersion: 1 });
});
for (const endpoint of ['/api/health', '/api/runtime-status']) describe(endpoint + ' status authentication', () => {
  it('allows a direct loopback healthcheck without a session', async () => {
    expect((await request(app).get(endpoint)).status).toBe(200);
    expect(mocks.user).not.toHaveBeenCalled();
    expect(mocks.admin).not.toHaveBeenCalled();
  });
  it.each([['X-Forwarded-For', '198.51.100.23'], ['Forwarded', 'for=198.51.100.23'], ['X-Forwarded-For', '']])('rejects a proxy request without a session (%s)', async (header, value) => {
    expect((await request(app).get(endpoint).set(header, value)).status).toBe(401);
  });
  it.each(['user', 'admin'])('accepts a forwarded request with a valid %s session', async type => {
    const claims = type === 'user' ? { userId: 'user', tokenType: 'user', tokenVersion: 1 } : { adminId: 'admin', tokenVersion: 1 };
    const token = jwt.sign(claims, mocks.secret);
    expect((await request(app).get(endpoint).set('X-Forwarded-For', '198.51.100.23').set('Authorization', 'Bearer ' + token)).status).toBe(200);
  });
  it('rejects an inactive account and a stale admin session through the proxy', async () => {
    mocks.user.mockResolvedValue({ id: 'user', isActive: false, tokenVersion: 1 });
    const user = jwt.sign({ userId: 'user', tokenType: 'user', tokenVersion: 1 }, mocks.secret);
    const admin = jwt.sign({ adminId: 'admin', tokenVersion: 0 }, mocks.secret);
    for (const token of [user, admin]) expect((await request(app).get(endpoint).set('Forwarded', 'for=198.51.100.23').set('Authorization', 'Bearer ' + token)).status).toBe(401);
  });
});
