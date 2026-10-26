import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/middleware/auth', () => ({
  authMiddleware: (req: any, res: any, next: any) => req.headers['x-test-role'] === 'admin' ? next() : res.sendStatus(401),
  userAuthMiddleware: (req: any, res: any, next: any) => req.headers['x-test-role'] === 'member' ? next() : res.sendStatus(401),
}));
import { createCommercePlatformsRouter } from '../src/routes/commercePlatforms';
import { createPlatformRepository } from '../src/services/platformRepository';

// Explicit opt-in: never import the application's production Prisma client.
// The caller prepares a disposable migrated database and generated client.
const directory = process.env.PROJECT_INTEGRATION_DIR;
describe.skipIf(!directory)('platform HTTP with real isolated SQLite persistence', () => {
  let db: any;
  afterAll(async () => { await db?.$disconnect(); });

  it('creates, edits, filters and rejects a stale HTTP save', async () => {
    const root = realpathSync(directory!);
    if (!root.startsWith('/tmp/drawing-schema-check-')) throw new Error('Refusing non-test directory');
    const database = path.join(root, 'platform-integration.db');
    if (realpathSync(database) !== database) throw new Error('Refusing linked database');
    const require = createRequire(import.meta.url);
    const { PrismaClient } = require(path.join(root, 'client'));
    db = new PrismaClient({ datasources: { db: { url: `file:${database}` } } });
    const app = express();
    app.use(express.json());
    app.use('/platforms', createCommercePlatformsRouter(createPlatformRepository(db)));
    app.use((error: any, _req: any, res: any, _next: any) => res.status(error.statusCode || 500).json({ error: error.message }));
    const name = `HTTP integration ${crypto.randomUUID()}`;
    const created = await request(app).post('/platforms/admin').set('x-test-role', 'admin').send({ name });
    expect(created.status).toBe(201);
    const { id, rulesVersion } = created.body;
    const edit = await request(app).put(`/platforms/admin/${id}`).set('x-test-role', 'admin').send({ name, rulesVersion, isActive: false });
    expect(edit.status).toBe(200);
    expect(edit.body.rulesVersion).toBe(rulesVersion + 1);
    const stale = await request(app).put(`/platforms/admin/${id}`).set('x-test-role', 'admin').send({ name: 'Must not overwrite', rulesVersion });
    expect(stale.status).toBe(409);
    const memberList = await request(app).get('/platforms').set('x-test-role', 'member');
    expect(memberList.body.items.some((item: any) => item.id === id)).toBe(false);
    const adminList = await request(app).get('/platforms/admin').set('x-test-role', 'admin');
    expect(adminList.body.items.find((item: any) => item.id === id)).toMatchObject({ name, isActive: false });
    const forbidden = await request(app).post('/platforms/admin').set('x-test-role', 'member').send({ name: 'Forbidden' });
    expect(forbidden.status).toBe(401);
  });
});
