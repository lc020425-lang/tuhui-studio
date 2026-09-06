import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { allocateAssetsFixture, type AssetsFixture } from './assetsFixture';
import { createAssetService } from '../src/assets/service';
import { ASSET_STORAGE_ROOT_KEY, resolveAssetStorageRoot, saveSiteConfigWithAssetRootGuard } from '../src/assets/storageConfiguration';

let fixture: AssetsFixture;
let first: PrismaClient;
let second: PrismaClient;
let actor: { userId: string };
let png: Buffer;
beforeAll(async () => { png = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#abc' } }).png().toBuffer(); });
beforeEach(async () => {
  // Each case gets newly allocated, migrated SQLite; no shared/app DB resets.
  fixture = allocateAssetsFixture();
  const options = { datasources: { db: { url: fixture.databaseUrl } }, transactionOptions: { timeout: 15000, maxWait: 15000 } };
  first = new PrismaClient(options);
  second = new PrismaClient(options);
  actor = { userId: (await first.user.create({ data: { username: 'coordination-owner', password: 'fixture-only' } })).id };
});
afterEach(async () => { await Promise.all([first.$disconnect(), second.$disconnect()]); });
const upload = () => ({ bytes: png, mime: 'image/png' });

function latch() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
/** Pause AFTER the real first SQL write has acquired SQLite's writer reservation. */
function holdWriter(client: PrismaClient) {
  const entered = latch(), release = latch();
  let once = true;
  client.$use(async (params, next) => {
    const result = await next(params);
    if (once && params.action === 'executeRaw') {
      once = false;
      entered.release();
      await release.promise;
    }
    return result;
  });
  return { entered: entered.promise, release: release.release };
}
function watchWriterAttempt(client: PrismaClient) {
  const attempted = latch();
  client.$use(async (params, next) => {
    if (params.action === 'executeRaw') attempted.release();
    return next(params);
  });
  return attempted.promise;
}
async function settle<T>(work: Promise<T>) {
  try { return { ok: true as const, value: await work }; }
  catch (error) { return { ok: false as const, error }; }
}
async function retryConflict<T>(outcome: Awaited<ReturnType<typeof settle<T>>>, retry: () => Promise<T>): Promise<T> {
  if (outcome.ok) return outcome.value;
  expect(outcome.error).toMatchObject({ statusCode: 409 });
  return retry(); // Explicit caller retry after contention, not an implicit upload replay.
}

describe('SQLite coordination of first asset IO and storage configuration', () => {
  it('first upload wins: a concurrent root change cannot prepare directories or relocate files', async () => {
    const barrier = holdWriter(first);
    const attempted = watchWriterAttempt(second);
    const service = createAssetService(first);
    const assetWork = settle(service.create(actor, { name: 'Upload wins' }, upload()));
    await barrier.entered;
    const changedRoot = path.join(fixture.fixture, 'rejected-root');
    let prepared = false;
    const changeWork = settle(saveSiteConfigWithAssetRootGuard(second, { upload_dir: changedRoot }, async () => {
      prepared = true;
      mkdirSync(changedRoot);
    }));
    try {
      // Some Prisma SQLite versions wait at BEGIN, before middleware sees SQL.
      await Promise.race([attempted, delay(60)]);
      await delay(40);
      expect(prepared).toBe(false);
      expect(existsSync(path.join(fixture.uploads, 'assets'))).toBe(false);
    } finally { barrier.release(); }
    const asset = await retryConflict(await assetWork, () => service.create(actor, { name: 'Retried upload' }, upload()));
    expect(await changeWork).toMatchObject({ ok: false, error: { statusCode: 409 } });
    expect(prepared).toBe(false);
    expect(existsSync(changedRoot)).toBe(false);
    expect(await second.siteConfig.findUnique({ where: { key: 'upload_dir' } })).toBeNull();
    expect(readFileSync(path.join(fixture.uploads, 'assets', (await first.assetVersion.findUniqueOrThrow({ where: { id: asset.versions[0].id } })).storageKey))).toEqual(png);
  });

  it('root change wins: an already-constructed service observes the committed new root, not a stale cache', async () => {
    const service = createAssetService(second, { uploadDir: fixture.uploads });
    const barrier = holdWriter(first);
    const attempted = watchWriterAttempt(second);
    const changedRoot = path.join(fixture.fixture, 'changed-first');
    const changeWork = settle(saveSiteConfigWithAssetRootGuard(first, { upload_dir: changedRoot }));
    await barrier.entered;
    const assetWork = settle(service.create(actor, { name: 'Configuration wins' }, upload()));
    try {
      // Some Prisma SQLite versions wait at BEGIN, before middleware sees SQL.
      await Promise.race([attempted, delay(60)]);
      await delay(40);
      expect(existsSync(path.join(fixture.uploads, 'assets'))).toBe(false);
      expect(existsSync(changedRoot)).toBe(false);
    } finally { barrier.release(); }
    expect(await changeWork).toMatchObject({ ok: true });
    const asset = await retryConflict(await assetWork, () => service.create(actor, { name: 'Retried new root' }, upload()));
    const version = await first.assetVersion.findUniqueOrThrow({ where: { id: asset.versions[0].id } });
    expect(await first.siteConfig.findUnique({ where: { key: ASSET_STORAGE_ROOT_KEY } })).toMatchObject({ value: changedRoot });
    expect(readFileSync(path.join(changedRoot, 'assets', version.storageKey))).toEqual(png);
    expect(existsSync(path.join(fixture.uploads, 'assets'))).toBe(false);
  });

  it('concurrent independent clients with different defaults use the winning pin for every version and old content', async () => {
    const rootA = path.join(fixture.fixture, 'process-a');
    const rootB = path.join(fixture.fixture, 'process-b');
    const a = createAssetService(first, { uploadDir: rootA });
    const b = createAssetService(second, { uploadDir: rootB });
    const barrier = holdWriter(first);
    const attempted = watchWriterAttempt(second);
    const aWork = settle(a.create(actor, { name: 'Process A' }, upload()));
    await barrier.entered;
    const bWork = settle(b.create(actor, { name: 'Process B' }, upload()));
    try { // Some Prisma SQLite versions wait at BEGIN, before middleware sees SQL.
      await Promise.race([attempted, delay(60)]); } finally { barrier.release(); }
    const assetA = await retryConflict(await aWork, () => a.create(actor, { name: 'A retry' }, upload()));
    await retryConflict(await bWork, () => b.create(actor, { name: 'B retry' }, upload()));
    const appended = await b.appendVersion(actor, assetA.id, upload());
    expect(appended.versions).toHaveLength(2);
    expect((await b.content(actor, assetA.id, assetA.versions[0].id)).bytes).toEqual(png);
    expect(existsSync(rootB)).toBe(false);
    expect(await first.siteConfig.findUnique({ where: { key: ASSET_STORAGE_ROOT_KEY } })).toMatchObject({ value: rootA });
    for (const version of await first.assetVersion.findMany()) {
      expect(readFileSync(path.join(rootA, 'assets', version.storageKey))).toEqual(png);
      expect(existsSync(path.join(rootA, 'assets', version.previewKey))).toBe(true);
    }
  });

  it('does not touch files when the pin transaction expires after its insert but before commit', async () => {
    const expired = new PrismaClient({ datasources: { db: { url: fixture.databaseUrl } }, transactionOptions: { timeout: 100, maxWait: 1000 } });
    expired.$use(async (params, next) => {
      const result = await next(params);
      if (params.model === 'SiteConfig' && params.action === 'create') await delay(180);
      return result;
    });
    try {
      await expect(createAssetService(expired).create(actor, { name: 'Expired pin' }, upload())).rejects.toMatchObject({ statusCode: 409 });
      expect(await second.siteConfig.findUnique({ where: { key: ASSET_STORAGE_ROOT_KEY } })).toBeNull();
      expect(existsSync(path.join(fixture.uploads, 'assets'))).toBe(false);
      expect(await second.assetVersion.count()).toBe(0);
      expect(await resolveAssetStorageRoot(second)).toBe(fixture.uploads);
    } finally { await expired.$disconnect(); }
  });

  it('retains a committed pin after a compensated upload failure instead of permitting silent relocation on retry', async () => {
    await first.$executeRawUnsafe(`CREATE TRIGGER reject_fixture_version BEFORE INSERT ON AssetVersion BEGIN SELECT RAISE(ABORT, 'fixture insert failure'); END`);
    await expect(createAssetService(first).create(actor, { name: 'Failed metadata' }, upload())).rejects.toBeDefined();
    expect(await first.assetVersion.count()).toBe(0);
    expect(await first.siteConfig.findUnique({ where: { key: ASSET_STORAGE_ROOT_KEY } })).toMatchObject({ value: fixture.uploads });
    expect(readdirSync(path.join(fixture.uploads, 'assets'))).toEqual([]);
    await expect(saveSiteConfigWithAssetRootGuard(second, { upload_dir: path.join(fixture.fixture, 'new-root') })).rejects.toMatchObject({ statusCode: 409 });
    await first.$executeRawUnsafe('DROP TRIGGER reject_fixture_version');
    expect((await createAssetService(second).create(actor, { name: 'Explicit retry' }, upload())).versions).toHaveLength(1);
  });

  it('rejects internal pin mutation at the shared writer boundary even outside the HTTP allowlist', async () => {
    const root = await resolveAssetStorageRoot(first);
    let prepared = false;
    await expect(saveSiteConfigWithAssetRootGuard(second, { [ASSET_STORAGE_ROOT_KEY]: 'forged' }, async () => { prepared = true; })).rejects.toMatchObject({ statusCode: 400 });
    expect(prepared).toBe(false);
    expect(await resolveAssetStorageRoot(second)).toBe(root);
  });
});

describe('pre-pin asset history', () => {
  async function legacyAsset() {
    const service = createAssetService(first);
    const asset = await service.create(actor, { name: 'Pre-pin history' }, upload());
    const version = await first.assetVersion.findUniqueOrThrow({ where: { id: asset.versions[0].id } });
    // Synthetic upgrade state only: immutable rows/files remain, but old code had no pin.
    await first.siteConfig.delete({ where: { key: ASSET_STORAGE_ROOT_KEY } });
    return { service, asset, version };
  }
  it('does not guess a different location for existing unpinned version keys', async () => {
    const { service, asset, version } = await legacyAsset();
    const otherRoot = path.join(fixture.fixture, 'ambiguous-existing-root');
    await first.siteConfig.create({ data: { key: 'upload_dir', value: otherRoot } });
    await expect(service.content(actor, asset.id, version.id)).rejects.toMatchObject({ statusCode: 409 });
    expect(await first.siteConfig.findUnique({ where: { key: ASSET_STORAGE_ROOT_KEY } })).toBeNull();
    expect(existsSync(otherRoot)).toBe(false);
    expect(readFileSync(path.join(fixture.uploads, 'assets', version.storageKey))).toEqual(png);
    // A known, unchanged legacy root can be adopted without rewriting version keys.
    await first.siteConfig.update({ where: { key: 'upload_dir' }, data: { value: fixture.uploads } });
    expect((await service.content(actor, asset.id, version.id)).bytes).toEqual(png);
    expect(await first.assetVersion.findUniqueOrThrow({ where: { id: version.id } })).toEqual(version);
    expect(await resolveAssetStorageRoot(second)).toBe(fixture.uploads);
  });
  it('rejects root relocation for unpinned history before generic settings prepare or persist anything', async () => {
    await legacyAsset();
    let prepared = false;
    await expect(saveSiteConfigWithAssetRootGuard(second, { upload_dir: path.join(fixture.fixture, 'other-root'), site_name: 'must-not-save' }, async () => { prepared = true; }))
      .rejects.toMatchObject({ statusCode: 409 });
    expect(prepared).toBe(false);
    expect(await first.siteConfig.findUnique({ where: { key: 'site_name' } })).toBeNull();
    expect(await first.siteConfig.findUnique({ where: { key: 'upload_dir' } })).toBeNull();
  });
});
it('uses an existing immutable pin without turning content reads into SQLite writes', async () => {
  const asset = await createAssetService(first).create(actor, { name: 'Read-only content resolution' }, upload());
  let configWrites = 0;
  second.$use(async (params, next) => {
    if (params.action === 'executeRaw' || (params.model === 'SiteConfig' && ['create', 'upsert', 'update'].includes(params.action))) configWrites += 1;
    return next(params);
  });
  const service = createAssetService(second, { uploadDir: path.join(fixture.fixture, 'different-default') });
  expect((await service.content(actor, asset.id, asset.versions[0].id)).bytes).toEqual(png);
  expect((await service.content(actor, asset.id, asset.versions[0].id, true)).mime).toBe('image/webp');
  expect(configWrites).toBe(0);
});