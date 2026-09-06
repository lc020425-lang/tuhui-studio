import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const sandbox = await vi.hoisted(async () => (await import('./imageLifecycleFixture')).allocateImageFixture());
import express, { ErrorRequestHandler } from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { prisma } from '../src/utils/prisma';
import { galleryRouter } from '../src/routes/gallery';
import { fixtureImage, initializeImageFixture, resetImageFixture } from './imageLifecycleFixture';

const app = express();
app.use(express.json());
app.use('/gallery', galleryRouter);
const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  const status = error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
  res.status(status).json({ error: error instanceof Error ? error.message : 'Test request failed' });
};
app.use(errors);
let owner: string;
let other: string;
let token: string;
function get(url: string) { return request(app).get(url).auth(token, { type: 'bearer' }); }

beforeAll(async () => initializeImageFixture(prisma, sandbox.databaseUrl));
beforeEach(async () => {
  await resetImageFixture(prisma);
  owner = (await prisma.user.create({ data: { username: 'gallery-owner', password: 'not-a-login-password' } })).id;
  other = (await prisma.user.create({ data: { username: 'gallery-other', password: 'not-a-login-password' } })).id;
  token = jwt.sign({ userId: owner, tokenVersion: 0, tokenType: 'user' }, process.env.JWT_SECRET!, { expiresIn: '5m' });
});
afterAll(async () => { await prisma.$disconnect(); });

describe('gallery privacy through real user authentication and SQLite', () => {
  it('filters private rows before pagination and counts, retaining own-private and public rows', async () => {
    const mine = await fixtureImage(prisma, sandbox.uploads, owner, { isPublic: false, accessToken: 'own-token' });
    const shared = await fixtureImage(prisma, sandbox.uploads, other, { isPublic: true });
    const secret = await fixtureImage(prisma, sandbox.uploads, other, { isPublic: false, accessToken: 'other-secret-token', createdAt: new Date() });
    const first = await get('/gallery?limit=1');
    expect(first.status).toBe(200);
    expect(first.body.total).toBe(2);
    expect(first.body.items).toHaveLength(1);
    expect(first.body.items[0].id).not.toBe(secret.id);
    const next = await get(`/gallery?limit=1&cursor=${first.body.nextCursor}`);
    expect(new Set([first.body.items[0].id, next.body.items[0].id])).toEqual(new Set([mine.id, shared.id]));
    expect(JSON.stringify([first.body, next.body])).not.toContain('other-secret-token');
  });

  it('does not reveal private matches through search, favorite, mine, or tag-filtered counts', async () => {
    const secret = await fixtureImage(prisma, sandbox.uploads, other, { isPublic: false, accessToken: 'private-filter-token', prompt: 'private-needle', tags: 'private-needle' });
    await prisma.galleryFavorite.create({ data: { imageId: secret.id, visitorId: owner } });
    for (const query of ['search=private-needle', 'favorite=true', 'mine=true', 'tag=private-needle']) {
      const response = await get(`/gallery?${query}`);
      expect(response.status).toBe(200);
      expect(response.body.total).toBe(0);
      expect(response.body.items).toEqual([]);
    }
  });

  it('hides private detail and favorite writes without disclosing whether the image exists', async () => {
    const secret = await fixtureImage(prisma, sandbox.uploads, other, { isPublic: false, accessToken: 'private-detail-token' });
    expect((await get(`/gallery/${secret.id}`)).status).toBe(404);
    expect((await request(app).patch(`/gallery/${secret.id}/favorite`).auth(token, { type: 'bearer' })).status).toBe(404);
    expect(await prisma.galleryFavorite.count()).toBe(0);
  });

  it('redacts hidden covers, images and counts from mixed groups and omits private-only groups', async () => {
    const secret = await fixtureImage(prisma, sandbox.uploads, other, { isPublic: false, accessToken: 'private-group-token' });
    const shared = await fixtureImage(prisma, sandbox.uploads, other);
    const group = await prisma.galleryGroup.create({ data: { userId: other, name: 'Mixed', coverImageId: secret.id } });
    await prisma.generatedImage.updateMany({ where: { id: { in: [secret.id, shared.id] } }, data: { galleryGroupId: group.id, lifecycle: 'kept' } });
    const hidden = await fixtureImage(prisma, sandbox.uploads, other, { isPublic: false });
    const privateGroup = await prisma.galleryGroup.create({ data: { userId: other, name: 'Hidden', coverImageId: hidden.id } });
    await prisma.generatedImage.update({ where: { id: hidden.id }, data: { galleryGroupId: privateGroup.id } });
    const response = await get('/gallery/groups');
    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(1);
    expect(response.body[0]).toMatchObject({ id: group.id, imageCount: 1, coverImageId: shared.id, cover: { id: shared.id } });
    expect(response.body[0].images.map((image: { id: string }) => image.id)).toEqual([shared.id]);
    expect(JSON.stringify(response.body)).not.toContain(secret.id);
    expect(JSON.stringify(response.body)).not.toContain('private-group-token');
  });

  it('allows the owner to read private images but hides tombstones and ownerless private history', async () => {
    const mine = await fixtureImage(prisma, sandbox.uploads, owner, { isPublic: false, accessToken: 'my-private-token' });
    expect((await get(`/gallery/${mine.id}`)).body.imageUrl).toContain('access_token=my-private-token');
    const discarded = await fixtureImage(prisma, sandbox.uploads, owner, { lifecycle: 'discarded' });
    expect((await get(`/gallery/${discarded.id}`)).status).toBe(404);
    const historical = await fixtureImage(prisma, sandbox.uploads, null, { isPublic: false });
    expect((await get(`/gallery/${historical.id}`)).status).toBe(404);
  });

  it('uses real session validation, not test-role headers', async () => {
    expect((await request(app).get('/gallery').set('x-test-role', 'admin')).status).toBe(401);
    await prisma.user.update({ where: { id: owner }, data: { isActive: false } });
    expect((await get('/gallery')).status).toBe(401);
    await prisma.user.update({ where: { id: owner }, data: { isActive: true, tokenVersion: 1 } });
    expect((await get('/gallery')).status).toBe(401);
  });

  it('does not use an inaccessible image as a pagination cursor', async () => {
    await fixtureImage(prisma, sandbox.uploads, owner);
    const secret = await fixtureImage(prisma, sandbox.uploads, other, { isPublic: false });
    const response = await get(`/gallery?limit=1&cursor=${secret.id}`);
    expect(response.status).toBe(404);
    const nonexistent = await get('/gallery?limit=1&cursor=00000000-0000-4000-8000-000000000000');
    expect(nonexistent.status).toBe(404);
    expect(response.body).toEqual(nonexistent.body);
  });});
