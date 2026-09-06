import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./assetsFixture')).allocateAssetsFixture());
import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import sharp from 'sharp';
import { createApp } from '../src/app';
import { prisma } from '../src/utils/prisma';
import type { AssetDTO, AssetReferenceDTO } from '../src/assets/types';

// Deliberately use the real application, without mounting or mocking an asset
// router in the fixture. Main's route integration must satisfy this gate.
const app = createApp();
let ownerId: string;
let otherId: string;
let ownerToken: string;
let otherToken: string;
let original: Buffer;
beforeAll(async () => {
  ownerId = (await prisma.user.create({ data: { username: 'assets-app-owner', password: 'not-a-login' } })).id;
  otherId = (await prisma.user.create({ data: { username: 'assets-app-other', password: 'not-a-login' } })).id;
  const token = (userId: string) => jwt.sign({ userId, tokenType: 'user', tokenVersion: 0 }, fixture.env.JWT_SECRET!, { expiresIn: '10m' });
  ownerToken = token(ownerId); otherToken = token(otherId);
  original = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#aaccee' } }).png().toBuffer();
});
afterAll(async () => { await prisma.$disconnect(); });

describe('real application formal-asset acceptance gate', () => {
  it('has a protected /api/assets route instead of falling through to API-not-found', async () => {
    expect((await request(app).get('/api/assets')).status).toBe(401);
    const member = await request(app).get('/api/assets').auth(ownerToken, { type: 'bearer' });
    expect(member.status).toBe(200);
    expect(member.body).toMatchObject({ items: [], page: 1, pageSize: 20, hasMore: false });
  });

  it('uploads, searches, downloads, versions, snapshots and protects references through the actual app', async () => {
    const uploaded = await request(app).post('/api/assets').auth(ownerToken, { type: 'bearer' })
      .field('name', 'App acceptance product').field('description', 'original immutable facts')
      .attach('file', original, { filename: 'product.png', contentType: 'image/png' });
    expect(uploaded.status).toBe(201);
    const asset: AssetDTO = uploaded.body;
    expect(asset).toMatchObject({ name: 'App acceptance product', ownerId, createdById: ownerId, visibility: 'private' });
    const version = asset.versions[0];
    const readback = new PrismaClient({ datasources: { db: { url: fixture.databaseUrl } } });
    try {
      const persisted = await readback.assetVersion.findUniqueOrThrow({ where: { id: version.id } });
      expect(persisted).toMatchObject({ assetId: asset.id, bytes: original.length, width: 16, height: 12 });
      // Even a known storage key must not become an alternate public content URL.
      expect((await request(app).get(`/uploads/assets/${persisted.storageKey}`)).status).toBe(404);
    } finally { await readback.$disconnect(); }

    const found = await request(app).get('/api/assets').query({ search: '  App acceptance  ', pageSize: 1 }).auth(ownerToken, { type: 'bearer' });
    expect(found.status).toBe(200); expect(found.body.items.map((item: AssetDTO) => item.id)).toEqual([asset.id]);
    const hidden = await request(app).get('/api/assets').query({ search: 'App acceptance' }).auth(otherToken, { type: 'bearer' });
    expect(hidden.status).toBe(200); expect(hidden.body.items).toEqual([]);
    expect((await request(app).get(`/api/assets/${asset.id}`).auth(otherToken, { type: 'bearer' })).status).toBe(404);
    expect((await request(app).get(version.contentPath)).status).toBe(401);
    expect((await request(app).get(version.contentPath).auth(otherToken, { type: 'bearer' })).status).toBe(404);
    const download = await request(app).get(version.contentPath).auth(ownerToken, { type: 'bearer' });
    expect(download.status).toBe(200); expect(download.body).toEqual(original);
    expect(download.headers['cache-control']).toContain('no-store');
    expect((await request(app).get(version.previewPath).auth(ownerToken, { type: 'bearer' })).status).toBe(200);

    const renamed = await request(app).patch(`/api/assets/${asset.id}`).auth(ownerToken, { type: 'bearer' }).send({ name: 'Renamed through app' });
    expect(renamed.status).toBe(200); expect(renamed.body.id).toBe(asset.id);
    const appended = await request(app).post(`/api/assets/${asset.id}/versions`).auth(ownerToken, { type: 'bearer' }).attach('file', original, 'another.png');
    expect(appended.status).toBe(201); expect(appended.body.versions).toHaveLength(2);
    expect(appended.body.versions.map((row: { id: string }) => row.id)).toContain(version.id);
    const reference = await request(app).post('/api/assets/references').auth(ownerToken, { type: 'bearer' }).send({ assetVersionId: version.id, role: 'product-subject', description: 'Only preserve the printed label' });
    expect(reference.status).toBe(201);
    const usage: AssetReferenceDTO = reference.body;
    expect(usage).toMatchObject({ assetVersionId: version.id, role: 'product-subject', description: 'Only preserve the printed label', snapshot: { name: 'Renamed through app', description: 'original immutable facts' } });
    expect((await request(app).delete(`/api/assets/${asset.id}`).auth(ownerToken, { type: 'bearer' })).status).toBe(409);
    const retained = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(retained.deletedAt).toBeNull();
  });
});
