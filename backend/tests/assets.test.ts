import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./assetsFixture')).allocateAssetsFixture());
import { PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import express, { ErrorRequestHandler } from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import { prisma } from '../src/utils/prisma';
import { assetFiles } from './assetsFixture';
import type { AssetDTO, AssetReferenceDTO } from '../src/assets/types';

let service: ReturnType<typeof import('../src/assets/service').createAssetService>;
let app: express.Express;
let owner: string;
let other: string;
let ownerToken: string;
let otherToken: string;
let png: Buffer;
const bearer = (token: string) => `Bearer ${token}`;
const tokenFor = (id: string) => jwt.sign({ userId: id, tokenType: 'user', tokenVersion: 0 }, fixture.env.JWT_SECRET!, { expiresIn: '1h' });
async function upload(token = ownerToken, fields: Record<string, string> = {}, data?: Buffer, mime = 'image/png', filename = 'product.png') {
  let call = request(app).post('/api/assets').set('Authorization', bearer(token)).field('name', fields.name || 'Product');
  for (const [name, value] of Object.entries(fields)) if (name !== 'name') call = call.field(name, value);
  return call.attach('file', data || png, { filename, contentType: mime });
}
async function create(fields: Record<string, string> = {}): Promise<AssetDTO> {
  const response = await upload(ownerToken, fields);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body;
}

beforeAll(async () => {
  // Dynamic imports ensure the RED run fails on the missing feature after real migrations run.
  const { createAssetService } = await import('../src/assets/service');
  const { createAssetsRouter } = await import('../src/routes/assets');
  service = createAssetService(prisma, { uploadDir: fixture.uploads });
  app = express();
  app.use('/api/assets', createAssetsRouter(service));
  const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    const status = error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Request failed' });
  };
  app.use(errors);
  owner = (await prisma.user.create({ data: { username: 'asset-owner', password: 'not-a-login' } })).id;
  other = (await prisma.user.create({ data: { username: 'asset-other', password: 'not-a-login' } })).id;
  ownerToken = tokenFor(owner); otherToken = tokenFor(other);
  png = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#00aabb' } }).png().toBuffer();
}, 60_000);
afterAll(async () => { await prisma.$disconnect(); });

describe('formal asset persistence and authenticated content', () => {
  it.each(['png', 'jpeg', 'webp'] as const)('keeps exact %s bytes, a small preview and stable IDs across a NEW Prisma client', async format => {
    const original = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#aabbcc' } }).toFormat(format).toBuffer();
    const response = await upload(ownerToken, { description: 'True product' }, original, `image/${format}`, '../../outside/hostile.' + format);
    expect(response.status).toBe(201);
    const asset: AssetDTO = response.body;
    expect(asset).toMatchObject({ name: 'Product', description: 'True product', visibility: 'private', ownerId: owner, createdById: owner });
    expect(asset.versions[0]).toMatchObject({ mime: `image/${format}`, width: 640, height: 480, bytes: original.length, checksum: createHash('sha256').update(original).digest('hex') });
    expect(JSON.stringify(asset)).not.toMatch(/storageKey|previewKey|accessToken|password|outside|hostile/);
    const db = new PrismaClient({ datasources: { db: { url: fixture.databaseUrl } } });
    try {
      const saved = await db.asset.findUniqueOrThrow({ where: { id: asset.id }, include: { versions: true } });
      expect(saved.versions[0].id).toBe(asset.versions[0].id);
      expect(readFileSync(path.join(fixture.uploads, 'assets', saved.versions[0].storageKey))).toEqual(original);
      const preview = await sharp(path.join(fixture.uploads, 'assets', saved.versions[0].previewKey)).metadata();
      expect(preview.width).toBeLessThanOrEqual(320); expect(preview.height).toBeLessThanOrEqual(320);
    } finally { await db.$disconnect(); }
    const content = asset.versions[0].contentPath;
    expect(content).toBe(`/api/assets/${asset.id}/versions/${asset.versions[0].id}/content`);
    expect((await request(app).get(content)).status).toBe(401);
    expect((await request(app).get(content).set('Authorization', bearer(otherToken))).status).toBe(404);
    const download = await request(app).get(content).set('Authorization', bearer(ownerToken));
    expect(download.status).toBe(200); expect(download.body).toEqual(original);
    expect(download.headers['cache-control']).toContain('no-store'); expect(download.headers['x-content-type-options']).toBe('nosniff');
    const preview = asset.versions[0].previewPath;
    expect((await request(app).get(preview)).status).toBe(401);
    expect((await request(app).get(preview).set('Authorization', bearer(otherToken))).status).toBe(404);
    expect((await request(app).get(preview).set('Authorization', bearer(ownerToken))).status).toBe(200);
  });

  it('uses real auth, live permissions, token versions, and never accepts admin or principal claims from clients', async () => {
    const asset = await create();
    expect((await request(app).get('/api/assets')).status).toBe(401);
    expect((await request(app).get(`/api/assets/${asset.id}?isAdmin=true&userId=${owner}`).set('Authorization', bearer(otherToken))).status).toBe(400);
    expect((await upload(otherToken, { ownerId: owner, isAdmin: 'true' })).status).toBe(400);
    expect((await request(app).patch(`/api/assets/${asset.id}`).set('Authorization', bearer(otherToken)).send({ name: 'stolen', isAdmin: true, userId: owner })).status).toBe(400);
    const fakeAdmin = jwt.sign({ adminId: owner, tokenVersion: 0 }, fixture.env.JWT_SECRET!);
    expect((await request(app).get('/api/assets').set('Authorization', bearer(fakeAdmin))).status).toBe(401);
    const user = await prisma.user.create({ data: { username: 'asset-permissions', password: 'not-login', canUseWorkspace: false, canUseGallery: false } });
    const auth = bearer(tokenFor(user.id));
    expect((await request(app).get('/api/assets').set('Authorization', auth)).status).toBe(403);
    await prisma.user.update({ where: { id: user.id }, data: { canUseGallery: true } });
    expect((await request(app).get('/api/assets').set('Authorization', auth)).status).toBe(200);
    await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
    expect((await request(app).get('/api/assets').set('Authorization', auth)).status).toBe(401);
    await prisma.user.update({ where: { id: user.id }, data: { isActive: true, tokenVersion: 1 } });
    expect((await request(app).get('/api/assets').set('Authorization', auth)).status).toBe(401);
  });

  it('filters asset AND parent visibility in SQLite before page slicing; platform selection grants nothing', async () => {
    const platform = await prisma.commercePlatform.create({ data: { name: 'asset-platform' } });
    const project = await prisma.productProject.create({ data: { sku: 'ASSET-SKU', name: 'Private parent', ownerId: owner, createdById: owner, visibility: 'private' } });
    const scheme = await prisma.creationScheme.create({ data: { name: 'Private scheme', projectId: project.id, platformId: platform.id, ownerId: owner, createdById: owner, visibility: 'private' } });
    const hidden = await create({ projectId: project.id, schemeId: scheme.id, visibility: 'internal' });
    const shared = await create({ visibility: 'internal' });
    // Insert a newer private row: post-pagination filtering would return an empty first page.
    await create();
    const list = await request(app).get('/api/assets?page=1&pageSize=1').set('Authorization', bearer(otherToken));
    expect(list.status).toBe(200); expect(list.body.items.map((item: AssetDTO) => item.id)).toEqual([shared.id]); expect(list.body.hasMore).toBe(false);
    expect((await request(app).get(`/api/assets/${hidden.id}`).set('Authorization', bearer(otherToken))).status).toBe(404);
    expect((await request(app).get(hidden.versions[0].contentPath).set('Authorization', bearer(otherToken))).status).toBe(404);
    expect((await request(app).get(`/api/assets?platformId=${platform.id}`).set('Authorization', bearer(otherToken))).status).toBe(400);
    await prisma.productProject.update({ where: { id: project.id }, data: { visibility: 'internal' } });
    expect((await request(app).get(`/api/assets/${hidden.id}`).set('Authorization', bearer(otherToken))).status).toBe(404);
    await prisma.creationScheme.update({ where: { id: scheme.id }, data: { visibility: 'inherit' } });
    expect((await request(app).get(`/api/assets/${hidden.id}`).set('Authorization', bearer(otherToken))).status).toBe(200);
    await prisma.productProject.update({ where: { id: project.id }, data: { visibility: 'private' } });
    await prisma.creationScheme.update({ where: { id: scheme.id }, data: { ownerId: other } });
    expect((await request(app).get(`/api/assets/${hidden.id}`).set('Authorization', bearer(otherToken))).status).toBe(404);
    expect((await upload(otherToken, { projectId: project.id })).status).toBe(404);
  });
});

describe('bounded upload and compensation', () => {
  it('rejects oversize, invalid/truncated formats, excessive pixels, multiple files and source URLs without leaking files', async () => {
    const before = assetFiles(fixture);
    const enormous = await sharp({ create: { width: 5000, height: 5000, channels: 3, background: '#fff' } }).png().toBuffer();
    expect((await upload(ownerToken, {}, Buffer.alloc(5 * 1024 * 1024 + 1))).status).toBe(413);
    for (const data of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), png.subarray(0, 40), Buffer.from('not an image')]) {
      expect((await upload(ownerToken, {}, data)).status).toBe(400);
    }
    expect((await upload(ownerToken, {}, enormous)).status).toBe(400);
    expect((await upload(ownerToken, {}, png, 'image/jpeg')).status).toBe(400);
    expect((await request(app).post('/api/assets').set('Authorization', bearer(ownerToken)).send({ name: 'URL', url: 'http://127.0.0.1/private', image: 'data:image/png;base64,YQ==' })).status).toBe(415);
    expect((await upload(ownerToken, { url: 'https://example.invalid/image', storageKey: '../../existing' })).status).toBe(400);
    expect((await request(app).post('/api/assets').set('Authorization', bearer(ownerToken)).field('name', 'two').attach('file', png, 'one.png').attach('file', png, 'two.png')).status).toBe(400);
    expect((await upload(ownerToken, { description: 'x'.repeat(5000) })).status).toBe(400);
    expect(assetFiles(fixture)).toEqual(before);
  });

  it('compensates a real DB insert failure without touching existing files', async () => {
    const existing = await create();
    const before = assetFiles(fixture);
    const bytes = before.map(file => readFileSync(file));
    await prisma.$executeRawUnsafe(`CREATE TRIGGER asset_test_fail BEFORE INSERT ON AssetVersion BEGIN SELECT RAISE(ABORT, 'test insert failure'); END`);
    try { expect((await upload()).status).toBe(500); }
    finally { await prisma.$executeRawUnsafe('DROP TRIGGER asset_test_fail'); }
    expect(assetFiles(fixture)).toEqual(before);
    expect(before.map(file => readFileSync(file))).toEqual(bytes);
    expect(await prisma.asset.count({ where: { id: existing.id } })).toBe(1);
  });
});

describe('immutable versions, usage snapshots and retirement', () => {
  it('renames metadata without changing IDs, appends versions, and snapshots per-use text without mutating shared description', async () => {
    const asset = await create({ description: 'Original facts' });
    const version = asset.versions[0];
    const refResponse = await request(app).post('/api/assets/references').set('Authorization', bearer(ownerToken)).send({ assetVersionId: version.id, role: 'product-subject', description: 'Only keep label' });
    expect(refResponse.status).toBe(201);
    const ref: AssetReferenceDTO = refResponse.body;
    const renamed = await request(app).patch(`/api/assets/${asset.id}`).set('Authorization', bearer(ownerToken)).send({ name: 'Renamed', description: 'New facts' });
    expect(renamed.status).toBe(200); expect(renamed.body.id).toBe(asset.id);
    const next = await request(app).post(`/api/assets/${asset.id}/versions`).set('Authorization', bearer(ownerToken)).attach('file', png, 'next.png');
    expect(next.status).toBe(201); expect(next.body.versions).toHaveLength(2);
    expect(next.body.versions.map((item: { id: string }) => item.id)).toContain(version.id);
    const resolved = await service.resolveReferences({ userId: owner }, [ref.id]);
    expect(resolved[0]).toMatchObject({ assetVersionId: version.id, role: 'product-subject', description: 'Only keep label', snapshot: { name: 'Product', description: 'Original facts', checksum: version.checksum } });
    expect((await service.get({ userId: owner }, asset.id)).description).toBe('New facts');
    expect((await request(app).delete(`/api/assets/${asset.id}`).set('Authorization', bearer(ownerToken))).status).toBe(409);
    expect(await prisma.assetVersion.count({ where: { assetId: asset.id } })).toBe(2);
    await expect(prisma.assetVersion.update({ where: { id: version.id }, data: { checksum: 'changed' } })).rejects.toThrow();
    await expect(prisma.assetReference.update({ where: { id: ref.id }, data: { description: 'changed' } })).rejects.toThrow();
  });

  it.each(['product-detail', 'scene-reference', 'edit-source'])('supports %s and rejects arbitrary IDs/roles', async role => {
    const asset = await create();
    const ok = await request(app).post('/api/assets/references').set('Authorization', bearer(ownerToken)).send({ assetVersionId: asset.versions[0].id, role, description: 'Use detail' });
    expect(ok.status).toBe(201);
    const bad = await request(app).post('/api/assets/references').set('Authorization', bearer(ownerToken)).send({ assetVersionId: asset.id, role, description: 'not a version' });
    expect(bad.status).toBe(404);
    expect((await request(app).post('/api/assets/references').set('Authorization', bearer(ownerToken)).send({ assetVersionId: asset.versions[0].id, role: 'unknown' })).status).toBe(400);
  });

  it('rechecks visibility at execution and denies other creators references', async () => {
    const asset = await create({ visibility: 'internal' });
    const response = await request(app).post('/api/assets/references').set('Authorization', bearer(otherToken)).send({ assetVersionId: asset.versions[0].id, role: 'scene-reference', description: 'Scene' });
    expect(response.status).toBe(201);
    await expect(service.resolveReferences({ userId: owner }, [response.body.id])).rejects.toMatchObject({ statusCode: 404 });
    await service.update({ userId: owner }, asset.id, { visibility: 'private' });
    await expect(service.resolveReferences({ userId: other }, [response.body.id])).rejects.toMatchObject({ statusCode: 404 });
    expect((await request(app).post('/api/assets/references').set('Authorization', bearer(otherToken)).send({ assetVersionId: asset.versions[0].id, role: 'product-subject' })).status).toBe(404);
  });

  it('soft deletes unreferenced assets, retains history/files and rejects later use, append, download and detail', async () => {
    const asset = await create();
    const files = assetFiles(fixture);
    expect((await request(app).delete(`/api/assets/${asset.id}`).set('Authorization', bearer(otherToken))).status).toBe(404);
    expect((await request(app).delete(`/api/assets/${asset.id}`).set('Authorization', bearer(ownerToken))).status).toBe(204);
    expect((await request(app).get(`/api/assets/${asset.id}`).set('Authorization', bearer(ownerToken))).status).toBe(404);
    expect((await request(app).get(asset.versions[0].contentPath).set('Authorization', bearer(ownerToken))).status).toBe(404);
    expect((await request(app).post(`/api/assets/${asset.id}/versions`).set('Authorization', bearer(ownerToken)).attach('file', png, 'next.png')).status).toBe(404);
    expect((await request(app).post('/api/assets/references').set('Authorization', bearer(ownerToken)).send({ assetVersionId: asset.versions[0].id, role: 'edit-source' })).status).toBe(404);
    expect(assetFiles(fixture)).toEqual(files);
    const saved = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id }, include: { versions: true } });
    expect(saved.deletedAt).toBeInstanceOf(Date); expect(saved.versions).toHaveLength(1);
  });
});

describe('additional upload, scope and history boundaries', () => {
  it('accepts exactly 5 MiB without accepting one extra byte', async () => {
    const exact = Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024 - png.length)]);
    const result = await upload(ownerToken, {}, exact);
    expect(result.status).toBe(201);
    expect(result.body.versions[0].bytes).toBe(5 * 1024 * 1024);
    expect((await upload(ownerToken, {}, Buffer.concat([exact, Buffer.from([0])]))).status).toBe(413);
  });

  it('rejects malformed envelopes, duplicate fields, empty files, wrong field names and bad identifiers without writes', async () => {
    const before = assetFiles(fixture);
    const auth = bearer(ownerToken);
    expect((await request(app).post('/api/assets').set('Authorization', auth).set('Content-Type', 'multipart/form-data; boundary=broken').send('--broken\r\nContent-Disposition: form-data; name="file"; filename="x.png"\r\nContent-Type: image/png\r\n\r\nunterminated')).status).toBe(400);
    expect((await request(app).post('/api/assets').set('Authorization', auth).field('name', 'one').field('name', 'two').attach('file', png, 'x.png')).status).toBe(400);
    expect((await request(app).post('/api/assets').set('Authorization', auth).field('name', 'empty').attach('file', Buffer.alloc(0), 'x.png')).status).toBe(400);
    expect((await request(app).post('/api/assets').set('Authorization', auth).field('name', 'wrong').attach('url', png, 'x.png')).status).toBe(400);
    for (const url of ['/api/assets/no-id', '/api/assets?page=0', '/api/assets?page[]=1', '/api/assets?pageSize=101', '/api/assets?page=1&page=2']) {
      expect((await request(app).get(url).set('Authorization', auth)).status).toBe(400);
    }
    expect(assetFiles(fixture)).toEqual(before);
  });

  it('validates project/scheme association, freezes scope, and rechecks archived source/target and revoked principals at execution', async () => {
    const platform = await prisma.commercePlatform.create({ data: { name: 'scope-platform' } });
    const project = await prisma.productProject.create({ data: { sku: 'scope-sku', name: 'Source', visibility: 'internal', ownerId: owner, createdById: owner } });
    const second = await prisma.productProject.create({ data: { sku: 'scope-other', name: 'Other', ownerId: owner, createdById: owner } });
    const scheme = await prisma.creationScheme.create({ data: { name: 'Target', projectId: project.id, platformId: platform.id, ownerId: owner, createdById: owner, visibility: 'inherit' } });
    const before = assetFiles(fixture);
    expect((await upload(ownerToken, { projectId: second.id, schemeId: scheme.id })).status).toBe(400);
    expect(assetFiles(fixture)).toEqual(before);
    const asset = await create({ schemeId: scheme.id, visibility: 'internal' });
    expect(asset.projectId).toBe(project.id);
    expect((await request(app).patch(`/api/assets/${asset.id}`).set('Authorization', bearer(ownerToken)).send({ projectId: second.id })).status).toBe(400);
    const ref = await service.createReference({ userId: owner }, { assetVersionId: asset.versions[0].id, schemeId: scheme.id, role: 'edit-source' });
    expect((await service.resolveReferences({ userId: owner }, [ref.id]))[0].assetVersionId).toBe(asset.versions[0].id);
    await prisma.creationScheme.update({ where: { id: scheme.id }, data: { ownerId: other } });
    await expect(service.resolveReferences({ userId: owner }, [ref.id])).rejects.toMatchObject({ statusCode: 404 });
    await prisma.creationScheme.update({ where: { id: scheme.id }, data: { ownerId: owner } });
    await prisma.creationScheme.update({ where: { id: scheme.id }, data: { archivedAt: new Date() } });
    await expect(service.resolveReferences({ userId: owner }, [ref.id])).rejects.toMatchObject({ statusCode: 404 });
    await prisma.creationScheme.update({ where: { id: scheme.id }, data: { archivedAt: null } });
    await prisma.productProject.update({ where: { id: project.id }, data: { archivedAt: new Date() } });
    await expect(service.resolveReferences({ userId: owner }, [ref.id])).rejects.toMatchObject({ statusCode: 404 });
    await prisma.productProject.update({ where: { id: project.id }, data: { archivedAt: null } });
    await prisma.user.update({ where: { id: owner }, data: { isActive: false } });
    try { await expect(service.resolveReferences({ userId: owner }, [ref.id])).rejects.toMatchObject({ statusCode: 401 }); }
    finally { await prisma.user.update({ where: { id: owner }, data: { isActive: true } }); }
  });

  it('keeps append/metadata/recycle owner-only even when the asset is internal', async () => {
    const asset = await create({ visibility: 'internal' });
    const auth = bearer(otherToken);
    expect((await request(app).patch(`/api/assets/${asset.id}`).set('Authorization', auth).send({ name: 'Not mine' })).status).toBe(403);
    expect((await request(app).delete(`/api/assets/${asset.id}`).set('Authorization', auth)).status).toBe(403);
    const before = assetFiles(fixture);
    expect((await request(app).post(`/api/assets/${asset.id}/versions`).set('Authorization', auth).attach('file', png, 'x.png')).status).toBe(403);
    expect(assetFiles(fixture)).toEqual(before);
  });

  it('protects referenced assets and all history at the database boundary, including references attempted after deletion', async () => {
    const asset = await create();
    const ref = await service.createReference({ userId: owner }, { assetVersionId: asset.versions[0].id, role: 'product-detail' });
    await expect(prisma.asset.update({ where: { id: asset.id }, data: { deletedAt: new Date() } })).rejects.toThrow();
    await expect(prisma.assetReference.delete({ where: { id: ref.id } })).rejects.toThrow();
    await expect(prisma.assetVersion.delete({ where: { id: asset.versions[0].id } })).rejects.toThrow();
    const retired = await create();
    await service.recycle({ userId: owner }, retired.id);
    await expect(prisma.assetReference.create({ data: { assetVersionId: retired.versions[0].id, role: 'edit-source', assetName: 'Retired', assetDescription: '', assetOwnerId: owner, createdById: owner } })).rejects.toThrow();
  });
});

describe('asset search contract through real member HTTP', () => {
  it('does not expose private-only name or description matches to another member', async () => {
    const nameMatch = await create({ name: 'private-search-only product' });
    const descriptionMatch = await create({ name: 'Unrelated label', description: 'private-search-only facts' });
    const otherResponse = await request(app).get('/api/assets').query({ search: 'private-search-only', pageSize: 1 }).set('Authorization', bearer(otherToken));
    expect(otherResponse.status).toBe(200);
    expect(otherResponse.body).toMatchObject({ items: [], hasMore: false });
    const ownerResponse = await request(app).get('/api/assets').query({ search: 'private-search-only' }).set('Authorization', bearer(ownerToken));
    expect(ownerResponse.status).toBe(200);
    expect(ownerResponse.body.items.map((item: AssetDTO) => item.id).sort()).toEqual([nameMatch.id, descriptionMatch.id].sort());
  });

  it('combines search, privacy and pagination in the database, not after taking a page', async () => {
    const nameMatch = await create({ name: 'paged-search-needle', visibility: 'internal' });
    const descriptionMatch = await create({ name: 'Different label', description: 'Has paged-search-needle in its facts', visibility: 'internal' });
    await create({ name: 'paged-search-needle private newer' });
    await create({ name: 'Non-matching newest', visibility: 'internal' });
    const page1 = await request(app).get('/api/assets').query({ search: '  paged-search-needle  ', page: 1, pageSize: 1 }).set('Authorization', bearer(otherToken));
    expect(page1.status).toBe(200);
    expect(page1.body.items.map((item: AssetDTO) => item.id)).toEqual([descriptionMatch.id]);
    expect(page1.body.hasMore).toBe(true);
    const page2 = await request(app).get('/api/assets').query({ search: 'paged-search-needle', page: 2, pageSize: 1 }).set('Authorization', bearer(otherToken));
    expect(page2.status).toBe(200);
    expect(page2.body.items.map((item: AssetDTO) => item.id)).toEqual([nameMatch.id]);
    expect(page2.body.hasMore).toBe(false);
    const page3 = await request(app).get('/api/assets').query({ search: 'paged-search-needle', page: 3, pageSize: 1 }).set('Authorization', bearer(otherToken));
    expect(page3.status).toBe(200); expect(page3.body.items).toEqual([]); expect(page3.body.hasMore).toBe(false);
  });

  it('keeps parent and optional project/scheme predicates when searching internal assets', async () => {
    const platform = await prisma.commercePlatform.create({ data: { name: 'search-platform' } });
    const project = await prisma.productProject.create({ data: { sku: 'SEARCH-SKU', name: 'Search parent', ownerId: owner, createdById: owner, visibility: 'private' } });
    const scheme = await prisma.creationScheme.create({ data: { name: 'Search scheme', projectId: project.id, platformId: platform.id, ownerId: owner, createdById: owner, visibility: 'private' } });
    const scoped = await create({ name: 'scoped-search-needle', projectId: project.id, schemeId: scheme.id, visibility: 'internal' });
    const unscoped = await create({ name: 'scoped-search-needle', visibility: 'internal' });
    const query = { search: 'scoped-search-needle', projectId: project.id, schemeId: scheme.id, pageSize: 1 };
    const hidden = await request(app).get('/api/assets').query(query).set('Authorization', bearer(otherToken));
    expect(hidden.status).toBe(200); expect(hidden.body).toMatchObject({ items: [], hasMore: false });
    await prisma.productProject.update({ where: { id: project.id }, data: { visibility: 'internal' } });
    const schemeStillPrivate = await request(app).get('/api/assets').query(query).set('Authorization', bearer(otherToken));
    expect(schemeStillPrivate.status).toBe(200); expect(schemeStillPrivate.body.items).toEqual([]);
    await prisma.creationScheme.update({ where: { id: scheme.id }, data: { visibility: 'inherit' } });
    const visible = await request(app).get('/api/assets').query(query).set('Authorization', bearer(otherToken));
    expect(visible.status).toBe(200); expect(visible.body.items.map((item: AssetDTO) => item.id)).toEqual([scoped.id]);
    expect(visible.body.items.map((item: AssetDTO) => item.id)).not.toContain(unscoped.id);
    expect(visible.body.hasMore).toBe(false);
    await service.recycle({ userId: owner }, scoped.id);
    const deleted = await request(app).get('/api/assets').query(query).set('Authorization', bearer(otherToken));
    expect(deleted.status).toBe(200); expect(deleted.body.items).toEqual([]);
  });

  it('accepts a trimmed 200-character search and treats blank search like omission', async () => {
    const term = 's'.repeat(200);
    const match = await create({ name: term });
    const boundary = await request(app).get('/api/assets').query({ search: `  ${term}  ` }).set('Authorization', bearer(ownerToken));
    expect(boundary.status).toBe(200); expect(boundary.body.items.map((item: AssetDTO) => item.id)).toEqual([match.id]);
    const baseline = await request(app).get('/api/assets').query({ pageSize: 2 }).set('Authorization', bearer(ownerToken));
    const blank = await request(app).get('/api/assets').query({ search: '  ', pageSize: 2 }).set('Authorization', bearer(ownerToken));
    expect(blank.status).toBe(200); expect(blank.body).toEqual(baseline.body);
  });

  it.each([
    '/api/assets?search=' + 'x'.repeat(201),
    '/api/assets?search[]=term',
    '/api/assets?search[text]=term',
    '/api/assets?search=one&search=two',
    '/api/assets?search=term&unknown=field',
  ])('rejects malformed or unsupported search query %s', async url => {
    expect((await request(app).get(url).set('Authorization', bearer(ownerToken))).status).toBe(400);
  });
});

describe('asset creation provenance is protected by the migrated database', () => {
  it.each(['creator', 'timestamp'] as const)('rejects changing the original %s even through a direct Prisma write', async field => {
    const asset = await create({ name: 'Original provenance' });
    const attempted = field === 'creator'
      ? { createdById: other, name: 'Must roll back' }
      : { createdAt: new Date(new Date(asset.createdAt).getTime() + 60_000), name: 'Must roll back' };
    await expect(prisma.asset.update({ where: { id: asset.id }, data: attempted })).rejects.toThrow();
    const saved = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(saved).toMatchObject({ createdById: owner, createdAt: new Date(asset.createdAt), name: 'Original provenance' });
  });

  it('permits ownership and metadata edits and a same-value provenance write without rewriting creation history', async () => {
    const asset = await create({ name: 'Before transfer' });
    await prisma.asset.update({ where: { id: asset.id }, data: { ownerId: other, name: 'Transferred', description: 'Mutable facts', visibility: 'internal', createdById: owner, createdAt: new Date(asset.createdAt) } });
    const renamed = await request(app).patch(`/api/assets/${asset.id}`).set('Authorization', bearer(otherToken)).send({ name: 'Legitimate rename' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ id: asset.id, ownerId: other, createdById: owner, createdAt: asset.createdAt, name: 'Legitimate rename', description: 'Mutable facts', visibility: 'internal' });
    expect(renamed.body.versions[0]).toMatchObject({ id: asset.versions[0].id, createdById: owner, name: 'Before transfer' });
  });
});
