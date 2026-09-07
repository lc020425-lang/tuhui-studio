import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./databaseFixture')).allocateDatabaseFixture());
import { PrismaClient, type Prisma } from '@prisma/client';
import { constants, copyFileSync } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';
import { createAssetStorage, MAX_ASSET_BYTES, validateAssetImage, validateGeneratedAssetImage } from '../src/assets/storage';
import { createAssetService } from '../src/assets/service';
import { ASSET_STORAGE_ROOT_KEY } from '../src/assets/storageConfiguration';
import { createImageScheduler } from '../src/imageJobs/scheduler';
import type { ImageLease, StagingReceipt } from '../src/imageJobs/types';
import { createImageJobStorage } from '../src/imageJobs/storage';

let db: PrismaClient, other: PrismaClient, root: string, clock: Date;
let storage: ReturnType<typeof createImageJobStorage>;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const png = (background = '#336699') => sharp({ create: { width: 96, height: 64, channels: 3, background } }).png().toBuffer();
const manifestPath = (job: ImageLease) => path.join(root, '.image-job-staging', job.id, 'complete.json');
async function files(directory: string): Promise<string[]> {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const result: string[] = [];
  for (const entry of entries) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) result.push(...await files(filename));
    else result.push(filename);
  }
  return result.sort();
}
async function manifest(job: ImageLease) {
  return JSON.parse(await readFile(manifestPath(job), 'utf8')) as { dataId: string; jobId: string; descriptorFingerprint: string; receipt: StagingReceipt };
}
async function stagedFile(job: ImageLease) {
  return path.join(path.dirname(manifestPath(job)), (await manifest(job)).dataId + '.image');
}

beforeEach(async () => {
  const caseRoot = path.join(fixture.fixture, 'storage-case-' + randomUUID());
  await mkdir(caseRoot);
  const file = path.join(caseRoot, 'case.db');
  copyFileSync(path.join(fixture.fixture, 'fixture.db'), file, constants.COPYFILE_EXCL);
  const url = 'file:' + file.replace(/\\/g, '/');
  db = new PrismaClient({ datasources: { db: { url } } });
  other = new PrismaClient({ datasources: { db: { url } } });
  root = path.join(caseRoot, 'uploads');
  clock = new Date('2026-09-06T12:00:00Z');
  storage = createImageJobStorage(db, { uploadDir: root }, () => clock);
});
afterEach(async () => { vi.restoreAllMocks(); await db?.$disconnect(); await other?.$disconnect(); });

// Entire domain graph is synthetic, written only into this case's exclusive DB copy.
async function generating(): Promise<ImageLease> {
  const user = await db.user.create({ data: { username: 'storage-' + randomUUID(), password: 'not-a-login' } });
  const platform = await db.commercePlatform.create({ data: { name: 'Synthetic platform ' + randomUUID() } });
  const project = await db.productProject.create({ data: { sku: randomUUID(), name: 'Synthetic product', ownerId: user.id, createdById: user.id } });
  const scheme = await db.creationScheme.create({ data: { name: 'Synthetic scheme', projectId: project.id, platformId: platform.id, ownerId: user.id, createdById: user.id } });
  await db.creationWorkspace.create({ data: { schemeId: scheme.id, input: '{}', dependencyStamp: '{}' } });
  const run = await db.creationPlanningRun.create({ data: { schemeId: scheme.id, inputRevision: 1, requestKey: randomUUID(), requestFingerprint: 'synthetic', inputSnapshot: '{}', modelSelection: 'synthetic::image', provider: 'synthetic', createdById: user.id, sessionVersion: 0, status: 'succeeded', output: '{}', leaseOwner: randomUUID(), leaseExpiresAt: clock } });
  const direction = await db.creationDirectionChoice.create({ data: { schemeId: scheme.id, runId: run.id, directionId: randomUUID(), inputRevision: 1, content: '{}', createdById: user.id } });
  const batch = await db.imageJobBatch.create({ data: { schemeId: scheme.id, inputRevision: 1, directionChoiceId: direction.id, createdById: user.id, sessionVersion: 0, requestKey: randomUUID(), requestFingerprint: randomUUID(), inputSnapshot: '{}' } });
  return await db.imageJob.create({ data: { batchId: batch.id, ownerId: user.id, ordinal: 0, provider: 'synthetic', descriptor: JSON.stringify({ provider: 'synthetic', model: 'synthetic::image', prompt: 'SYNTHETIC TEST ONLY', width: 96, height: 64, quality: 'low' }), status: 'generating', holdsModelSlot: true, modelAttempts: 1, modelStartedAt: clock, notBefore: clock, leaseToken: randomUUID(), leaseExpiresAt: new Date(clock.getTime() + 60_000) }, include: { batch: true } }) as ImageLease;
}
async function saving(bytes?: Buffer) {
  const job = await generating();
  const original = bytes ?? await png();
  const receipt = await storage.stage(job, original, 'image/png');
  await createImageScheduler(db, { now: () => clock }).acceptOutput(job, receipt);
  const lease = await createImageScheduler(db, { now: () => clock }).claimStorage();
  expect(lease?.id).toBe(job.id);
  return { job: lease!, receipt, original };
}
async function noAssets() {
  expect(await db.asset.count()).toBe(0);
  expect(await db.assetVersion.count()).toBe(0);
  expect(await db.imageJobStoredResult.count()).toBe(0);
  expect(await files(path.join(root, 'assets'))).toEqual([]);
}
// Pause BEFORE Prisma opens the real transaction (SQLite may reserve its writer at
// BEGIN, before middleware sees IdentityWriteLock). All work/commit/rollback is real.
function beforeWriter(action: () => Promise<void>) {
  const transaction = db.$transaction.bind(db);
  vi.spyOn(db, '$transaction').mockImplementationOnce((async (
    work: (tx: Prisma.TransactionClient) => Promise<unknown>,
    options?: { maxWait?: number; timeout?: number },
  ) => {
    await action();
    return transaction(work, options);
  }) as PrismaClient['$transaction']);
}

describe('real local image job staging (synthetic images only)', () => {
  it('preserves exact PNG bytes and discovers a completed manifest after restart without a DB receipt', async () => {
    const job = await generating(), original = await png();
    expect(await storage.findStaged(job)).toBeNull();
    const receipt = await storage.stage(job, original, 'image/png');
    expect(receipt).toEqual({ key: job.id, checksum: hash(original), mime: 'image/png', bytes: original.length });
    expect((await db.imageJob.findUniqueOrThrow({ where: { id: job.id } })).stagingReceipt).toBeNull();
    const restarted = createImageJobStorage(other, { uploadDir: path.join(root, 'ignored-root') }, () => clock);
    expect(await restarted.findStaged(job)).toEqual(receipt);
    expect(await readFile(await stagedFile(job))).toEqual(original);
    const saved = await manifest(job);
    expect(saved.jobId).toBe(job.id);
    expect(saved.descriptorFingerprint).toBe(hash(Buffer.from(job.descriptor)));
    expect(JSON.stringify(saved)).not.toContain('SYNTHETIC TEST ONLY');
    expect((await db.siteConfig.findUniqueOrThrow({ where: { key: ASSET_STORAGE_ROOT_KEY } })).value).toBe(root);
    await createImageScheduler(db, { now: () => clock }).acceptOutput(job, receipt);
    const accepted = await db.imageJob.findUniqueOrThrow({ where: { id: job.id }, include: { batch: true } });
    expect(await restarted.read({ ...job, ...accepted } as ImageLease)).toEqual({ bytes: original, mime: 'image/png' });
    if (process.platform !== 'win32') expect((await lstat(manifestPath(job))).mode & 0o077).toBe(0);
  });

  it('publishes one immutable receipt across concurrent stage calls and never overwrites a different result', async () => {
    const job = await generating(), original = await png();
    // Pin once; the race under test is filesystem publication, not pin negotiation.
    await storage.findStaged(job);
    const second = createImageJobStorage(other, { uploadDir: root }, () => clock);
    const receipts = await Promise.all([storage.stage(job, original, 'image/png'), second.stage(job, original, 'image/png')]);
    expect(receipts[0]).toEqual(receipts[1]);
    await expect(second.stage(job, await png('#aabbcc'), 'image/png')).rejects.toThrow();
    expect(await second.findStaged(job)).toEqual(receipts[0]);
    expect(await readFile(await stagedFile(job))).toEqual(original);
  });

  it('snapshots caller bytes before asynchronous validation or file IO', async () => {
    const job = await generating(), original = await png();
    const submitted = Buffer.from(original);
    const pending = storage.stage(job, submitted, 'image/png');
    submitted.fill(0);
    const receipt = await pending;
    expect(receipt.checksum).toBe(hash(original));
    expect((await readFile(await stagedFile(job))).equals(original)).toBe(true);
  });

  it('retains late output for manual recovery after the model lease has expired', async () => {
    const job = await generating(), original = await png();
    clock = new Date(job.leaseExpiresAt.getTime() + 1);
    await createImageScheduler(db, { now: () => clock }).recover();
    const receipt = await storage.stage(job, original, 'image/png');
    const interrupted = await db.imageJob.findUniqueOrThrow({ where: { id: job.id }, include: { batch: true } });
    expect(interrupted.status).toBe('interrupted');
    expect(await createImageJobStorage(other, { uploadDir: root }).findStaged(interrupted)).toEqual(receipt);
    expect(interrupted.stagingReceipt).toBeNull();
  });

  it.each(['checksum', 'bytes', 'mime', 'key'] as const)('rejects an altered caller receipt (%s)', async field => {
    const { job, receipt } = await saving();
    const altered = { ...receipt, [field]: field === 'checksum' ? 'f'.repeat(64) : field === 'bytes' ? receipt.bytes + 1 : field === 'mime' ? 'image/jpeg' : randomUUID() };
    await expect(storage.read({ ...job, stagingReceipt: JSON.stringify(altered) })).rejects.toThrow();
    await expect(storage.store({ ...job, stagingReceipt: JSON.stringify(altered) })).rejects.toThrow();
    await noAssets();
  });

  it('rejects corrupted bytes rather than silently returning a missing result', async () => {
    const { job, original } = await saving();
    const corrupted = Buffer.from(original); corrupted[corrupted.length - 1] ^= 1;
    await writeFile(await stagedFile(job), corrupted);
    await expect(storage.read(job)).rejects.toThrow();
    await expect(storage.findStaged(job)).rejects.toThrow();
    await expect(storage.store(job)).rejects.toThrow();
    await noAssets();
  });

  it.each(['jobId', 'descriptorFingerprint', 'dataId', 'oversized'] as const)('rejects a tampered or oversized private manifest (%s)', async field => {
    const { job } = await saving();
    const value = await manifest(job);
    if (field === 'jobId') value.jobId = randomUUID();
    if (field === 'descriptorFingerprint') value.descriptorFingerprint = '0'.repeat(64);
    if (field === 'dataId') value.dataId = '../../outside';
    await writeFile(manifestPath(job), field === 'oversized' ? ' '.repeat(16 * 1024) : JSON.stringify(value));
    await expect(storage.findStaged(job)).rejects.toThrow();
    await expect(storage.read(job)).rejects.toThrow();
    await noAssets();
  });

  it('rejects caller paths and forged immutable job/batch descriptors', async () => {
    const { job } = await saving();
    for (const forged of [
      { ...job, id: '../outside' },
      { ...job, descriptor: job.descriptor + ' ' },
      { ...job, ownerId: randomUUID() },
      { ...job, batch: { ...job.batch, schemeId: randomUUID() } },
      { ...job, batch: { ...job.batch, inputSnapshot: '{"forged":true}' } },
    ]) {
      await expect(storage.findStaged(forged)).rejects.toThrow();
      await expect(storage.store(forged)).rejects.toThrow();
    }
    await noAssets();
  });

  it.each(['root', 'staging', 'job'] as const)('refuses a symlink/junction at the %s directory without touching its target', async position => {
    const job = await generating();
    const outside = path.join(path.dirname(root), 'link-target'); await mkdir(outside);
    const parent = position === 'root' ? path.dirname(root) : position === 'staging' ? root : path.join(root, '.image-job-staging');
    await mkdir(parent, { recursive: true });
    const linked = position === 'root' ? root : position === 'staging' ? path.join(root, '.image-job-staging') : path.join(parent, job.id);
    await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(storage.stage(job, await png(), 'image/png')).rejects.toThrow();
    expect(await readdir(outside)).toEqual([]);
  });

  it('rejects non-images, wrong MIME, truncation, empty bytes, oversized bytes and decompression bombs', async () => {
    const job = await generating(), original = await png();
    const hugePixels = await sharp({ create: { width: 5000, height: 4001, channels: 3, background: '#000000' } }).png().toBuffer();
    for (const [bytes, mime] of [[Buffer.from('not a PNG'), 'image/png'], [original, 'image/jpeg'], [original.subarray(0, 70), 'image/png'], [Buffer.alloc(0), 'image/png'], [Buffer.alloc(64 * 1024 * 1024 + 1), 'image/png'], [hugePixels, 'image/png']] as const) {
      await expect(storage.stage(job, bytes, mime)).rejects.toThrow();
    }
    expect(await storage.findStaged(job)).toBeNull();
    await noAssets();
  });

  it.each(['jpeg', 'webp'] as const)('decodes and retains original %s bytes without re-encoding', async format => {
    const job = await generating();
    const original = await sharp(await png())[format]().toBuffer();
    const mime = format === 'jpeg' ? 'image/jpeg' : 'image/webp';
    const receipt = await storage.stage(job, original, mime);
    expect(receipt).toEqual({ key: job.id, mime, checksum: hash(original), bytes: original.length });
    expect(await storage.findStaged(job)).toEqual(receipt);
    expect((await readFile(await stagedFile(job))).equals(original)).toBe(true);
  });

  it('rejects animated generated images instead of storing only their first frame', async () => {
    const job = await generating();
    const frames = Buffer.concat([Buffer.alloc(96 * 64 * 3, 0), Buffer.alloc(96 * 64 * 3, 255)]);
    const animated = await sharp(frames, { raw: { width: 96, height: 128, pageHeight: 64, channels: 3 } }).webp({ delay: [100, 100], loop: 0 }).toBuffer();
    expect((await sharp(animated, { animated: true }).metadata()).pages).toBe(2);
    await expect(storage.stage(job, animated, 'image/webp')).rejects.toThrow();
    expect(await storage.findStaged(job)).toBeNull();
  });

  it('resumes staging after a pre-manifest crash without adopting or deleting incomplete candidate files', async () => {
    const job = await generating(), original = await png();
    const directory = path.join(root, '.image-job-staging', job.id);
    await mkdir(directory, { recursive: true });
    const abandoned = path.join(directory, randomUUID() + '.image');
    await writeFile(abandoned, original.subarray(0, 20), { flag: 'wx' });
    expect(await storage.findStaged(job)).toBeNull();
    const receipt = await storage.stage(job, original, 'image/png');
    expect(await storage.findStaged(job)).toEqual(receipt);
    expect(await readFile(abandoned)).toEqual(original.subarray(0, 20));
  });

  it.each(['manifest', 'image'] as const)('refuses a junction substituted for the staged %s file', async kind => {
    const { job } = await saving();
    const filename = kind === 'manifest' ? manifestPath(job) : await stagedFile(job);
    const target = path.join(path.dirname(root), 'file-link-target');
    await mkdir(target); await writeFile(path.join(target, 'sentinel.txt'), 'must survive', { flag: 'wx' });
    expect(filename.startsWith(root + path.sep)).toBe(true);
    await rename(filename, filename + '.preserved');
    await symlink(target, filename, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(storage.findStaged(job)).rejects.toThrow();
    await expect(storage.read(job)).rejects.toThrow();
    expect(await readFile(path.join(target, 'sentinel.txt'), 'utf8')).toBe('must survive');
  });

  it('rejects physically oversized staged and formal files even with trusted expected byte counts', async () => {
    const { job } = await saving();
    const version = await db.assetVersion.findUniqueOrThrow({ where: { id: await storage.store(job) } });
    for (const filename of [await stagedFile(job), path.join(root, 'assets', version.storageKey)]) {
      expect(filename.startsWith(root + path.sep)).toBe(true);
      const handle = await open(filename, 'r+');
      try { await handle.truncate(64 * 1024 * 1024 + 1); } finally { await handle.close(); }
    }
    await expect(storage.read(job)).rejects.toThrow();
    await expect(createAssetStorage(root).read(version.storageKey, version.bytes, version.checksum)).rejects.toMatchObject({ statusCode: 404 });
  });
  it('validates and reads a real generated PNG above 5 MiB without raising the ordinary upload limit', async () => {
    const original = await sharp(randomBytes(1500 * 1500 * 3), { raw: { width: 1500, height: 1500, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
    expect(original.length).toBeGreaterThan(MAX_ASSET_BYTES);
    await expect(validateAssetImage({ bytes: original, mime: 'image/png' })).rejects.toMatchObject({ statusCode: 413 });
    const { job } = await saving(original);
    expect((await storage.read(job)).bytes.equals(original)).toBe(true);
    const formal = createAssetStorage(root);
    const { file: version } = await formal.store(await validateGeneratedAssetImage({ bytes: original, mime: 'image/png' }));
    expect((await formal.read(version.storageKey, version.bytes, version.checksum)).equals(original)).toBe(true);
    await expect(formal.read(version.storageKey)).rejects.toMatchObject({ statusCode: 404 });
    for (const expected of [NaN, Infinity, -1, 1.5, 64 * 1024 * 1024 + 1, version.bytes + 1]) {
      await expect(formal.read(version.storageKey, expected)).rejects.toMatchObject({ statusCode: 404 });
    }
    expect(MAX_ASSET_BYTES).toBe(5 * 1024 * 1024);
  });

  it('saves a generated image above 5 MiB through the real AssetVersion database constraint', async () => {
    const original = await sharp(randomBytes(1500 * 1500 * 3), { raw: { width: 1500, height: 1500, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
    const { job } = await saving(original);
    const version = await db.assetVersion.findUniqueOrThrow({ where: { id: await storage.store(job) } });
    expect(version.bytes).toBe(original.length);
    expect((await createAssetStorage(root).read(version.storageKey, version.bytes, version.checksum)).equals(original)).toBe(true);
  });
});

describe('receipt-bound atomic private asset save', () => {
  it('writes private Asset + Version + mapping once, preserves original bytes, and leaves job completion to the queue', async () => {
    const { job, original, receipt } = await saving();
    const prior = await db.imageJob.findUniqueOrThrow({ where: { id: job.id } });
    // Revoking future model admission must not discard an already-generated output.
    await db.user.update({ where: { id: job.ownerId }, data: { isActive: false, tokenVersion: { increment: 1 } } });
    const id = await storage.store(job);
    const version = await db.assetVersion.findUniqueOrThrow({ where: { id }, include: { asset: true } });
    const scheme = await db.creationScheme.findUniqueOrThrow({ where: { id: job.batch.schemeId } });
    expect(version).toMatchObject({ number: 1, width: 96, height: 64, bytes: original.length, checksum: receipt.checksum, createdById: job.ownerId });
    expect(version.asset).toMatchObject({ visibility: 'private', ownerId: job.ownerId, createdById: job.ownerId, schemeId: scheme.id, projectId: scheme.projectId });
    expect(await createAssetStorage(root).read(version.storageKey, version.bytes, version.checksum)).toEqual(original);
    expect((await sharp(await createAssetStorage(root).read(version.previewKey)).metadata()).format).toBe('webp');
    expect(await db.imageJobStoredResult.findUniqueOrThrow({ where: { jobId: job.id } })).toMatchObject({ assetVersionId: id, receiptKey: receipt.key, checksum: receipt.checksum });
    expect(await db.imageJob.findUniqueOrThrow({ where: { id: job.id } })).toEqual(prior);
    expect(await db.assetReference.findMany()).toEqual([expect.objectContaining({ assetVersionId: id, role: 'edit-source', description: 'Image task result ' + job.id, schemeId: scheme.id, createdById: job.ownerId, assetName: version.asset.name, assetDescription: version.asset.description, assetOwnerId: job.ownerId, assetProjectId: scheme.projectId, assetSchemeId: scheme.id })]);
    expect(await storage.store(job)).toBe(id);
    await createImageScheduler(db, { now: () => clock }).complete(job, id);
    expect(await db.assetReference.count()).toBe(1);
    await expect(storage.store(job)).rejects.toMatchObject({ statusCode: 409 });
    expect(await db.asset.count()).toBe(1); expect(await db.assetVersion.count()).toBe(1);
  });

  it('protects a pending saved output against asset recycling before queue completion', async () => {
    const { job } = await saving();
    const id = await storage.store(job);
    const version = await db.assetVersion.findUniqueOrThrow({ where: { id } });
    await expect(createAssetService(db, { uploadDir: root }).recycle({ userId: job.ownerId, tokenVersion: 0 }, version.assetId)).rejects.toMatchObject({ statusCode: 409 });
    expect((await db.asset.findUniqueOrThrow({ where: { id: version.assetId } })).deletedAt).toBeNull();
    expect((await db.imageJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('saving');
    expect(await db.assetReference.count()).toBe(1);
  });

  it('rolls back asset, version and mapping if protection-reference creation fails', async () => {
    const { job } = await saving();
    db.$use(async (params, next) => {
      if (params.model === 'AssetReference' && params.action === 'create') throw Error('Synthetic protection failure');
      return next(params);
    });
    await expect(storage.store(job)).rejects.toThrow('Synthetic protection failure');
    await noAssets();
    expect(await db.assetReference.count()).toBe(0);
  });

  it('returns exactly one durable version across independent Prisma clients racing to save', async () => {
    const { job, original } = await saving();
    const ids = await Promise.all([storage.store(job), createImageJobStorage(other, { uploadDir: root }, () => clock).store(job)]);
    expect(new Set(ids).size).toBe(1);
    expect(await db.asset.count()).toBe(1); expect(await db.assetVersion.count()).toBe(1); expect(await db.imageJobStoredResult.count()).toBe(1);
    expect(await db.assetReference.count()).toBe(1);
    expect(await files(path.join(root, 'assets'))).toHaveLength(2);
    const version = await db.assetVersion.findUniqueOrThrow({ where: { id: ids[0] } });
    expect(await createAssetStorage(root).read(version.storageKey, version.bytes, version.checksum)).toEqual(original);
  });

  it.each(['expired', 'replaced'] as const)('rejects a %s lease before writing any formal asset', async mode => {
    const { job } = await saving();
    if (mode === 'expired') clock = new Date(job.leaseExpiresAt);
    else await other.imageJob.update({ where: { id: job.id }, data: { leaseToken: randomUUID() } });
    await expect(storage.store(job)).rejects.toMatchObject({ statusCode: 409 });
    await noAssets();
    expect(await storage.findStaged(job)).not.toBeNull();
  });

  it.each(['expired', 'replaced'] as const)('rechecks a %s lease after file IO and rolls back only this write', async mode => {
    const { job, original } = await saving();
    beforeWriter(async () => {
      expect(await files(path.join(root, 'assets'))).toHaveLength(2);
      if (mode === 'expired') clock = new Date(job.leaseExpiresAt);
      else await other.imageJob.update({ where: { id: job.id }, data: { leaseToken: randomUUID() } });
    });
    await expect(storage.store(job)).rejects.toMatchObject({ statusCode: 409 });
    await noAssets();
    expect(await readFile(await stagedFile(job))).toEqual(original);
  });

  it('rolls back the entire transaction if the lease expires just before commit', async () => {
    const { job } = await saving();
    db.$use(async (params, next) => {
      const result = await next(params);
      if (params.model === 'ImageJobStoredResult' && params.action === 'create') clock = new Date(job.leaseExpiresAt);
      return result;
    });
    await expect(storage.store(job)).rejects.toMatchObject({ statusCode: 409 });
    await noAssets();
  });

  it('accepts a renewed DB deadline even when the caller has the old deadline', async () => {
    const { job } = await saving();
    await other.imageJob.update({ where: { id: job.id }, data: { leaseExpiresAt: new Date(job.leaseExpiresAt.getTime() + 60_000) } });
    clock = new Date(job.leaseExpiresAt.getTime() + 1);
    expect(await storage.store(job)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('does not leave an Asset/Version when mapping creation fails; a later retry reuses staging', async () => {
    const { job, original } = await saving();
    let fail = true;
    db.$use(async (params, next) => {
      if (fail && params.model === 'ImageJobStoredResult' && params.action === 'create') { fail = false; throw Error('Synthetic mapping failure'); }
      return next(params);
    });
    await expect(storage.store(job)).rejects.toThrow('Synthetic mapping failure');
    await noAssets();
    expect(await readFile(await stagedFile(job))).toEqual(original);
    const id = await storage.store(job);
    expect(await db.assetVersion.count()).toBe(1);
    expect((await db.imageJobStoredResult.findUniqueOrThrow({ where: { jobId: job.id } })).assetVersionId).toBe(id);
  });

  it('preserves a replaced formal file during compensation instead of deleting unowned data', async () => {
    const { job } = await saving();
    let replacement = '';
    beforeWriter(async () => {
      replacement = (await files(path.join(root, 'assets'))).find(file => /original\.png$/.test(file))!;
      expect(replacement.startsWith(path.join(root, 'assets') + path.sep)).toBe(true);
      // Both paths are observed files within this case's freshly allocated root.
      await rename(replacement, replacement + '.preserved');
      await writeFile(replacement, 'unowned replacement', { flag: 'wx' });
      clock = new Date(job.leaseExpiresAt);
    });
    await expect(storage.store(job)).rejects.toThrow();
    expect(await readFile(replacement, 'utf8')).toBe('unowned replacement');
    expect(await db.asset.count()).toBe(0); expect(await db.imageJobStoredResult.count()).toBe(0);
  });

  it('does not delete committed files after a lost transaction acknowledgement', async () => {
    const { job, original } = await saving();
    const transaction = db.$transaction.bind(db);
    vi.spyOn(db, '$transaction').mockImplementationOnce(async (
      work: ((tx: Prisma.TransactionClient) => Promise<unknown>) | Prisma.PrismaPromise<unknown>[],
      options?: { maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel },
    ): Promise<never> => {
      if (typeof work !== 'function') throw Error('Expected an interactive transaction in this fixture');
      await transaction(work, options);
      throw Error('Synthetic lost commit acknowledgement');
    });
    await expect(storage.store(job)).rejects.toThrow('Synthetic lost commit acknowledgement');
    const mapping = await db.imageJobStoredResult.findUniqueOrThrow({ where: { jobId: job.id } });
    expect(await storage.store(job)).toBe(mapping.assetVersionId);
    const version = await db.assetVersion.findUniqueOrThrow({ where: { id: mapping.assetVersionId } });
    expect((await createAssetStorage(root).read(version.storageKey, version.bytes, version.checksum)).equals(original)).toBe(true);
    expect(await files(path.join(root, 'assets'))).toHaveLength(2);
    expect(await db.assetReference.count()).toBe(1);
  });

  it('retains uncommitted files rather than risking deletion when compensation cannot check the database', async () => {
    const { job } = await saving();
    db.$use(async (params, next) => {
      if (params.model === 'ImageJobStoredResult' && params.action === 'create') throw Error('Synthetic failed commit');
      if (params.model === 'AssetVersion' && params.action === 'findFirst') throw Error('Synthetic unavailable DB');
      return next(params);
    });
    await expect(storage.store(job)).rejects.toThrow('Synthetic failed commit');
    expect(await db.asset.count()).toBe(0); expect(await db.imageJobStoredResult.count()).toBe(0);
    expect(await files(path.join(root, 'assets'))).toHaveLength(2);
    expect(await storage.findStaged(job)).not.toBeNull();
  });

  it('refuses a junction at the formal asset directory and preserves the unrelated target', async () => {
    const { job } = await saving();
    const target = path.join(path.dirname(root), 'formal-link-target'); await mkdir(target);
    await writeFile(path.join(target, 'sentinel.txt'), 'must survive', { flag: 'wx' });
    await symlink(target, path.join(root, 'assets'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(storage.store(job)).rejects.toThrow();
    expect(await readdir(target)).toEqual(['sentinel.txt']);
    expect(await db.asset.count()).toBe(0); expect(await db.imageJobStoredResult.count()).toBe(0);
  });
  it('finalizes a committed mapping after expiry without another storage attempt or staging', async () => {
    const { job, receipt } = await saving();
    const id = await storage.store(job);
    clock = new Date(job.leaseExpiresAt.getTime() + 1);
    const manifestFile = manifestPath(job);
    expect(manifestFile.startsWith(root + path.sep)).toBe(true);
    await rename(manifestFile, manifestFile + '.preserved');
    const restarted = createImageJobStorage(other, { uploadDir: root }, () => clock);
    await expect(restarted.store(job)).rejects.toMatchObject({ statusCode: 409 });
    const renewed = await createImageScheduler(other, { now: () => clock }).claimStorage();
    expect(renewed).toBeNull();
    const completed = await db.imageJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(completed.status).toBe('succeeded'); expect(completed.resultAssetVersionId).toBe(id);
    expect(completed.storageAttempts).toBe(job.storageAttempts);
    await expect(restarted.store({ ...job, stagingReceipt: JSON.stringify({ ...receipt, key: randomUUID() }) })).rejects.toThrow();
    expect(await db.asset.count()).toBe(1); expect(await files(path.join(root, 'assets'))).toHaveLength(2);
  });
});
