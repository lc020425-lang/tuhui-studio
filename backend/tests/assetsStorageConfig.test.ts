import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./assetsFixture')).allocateAssetsFixture());
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import sharp from 'sharp';
import { createApp } from '../src/app';
import { prisma } from '../src/utils/prisma';
import { setUploadDirectory } from '../src/services/imageStorage';

// Match server.ts: app construction precedes reading/applying persisted settings.
const app = createApp();
const effectiveRoot = path.join(fixture.fixture, 'configured-uploads');
let memberToken: string;
let adminToken: string;
let png: Buffer;
beforeAll(async () => {
  const user = await prisma.user.create({ data: { username: 'storage-config-owner', password: 'fixture-only' } });
  memberToken = jwt.sign({ userId: user.id, tokenVersion: 0, tokenType: 'user' }, fixture.env.JWT_SECRET!, { expiresIn: '10m' });
  const admin = await prisma.user.create({ data: { username: 'storage-config-admin', password: 'fixture-only', roles: { create: { role: 'admin' } } } });
  adminToken = jwt.sign({ userId: admin.id, tokenType: 'user', tokenVersion: 0 }, fixture.env.JWT_SECRET!, { expiresIn: '10m' });
  png = await sharp({ create: { width: 9, height: 7, channels: 3, background: '#abc' } }).png().toBuffer();
  await prisma.siteConfig.create({ data: { key: 'upload_dir', value: effectiveRoot } });
  setUploadDirectory(effectiveRoot);
});
beforeEach(async () => {
  await prisma.siteConfig.upsert({ where: { key: 'upload_dir' }, create: { key: 'upload_dir', value: effectiveRoot }, update: { value: effectiveRoot } });
  setUploadDirectory(effectiveRoot);
});
afterAll(async () => { setUploadDirectory(null); await prisma.$disconnect(); });

describe('asset storage root through the real app', () => {
  it('resolves settings loaded after app construction and persists its root before storing content', async () => {
    const uploaded = await request(app).post('/api/assets').auth(memberToken, { type: 'bearer' })
      .field('name', 'Late configured root').attach('file', png, 'product.png');
    expect(uploaded.status).toBe(201);
    const version = await prisma.assetVersion.findUniqueOrThrow({ where: { id: uploaded.body.versions[0].id } });
    const original = path.join(effectiveRoot, 'assets', version.storageKey);
    expect(existsSync(original)).toBe(true);
    expect(readFileSync(original)).toEqual(png);
    expect(existsSync(path.join(fixture.uploads, 'assets', version.storageKey))).toBe(false);
    expect(await prisma.siteConfig.findUnique({ where: { key: 'asset_storage_root' } })).toMatchObject({ value: effectiveRoot });
    const downloaded = await request(app).get(uploaded.body.versions[0].contentPath).auth(memberToken, { type: 'bearer' });
    expect(downloaded.status).toBe(200);
    expect(downloaded.body).toEqual(png);
  });
});

describe('admin storage configuration cannot relocate pinned files', () => {
  async function upload() {
    const result = await request(app).post('/api/assets').auth(memberToken, { type: 'bearer' })
      .field('name', 'Retained location').attach('file', png, 'product.png');
    expect(result.status).toBe(201);
    return result.body.versions[0];
  }
  it('rejects a relocating generic settings batch before creating either directory or updating any setting', async () => {
    const version = await upload();
    const otherRoot = path.join(fixture.fixture, 'must-not-create-uploads');
    const videoRoot = path.join(fixture.fixture, 'must-not-create-videos');
    const result = await request(app).put('/api/admin/site-config').auth(adminToken, { type: 'bearer' })
      .send({ upload_dir: otherRoot, video_upload_dir: videoRoot, site_name: 'must-not-commit' });
    expect(result.status).toBe(409);
    expect(existsSync(otherRoot)).toBe(false);
    expect(existsSync(videoRoot)).toBe(false);
    expect(await prisma.siteConfig.findUnique({ where: { key: 'upload_dir' } })).toMatchObject({ value: effectiveRoot });
    expect(await prisma.siteConfig.findUnique({ where: { key: 'site_name' } })).toBeNull();
    expect(await prisma.siteConfig.findUnique({ where: { key: 'video_upload_dir' } })).toBeNull();
    const content = await request(app).get(version.contentPath).auth(memberToken, { type: 'bearer' });
    expect(content.status).toBe(200);
    expect(content.body).toEqual(png);
  });
  it('rejects clearing upload_dir when its environment fallback would relocate assets', async () => {
    await upload();
    const result = await request(app).put('/api/admin/site-config').auth(adminToken, { type: 'bearer' }).send({ upload_dir: '' });
    expect(result.status).toBe(409);
    expect(await prisma.siteConfig.findUnique({ where: { key: 'upload_dir' } })).toMatchObject({ value: effectiveRoot });
  });
  it.each(['asset_storage_root', 'asset_storage_coordination'])('never permits generic configuration to overwrite internal %s', async key => {
    await upload();
    const previous = await prisma.siteConfig.findUnique({ where: { key } });
    const result = await request(app).put('/api/admin/site-config').auth(adminToken, { type: 'bearer' })
      .send({ [key]: path.join(fixture.fixture, 'forged-pin') });
    expect(result.status).toBe(400);
    expect(await prisma.siteConfig.findUnique({ where: { key } })).toEqual(previous);
  });
  it('allows a same-root spelling and other settings without breaking old versions', async () => {
    const version = await upload();
    const result = await request(app).put('/api/admin/site-config').auth(adminToken, { type: 'bearer' })
      .send({ upload_dir: effectiveRoot + path.sep + '.', site_desc: 'Safe metadata change' });
    expect(result.status).toBe(200);
    expect(await prisma.siteConfig.findUnique({ where: { key: 'asset_storage_root' } })).toMatchObject({ value: effectiveRoot });
    const content = await request(app).get(version.contentPath).auth(memberToken, { type: 'bearer' });
    expect(content.status).toBe(200);
    expect(content.body).toEqual(png);
  });
});