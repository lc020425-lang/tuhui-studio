import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/middleware/auth', () => ({
  authMiddleware: (req: any, res: any, next: any) => {
    if (req.headers['x-test-role'] !== 'admin') return res.sendStatus(401);
    req.adminId = 'test-admin'; next();
  },
  userAuthMiddleware: (req: any, res: any, next: any) => {
    if (!req.headers['x-test-user']) return res.sendStatus(401);
    req.userId = req.headers['x-test-user'];
    req.userPermissions = { canUseWorkspace: req.headers['x-test-deny'] !== 'true' }; next();
  },
  requireUserPermission: () => (req: any, res: any, next: any) => req.userPermissions?.canUseWorkspace ? next() : res.sendStatus(403),
}));
import { createProductProjectService } from '../src/services/productProjects';
import { createProductProjectsRouter } from '../src/routes/productProjects';
const directory = process.env.PROJECT_INTEGRATION_DIR;

describe.skipIf(!directory)('project HTTP with real SQLite; authentication boundary mocked', () => {
  let db: any;
  let owner: string;
  let other: string;
  let id: string;
  let sku: string;
  let app: express.Express;
  beforeAll(async () => {
    const root = realpathSync(directory!);
    if (!root.startsWith('/tmp/drawing-schema-check-')) throw new Error('Refusing non-test directory');
    for (const name of ['client', 'platform-integration.db']) {
      if (realpathSync(path.join(root, name)) !== path.join(root, name)) throw new Error('Unsafe fixture path');
    }
    const require = createRequire(import.meta.url);
    const { PrismaClient } = require(path.join(root, 'client'));
    db = new PrismaClient({ datasources: { db: { url: `file:${root}/platform-integration.db` } } });
    const suffix = crypto.randomUUID();
    owner = (await db.user.create({ data: { username: `owner-${suffix}`, password: 'non-login-test-fixture' } })).id;
    other = (await db.user.create({ data: { username: `other-${suffix}`, password: 'non-login-test-fixture' } })).id;
    sku = `SKU-${suffix}`;
    app = express(); app.use(express.json());
    app.use('/projects', createProductProjectsRouter(createProductProjectService(db)));
    app.use((error: any, _req: any, res: any, _next: any) => res.status(error.statusCode || 500).json({ error: error.message }));
    const created = await request(app).post('/projects').set('x-test-user', owner).send({ sku, name: 'Private fixture', visibility: 'private', ownerId: other, createdById: other });
    expect(created.status).toBe(201); id = created.body.id;
  });
  afterAll(async () => { await db?.$disconnect(); });
  it('ignores forged ownership and serializes product rules', async () => {
    const r = await request(app).get(`/projects/${id}`).set('x-test-user', owner);
    expect(r.body).toMatchObject({ ownerId: owner, createdById: owner, productRules: {}, revision: 1 });
  });
  it('rejects anonymous reads and unauthorized creation', async () => {
    expect((await request(app).get('/projects')).status).toBe(401);
    expect((await request(app).post('/projects').set('x-test-user', other).set('x-test-deny', 'true').send({ sku: 'denied', name: 'Denied' })).status).toBe(403);
  });
  it('hides private records in both list and detail routes', async () => {
    expect((await request(app).get(`/projects/${id}`).set('x-test-user', other)).status).toBe(404);
    const list = await request(app).get('/projects?pageSize=1').set('x-test-user', other);
    expect(list.status).toBe(200); expect(list.body.items).toEqual([]); expect(list.body.hasMore).toBe(false);
  });
  it.each(['/projects/not-a-uuid', '/projects?page=0', '/projects?pageSize=101', '/projects?page=abc'])('validates URL parameters %s', async url => {
    expect((await request(app).get(url).set('x-test-user', owner)).status).toBe(400);
  });
  it('does not leak a private owner through duplicate SKU errors', async () => {
    const r = await request(app).post('/projects').set('x-test-user', other).send({ sku, name: 'Duplicate' });
    expect(r.status).toBe(409); expect(r.body.error).not.toContain(owner);
  });
  it('lets administrators edit private records and rejects stale updates', async () => {
    const edit = await request(app).put(`/projects/admin/${id}`).set('x-test-role', 'admin').send({ sku, name: 'Shared', visibility: 'internal', revision: 1 });
    expect(edit.status).toBe(200); expect(edit.body.revision).toBe(2);
    const stale = await request(app).put(`/projects/${id}`).set('x-test-user', owner).send({ sku, name: 'Stale', revision: 1 });
    expect(stale.status).toBe(409);
    expect((await request(app).get(`/projects/${id}`).set('x-test-user', other)).body.name).toBe('Shared');
    expect((await request(app).put(`/projects/${id}`).set('x-test-user', other).send({ sku, name: 'Forbidden', revision: 2 })).status).toBe(403);
  });
  it('rolls back a duplicate SKU update without bumping revision', async () => {
    const another = await request(app).post('/projects').set('x-test-user', owner).send({ sku: sku + '-second', name: 'Second' });
    expect(another.status).toBe(201);
    const failed = await request(app).put(`/projects/${another.body.id}`).set('x-test-user', owner).send({ sku, name: 'Conflict', revision: 1 });
    expect(failed.status).toBe(409);
    const saved = await db.productProject.findUnique({ where: { id: another.body.id } });
    expect(saved).toMatchObject({ sku: sku + '-second', name: 'Second', revision: 1 });
  });
  it('persists data after client disconnect and reconnect', async () => {
    await db.$disconnect();
    const saved = await db.productProject.findUnique({ where: { id } });
    expect(saved).toMatchObject({ sku, ownerId: owner });
  });
});
