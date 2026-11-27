import request from 'supertest';
import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  user: vi.fn(), admin: vi.fn(), site: vi.fn(), skills: vi.fn(), health: vi.fn(),
}));
vi.mock('../src/utils/prisma', () => ({ prisma: {
  user: { findUnique: mocks.user }, admin: { findUnique: mocks.admin },
  siteConfig: { findMany: mocks.site },
} }));
vi.mock('../src/services/runtimeStatus', () => ({ getHealthStatus: mocks.health, getRuntimeStatus: mocks.health }));
vi.mock('../src/services/agentSkills', async original => ({
  ...(await original() as Record<string, unknown>), listAgentSkills: mocks.skills,
}));

import { createApp } from '../src/app';
import { backendModules } from '../src/modules';
import { getJwtSecret } from '../src/config/environment';
import { beginMaintenance } from '../src/services/maintenance';

const app = createApp();
const token = (role: 'user' | 'admin') => jwt.sign(role === 'user'
  ? { userId: 'fixture-user', tokenType: 'user', tokenVersion: 1 }
  : { adminId: 'fixture-admin', tokenVersion: 1 }, getJwtSecret());
const largePaths = [
  '/api/generate',
  '/api/videos/images',
  '/api/videos/source-video',
  '/api/prompt/img2img',
  '/api/prompt/product-understanding',
  '/api/prompt/product-suite',
  '/api/admin/product-suite-presets',
  '/api/admin/skills',
  '/api/model-design/assets',
  '/api/gemini-studio/references',
  '/api/gemini-studio/sessions',
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockResolvedValue({ id: 'fixture-user', username: 'fixture', tokenVersion: 1, isActive: true, canUseWorkspace: true });
  mocks.admin.mockResolvedValue({ id: 'fixture-admin', username: 'fixture', tokenVersion: 1 });
  mocks.site.mockResolvedValue([{ key: 'site_name', value: 'Fixture site' }]);
  mocks.skills.mockResolvedValue([]);
  mocks.health.mockResolvedValue({ degraded: false, database: 'ok', redis: 'ok', worker: 'ok' });
});

describe('application composition with real module routers', () => {
  it('preserves every ordinary mount and its historical order', () => {
    expect(backendModules.modules.flatMap(module => module.mounts.map(mount => mount.path))).toEqual([
      '/api/auth', '/api/user-auth', '/api/generate', '/api/videos', '/api/tasks', '/api/gallery',
      '/api/admin', '/api/config', '/api/network', '/api/prompt', '/api/prompt-library', '/api/platforms',
      '/api/suite-packs', '/api/feedback', '/api/agent', '/api/companion', '/api/skills', '/api/admin/skills',
      '/api/model-design', '/api/gemini-studio',
    ]);
    expect(backendModules.modules.flatMap(module => module.bodyPolicies).sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: '/api/admin/product-suite-presets', session: 'admin', jsonLimit: '32mb' },
      { path: '/api/admin/skills', session: 'admin', jsonLimit: '4mb' },
      { path: '/api/gemini-studio/references', session: 'user', jsonLimit: '16mb' },
      { path: '/api/gemini-studio/sessions', session: 'user', jsonLimit: '32mb' },
      { path: '/api/generate', session: 'user', jsonLimit: '24mb' },
      { path: '/api/model-design/assets', session: 'user', jsonLimit: '24mb' },
      { path: '/api/prompt/img2img', session: 'user', jsonLimit: '16mb' },
      { path: '/api/prompt/product-suite', session: 'user', jsonLimit: '40mb' },
      { path: '/api/prompt/product-understanding', session: 'user', jsonLimit: '16mb' },
      { path: '/api/videos/images', session: 'user', jsonLimit: '8mb' },
      { path: '/api/videos/source-video', session: 'user', jsonLimit: '40mb' },
    ]);
  });

  it.each(largePaths)('authenticates %s before parsing malformed JSON', async path => {
    expect((await request(app).post(path).type('json').send('{broken')).status).toBe(401);
    expect(mocks.user).not.toHaveBeenCalled();
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it('keeps public site configuration separate from administrator configuration', async () => {
    const response = await request(app).get('/api/config/site');
    expect(response.status).toBe(200);
    expect(response.body.site_name).toBe('Fixture site');
    expect((await request(app).get('/api/config/admin')).status).toBe(401);
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it('does not let a user credential enter admin/skills through the parent admin mount', async () => {
    expect((await request(app).get('/api/admin/skills').set('Authorization', 'Bearer ' + token('user'))).status).toBe(401);
    expect(mocks.skills).not.toHaveBeenCalled();
  });

  it('passes an administrator through the reviewed parent/child mounts without shadowing skills', async () => {
    const response = await request(app).get('/api/admin/skills').set('Authorization', 'Bearer ' + token('admin'));
    expect(response.status).toBe(200);
    expect(response.body.skills).toEqual([]);
    expect(mocks.skills).toHaveBeenCalledOnce();
    expect(mocks.admin).toHaveBeenCalledOnce();
  });

  it('retains user permissions on skills independently of session authentication', async () => {
    mocks.user.mockResolvedValue({ id: 'fixture-user', username: 'fixture', tokenVersion: 1, isActive: true, canUseWorkspace: false });
    expect((await request(app).get('/api/skills').set('Authorization', 'Bearer ' + token('user'))).status).toBe(403);
    expect(mocks.skills).not.toHaveBeenCalled();
  });

  it('keeps larger bodies scoped and strict without swallowing API 404s', async () => {
    const payload = 'x'.repeat(70 * 1024);
    expect((await request(app).post('/api/unregistered').send({ payload })).status).toBe(413);
    // Real skills validation rejects the shape, not the otherwise-over-global-size body.
    expect((await request(app).post('/api/admin/skills').set('Authorization', 'Bearer ' + token('admin')).send({ payload })).status).toBe(400);
    // Product understanding accepts >64KB JSON payloads once authenticated (validation runs instead of 413).
    expect((await request(app).post('/api/prompt/product-understanding').set('Authorization', 'Bearer ' + token('user')).send({
      requirement: '测试大图请求体上限',
      productImage: payload,
    })).status).toBe(400);
    const missing = await request(app).get('/api/unregistered');
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'Not found' });
  });

  it('keeps authenticated recovery before maintenance and ordinary modules behind it', async () => {
    // This test is last: maintenance is intentionally a one-way process state.
    beginMaintenance();
    expect((await request(app).get('/api/config/site')).status).toBe(503);
    expect(mocks.site).not.toHaveBeenCalled();
    expect((await request(app).get('/api/admin/updates')).status).toBe(401);
    expect((await request(app).get('/api/internal/update/status')).status).toBe(403);
    expect((await request(app).get('/api/maintenance-status')).body.enabled).toBe(true);
    expect((await request(app).get('/api/health')).status).toBe(200);
    expect((await request(app).get('/api/health').set('X-Forwarded-For', '198.51.100.23')).status).toBe(401);
  });
});
