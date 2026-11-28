import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/middleware/auth', () => ({
  authMiddleware: (req: express.Request, res: express.Response, next: express.NextFunction) => req.headers['x-test-role'] === 'admin' ? next() : res.status(401).json({ error: 'Unauthorized' }),
  userAuthMiddleware: (req: express.Request, res: express.Response, next: express.NextFunction) => req.headers['x-test-role'] === 'member' ? next() : res.status(401).json({ error: 'Unauthorized' }),
}));
import { createCommercePlatformsRouter, PlatformRecord } from '../src/routes/commercePlatforms';

const id = '11111111-1111-4111-8111-111111111111';
const record: PlatformRecord = { id, name: 'Platform A', description: '', rules: '{}', rulesVersion: 1, sortOrder: 0, isActive: true, createdAt: new Date(), updatedAt: new Date() };
const repository = { list: vi.fn(), create: vi.fn(), update: vi.fn() };
const app = express();
app.use(express.json());
app.use('/platforms', createCommercePlatformsRouter(repository));
app.use((error: Error & { statusCode?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.status(error.statusCode || 500).json({ error: error.message }));

beforeEach(() => {
  vi.resetAllMocks();
  repository.list.mockResolvedValue([record]);
  repository.create.mockResolvedValue(record);
  repository.update.mockResolvedValue({ ...record, rulesVersion: 2 });
});

describe('platform HTTP contract (isolated repository and authentication)', () => {
  it('denies anonymous reads', async () => {
    expect((await request(app).get('/platforms')).status).toBe(401);
    expect(repository.list).not.toHaveBeenCalled();
  });
  it('limits member list to active platforms and decodes rule objects', async () => {
    const response = await request(app).get('/platforms').set('x-test-role', 'member');
    expect(response.status).toBe(200);
    expect(repository.list).toHaveBeenCalledWith(true);
    expect(response.body.items[0].rules).toEqual({});
  });
  it('lets administrators list disabled platforms too', async () => {
    expect((await request(app).get('/platforms/admin').set('x-test-role', 'admin')).status).toBe(200);
    expect(repository.list).toHaveBeenCalledWith(false);
  });
  it('does not accept self-declared administrator fields', async () => {
    expect((await request(app).post('/platforms/admin').set('x-test-role', 'member').send({ name: 'A', adminId: 'forged' })).status).toBe(401);
    expect(repository.create).not.toHaveBeenCalled();
  });
  it('creates with safe defaults and ignores unknown ownership fields', async () => {
    const response = await request(app).post('/platforms/admin').set('x-test-role', 'admin').send({ name: '  A  ', ownerId: 'forged' });
    expect(response.status).toBe(201);
    expect(repository.create).toHaveBeenCalledWith({ name: 'A', description: '', rules: '{}', sortOrder: 0, isActive: true });
  });
  it.each([{ name: '' }, { name: 'A', isActive: 'false' }, { name: 'A', sortOrder: -1 }, { name: 'A', rules: [] }, { name: 'A', rules: { text: 'x'.repeat(20001) } }])('rejects malformed configuration', async body => {
    expect((await request(app).post('/platforms/admin').set('x-test-role', 'admin').send(body)).status).toBe(400);
    expect(repository.create).not.toHaveBeenCalled();
  });
  it('supports disabling through versioned full-form update', async () => {
    const response = await request(app).put(`/platforms/admin/${id}`).set('x-test-role', 'admin').send({ name: 'A', rulesVersion: 1, isActive: false });
    expect(response.status).toBe(200);
    expect(repository.update).toHaveBeenCalledWith(id, 1, expect.objectContaining({ isActive: false }));
  });
  it('rejects missing versions before touching persistence', async () => {
    expect((await request(app).put(`/platforms/admin/${id}`).set('x-test-role', 'admin').send({ name: 'A' })).status).toBe(400);
    expect(repository.update).not.toHaveBeenCalled();
  });
  it('reports optimistic update conflicts', async () => {
    repository.update.mockResolvedValue(null);
    expect((await request(app).put(`/platforms/admin/${id}`).set('x-test-role', 'admin').send({ name: 'A', rulesVersion: 1 })).status).toBe(409);
  });
  it('reports duplicate platform names without raw database errors', async () => {
    repository.create.mockRejectedValue({ code: 'P2002' });
    expect((await request(app).post('/platforms/admin').set('x-test-role', 'admin').send({ name: 'A' })).status).toBe(409);
  });
  it('does not expose hard deletion', async () => {
    expect((await request(app).delete(`/platforms/admin/${id}`).set('x-test-role', 'admin')).status).toBe(404);
  });
});
