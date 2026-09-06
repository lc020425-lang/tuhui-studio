import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
vi.hoisted(async () => { const { allocateDatabaseFixture } = await import('./databaseFixture'); allocateDatabaseFixture(); });
import { prisma } from '../src/utils/prisma';
import { createApp } from '../src/app';
const app = createApp();
describe('canonical identity never merges same-name legacy accounts', () => {
  beforeAll(async () => {
    await prisma.admin.create({ data: { username: 'collision', password: await bcrypt.hash('legacy-admin-test-password', 4) } });
    await prisma.user.create({ data: { username: 'collision', password: await bcrypt.hash('ordinary-member-test-password', 4) } });
  });
  afterAll(() => prisma.$disconnect());
  it('ordinary user password cannot obtain administrator authority or overwrite legacy password', async () => {
    const before = await prisma.admin.findUniqueOrThrow({ where: { username: 'collision' } });
    const res = await request(app).post('/api/user-auth/login').send({ username: 'collision', password: 'ordinary-member-test-password' });
    expect(res.status).toBe(200);
    expect(res.body.isAdmin).toBe(false);
    expect(res.body.adminToken).toBeUndefined();
    const after = await prisma.admin.findUniqueOrThrow({ where: { username: 'collision' } });
    expect(after.password).toBe(before.password);
    expect(after.tokenVersion).toBe(before.tokenVersion);
  });
  it('legacy admin password does not authenticate the unrelated ordinary member', async () => {
    const res = await request(app).post('/api/user-auth/login').send({ username: 'collision', password: 'legacy-admin-test-password' });
    expect(res.status).toBe(401);
  });
  it('does not reactivate a disabled same-name member at login', async () => {
    await prisma.user.update({where:{username:'collision'},data:{isActive:false}});
    const res = await request(app).post('/api/user-auth/login').send({ username:'collision', password:'ordinary-member-test-password' });
    expect(res.status).toBe(401);
    expect((await prisma.user.findUniqueOrThrow({where:{username:'collision'}})).isActive).toBe(false);
  });
});
