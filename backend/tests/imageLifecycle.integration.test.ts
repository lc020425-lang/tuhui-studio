import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const sandbox = await vi.hoisted(async () => (await import('./imageLifecycleFixture')).allocateImageFixture());
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import express, { ErrorRequestHandler } from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { prisma } from '../src/utils/prisma';
import { cleanupWasteImages, previewWasteImages, setImagesKept } from '../src/services/imageLifecycle';
import { getImageStorage } from '../src/services/imageStorage';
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
let token: string;
let afterImageRead: (() => Promise<void>) | undefined;
const storage = getImageStorage(sandbox.uploads);
const fileFor = (url: string) => path.join(sandbox.uploads, url.slice('/uploads/'.length));

beforeAll(async () => {
  await initializeImageFixture(prisma, sandbox.databaseUrl);
  // A scheduling barrier only: every query and transaction still executes in SQLite.
  prisma.$use(async (params, next) => {
    const result = await next(params);
    if (params.model === 'GeneratedImage' && params.action === 'findMany' && afterImageRead) {
      const hook = afterImageRead;
      afterImageRead = undefined;
      await hook();
    }
    return result;
  });
});
beforeEach(async () => {
  afterImageRead = undefined;
  await resetImageFixture(prisma);
  owner = (await prisma.user.create({ data: { username: 'retention-owner', password: 'not-a-login-password' } })).id;
  token = jwt.sign({ userId: owner, tokenVersion: 0, tokenType: 'user' }, process.env.JWT_SECRET!, { expiresIn: '5m' });
});
afterEach(() => { afterImageRead = undefined; vi.restoreAllMocks(); });
afterAll(async () => { await prisma.$disconnect(); });
function group(ids: string[]) {
  return request(app).post('/gallery/groups').auth(token, { type: 'bearer' }).send({ imageIds: ids, name: 'Race fixture' });
}

describe('retention transactions and deterministic interleavings on disposable SQLite/files', () => {
  it('does not partly keep a batch whose later member is invalid', async () => {
    const first = await fixtureImage(prisma, sandbox.uploads, owner, { id: '00000000-0000-4000-8000-000000000001' });
    const invalid = await fixtureImage(prisma, sandbox.uploads, owner, { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', status: 'running' });
    await expect(setImagesKept(owner, [first.id, invalid.id], true)).rejects.toThrow('completed');
    expect(await prisma.generatedImage.findUnique({ where: { id: first.id } })).toMatchObject({ lifecycle: 'active', keptAt: null });
  });

  it('rolls back all keeps if a database write fails partway through the batch', async () => {
    const first = await fixtureImage(prisma, sandbox.uploads, owner, { id: '00000000-0000-4000-8000-000000000001' });
    const last = await fixtureImage(prisma, sandbox.uploads, owner, { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' });
    await prisma.$executeRawUnsafe(`CREATE TRIGGER fixture_keep_failure BEFORE UPDATE ON "GeneratedImage"
      WHEN OLD.id = 'ffffffff-ffff-4fff-8fff-ffffffffffff' AND NEW.lifecycle = 'kept'
      BEGIN SELECT RAISE(ABORT, 'fixture keep failure'); END`);
    try {
      await expect(setImagesKept(owner, [first.id, last.id], true)).rejects.toThrow();
      expect(await prisma.generatedImage.findUnique({ where: { id: first.id } })).toMatchObject({ lifecycle: 'active', keptAt: null });
    } finally { await prisma.$executeRawUnsafe('DROP TRIGGER fixture_keep_failure'); }
  });

  it('preserves every file when keep wins after cleanup discovery but before its claim', async () => {
    const image = await fixtureImage(prisma, sandbox.uploads, owner);
    afterImageRead = async () => { await setImagesKept(owner, [image.id], true); };
    const result = await cleanupWasteImages();
    expect(result).toMatchObject({ discarded: 0, skipped: 1 });
    expect(await prisma.generatedImage.findUnique({ where: { id: image.id } })).toMatchObject({ lifecycle: 'kept', imageUrl: image.imageUrl });
    expect(existsSync(fileFor(image.imageUrl))).toBe(true);
    expect(existsSync(fileFor(image.thumbnailUrl))).toBe(true);
  });

  it('rejects keep once cleanup has claimed, before starting destructive IO', async () => {
    const image = await fixtureImage(prisma, sandbox.uploads, owner);
    const remove = storage.remove.bind(storage);
    let lifecycleAtRemoval: string | undefined;
    let keepRejected = false;
    vi.spyOn(storage, 'remove').mockImplementationOnce(async urls => {
      lifecycleAtRemoval = (await prisma.generatedImage.findUnique({ where: { id: image.id } }))?.lifecycle;
      try { await setImagesKept(owner, [image.id], true); } catch { keepRejected = true; }
      return remove(urls);
    });
    await cleanupWasteImages();
    expect(lifecycleAtRemoval).toBe('discarded');
    expect(keepRejected).toBe(true);
    expect(await prisma.generatedImage.findUnique({ where: { id: image.id } })).toMatchObject({ lifecycle: 'discarded', imageUrl: '', thumbnailUrl: '' });
  });

  it('preserves group members when a group transaction wins before the cleanup claim', async () => {
    const first = await fixtureImage(prisma, sandbox.uploads, owner);
    const second = await fixtureImage(prisma, sandbox.uploads, owner);
    let groupStatus = 0;
    afterImageRead = async () => { groupStatus = (await group([first.id, second.id])).status; };
    await cleanupWasteImages();
    expect(groupStatus).toBe(201);
    for (const image of [first, second]) {
      expect(existsSync(fileFor(image.imageUrl))).toBe(true);
      expect(await prisma.generatedImage.findUnique({ where: { id: image.id } })).toMatchObject({ lifecycle: 'kept' });
    }
  });

  it('rejects group assignment of an already claimed image without creating a partial group', async () => {
    const first = await fixtureImage(prisma, sandbox.uploads, owner);
    const second = await fixtureImage(prisma, sandbox.uploads, owner, { lifecycle: 'kept' });
    const remove = storage.remove.bind(storage);
    let groupStatus = 0;
    vi.spyOn(storage, 'remove').mockImplementationOnce(async urls => {
      groupStatus = (await group([first.id, second.id])).status;
      return remove(urls);
    });
    await cleanupWasteImages();
    expect(groupStatus).toBe(409);
    expect(await prisma.galleryGroup.count()).toBe(0);
    expect(await prisma.generatedImage.findUnique({ where: { id: second.id } })).toMatchObject({ galleryGroupId: null, lifecycle: 'kept' });
    expect(existsSync(fileFor(second.imageUrl))).toBe(true);
  });

  it('keeps a hidden retryable tombstone after partial removal instead of reviving missing files', async () => {
    const image = await fixtureImage(prisma, sandbox.uploads, owner);
    vi.spyOn(storage, 'remove').mockImplementationOnce(async () => {
      rmSync(fileFor(image.imageUrl));
      return { failedPaths: [fileFor(image.thumbnailUrl)] };
    });
    expect(await cleanupWasteImages()).toMatchObject({ discarded: 0, failed: 1 });
    expect(existsSync(fileFor(image.imageUrl))).toBe(false);
    expect(existsSync(fileFor(image.thumbnailUrl))).toBe(true);
    expect(await prisma.generatedImage.findUnique({ where: { id: image.id } })).toMatchObject({ lifecycle: 'discarded', isPublic: false, imageUrl: image.imageUrl });
    await expect(setImagesKept(owner, [image.id], true)).rejects.toThrow();
    expect((await request(app).get(`/gallery/${image.id}`).auth(token, { type: 'bearer' })).status).toBe(404);
    expect(await cleanupWasteImages()).toMatchObject({ discarded: 1, failed: 0 });
    expect(existsSync(fileFor(image.thumbnailUrl))).toBe(false);
    expect(await prisma.generatedImage.findUnique({ where: { id: image.id } })).toMatchObject({ lifecycle: 'discarded', imageUrl: '', thumbnailUrl: '' });
  });

  it('retries a committed deletion claim after IO throws without restoring visibility', async () => {
    const image = await fixtureImage(prisma, sandbox.uploads, owner);
    vi.spyOn(storage, 'remove').mockRejectedValueOnce(new Error('fixture IO interruption'));
    expect(await cleanupWasteImages()).toMatchObject({ failed: 1 });
    expect(await prisma.generatedImage.findUnique({ where: { id: image.id } })).toMatchObject({ lifecycle: 'discarded', isPublic: false, imageUrl: image.imageUrl });
    expect(await cleanupWasteImages()).toMatchObject({ discarded: 1, failed: 0 });
  });

  it('keeps unfinished removals discoverable in the existing administrator preview', async () => {
    await fixtureImage(prisma, sandbox.uploads, owner);
    vi.spyOn(storage, 'remove').mockRejectedValueOnce(new Error('fixture IO interruption'));
    await cleanupWasteImages();
    expect(await previewWasteImages()).toMatchObject({ eligibleCount: 1 });
    await cleanupWasteImages();
    expect(await previewWasteImages()).toMatchObject({ eligibleCount: 0 });
  });

  it('preserves existing timestamps, deduplicates IDs, and atomically rejects grouped unkeep', async () => {
    const keptAt = new Date('2026-09-01T00:00:00Z');
    const first = await fixtureImage(prisma, sandbox.uploads, owner, { lifecycle: 'kept', keptAt });
    const second = await fixtureImage(prisma, sandbox.uploads, owner);
    expect(await setImagesKept(owner, [first.id, first.id], true)).toEqual([{ id: first.id, kept: true, lifecycle: 'kept', keptAt }]);
    expect((await group([first.id, second.id])).status).toBe(201);
    await expect(setImagesKept(owner, [first.id, second.id], false)).rejects.toThrow('group');
    expect(await prisma.generatedImage.count({ where: { lifecycle: 'kept' } })).toBe(2);
    const grouped = await prisma.galleryGroup.findFirstOrThrow();
    expect((await request(app).delete(`/gallery/groups/${grouped.id}`).auth(token, { type: 'bearer' })).status).toBe(200);
    const results = await setImagesKept(owner, [first.id, second.id], false);
    expect(results).toHaveLength(2);
    expect(results.every(image => !image.kept && image.lifecycle === 'active' && image.keptAt === null)).toBe(true);
  });

  it('rolls back a batch whose conditional update affects fewer images than validated', async () => {
    const first = await fixtureImage(prisma, sandbox.uploads, owner, { id: '00000000-0000-4000-8000-000000000001' });
    const last = await fixtureImage(prisma, sandbox.uploads, owner, { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' });
    await prisma.$executeRawUnsafe(`CREATE TRIGGER fixture_keep_skip BEFORE UPDATE ON "GeneratedImage"
      WHEN OLD.id = 'ffffffff-ffff-4fff-8fff-ffffffffffff' AND NEW.lifecycle = 'kept'
      BEGIN SELECT RAISE(IGNORE); END`);
    try {
      await expect(setImagesKept(owner, [first.id, last.id], true)).rejects.toThrow('changed');
      expect(await prisma.generatedImage.count({ where: { lifecycle: 'active', keptAt: null } })).toBe(2);
    } finally { await prisma.$executeRawUnsafe('DROP TRIGGER fixture_keep_skip'); }
  });

  it('does not resurrect a tombstone when deletion finished but clearing metadata failed', async () => {
    const image = await fixtureImage(prisma, sandbox.uploads, owner);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER fixture_metadata_failure BEFORE UPDATE ON "GeneratedImage"
      WHEN NEW.imageUrl = '' BEGIN SELECT RAISE(ABORT, 'fixture metadata failure'); END`);
    try {
      expect(await cleanupWasteImages()).toMatchObject({ failed: 1 });
      expect(existsSync(fileFor(image.imageUrl))).toBe(false);
      expect(await prisma.generatedImage.findUnique({ where: { id: image.id } })).toMatchObject({ lifecycle: 'discarded', isPublic: false, imageUrl: image.imageUrl });
      await expect(setImagesKept(owner, [image.id], true)).rejects.toThrow();
    } finally { await prisma.$executeRawUnsafe('DROP TRIGGER fixture_metadata_failure'); }
    expect(await cleanupWasteImages()).toMatchObject({ discarded: 1, failed: 0 });
  });

  it('allows overlapping cleanup retries without changing ownership or reviving files', async () => {
    const image = await fixtureImage(prisma, sandbox.uploads, owner);
    let entered!: () => void;
    let resume!: () => void;
    const atRemoval = new Promise<void>(resolve => { entered = resolve; });
    const resumeRemoval = new Promise<void>(resolve => { resume = resolve; });
    const remove = storage.remove.bind(storage);
    vi.spyOn(storage, 'remove').mockImplementationOnce(async urls => {
      entered();
      await resumeRemoval;
      return remove(urls);
    });
    const first = cleanupWasteImages();
    await atRemoval;
    try {
      await expect(setImagesKept(owner, [image.id], true)).rejects.toThrow();
      expect(await cleanupWasteImages()).toMatchObject({ discarded: 1, failed: 0 });
    } finally { resume(); }
    expect(await first).toMatchObject({ discarded: 0, failed: 0, skipped: 1 });
    expect(await prisma.generatedImage.findUnique({ where: { id: image.id } })).toMatchObject({ userId: owner, lifecycle: 'discarded', imageUrl: '', thumbnailUrl: '' });
    expect(existsSync(fileFor(image.imageUrl))).toBe(false);
  });});
