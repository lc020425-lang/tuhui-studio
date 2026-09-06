import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./assetsFixture')).allocateAssetsFixture());
import { PrismaClient } from '@prisma/client';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { createAssetService } from '../src/assets/service';
import { assetFiles } from './assetsFixture';

const db = new PrismaClient({ datasources: { db: { url: fixture.databaseUrl } } });
const service = createAssetService(db, { uploadDir: fixture.uploads });
let userId: string;
let bytes: Buffer;
beforeAll(async () => {
  userId = (await db.user.create({ data: { username: 'asset-contention-owner', password: 'not-a-login' } })).id;
  bytes = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#abc' } }).png().toBuffer();
});
afterAll(async () => { await db.$disconnect(); });

/** Only schedules a real successful SQLite read past a real transaction deadline.
 * No mocked rows, Prisma errors, authentication, or writes.
 */
function slowClient(model: string) {
  const client = new PrismaClient({ datasources: { db: { url: fixture.databaseUrl } }, transactionOptions: { timeout: 100, maxWait: 1000 } });
  let pause = true;
  client.$use(async (params, next) => {
    const result = await next(params);
    if (pause && params.model === model && params.action === 'findFirst') {
      pause = false;
      await delay(180);
    }
    return result;
  });
  return client;
}

describe('real transaction deadline recovery', () => {
  it.each(['update', 'recycle', 'reference'] as const)('%s reports a retryable conflict and never partially persists an expired transaction', async operation => {
    const asset = await service.create({ userId }, { name: 'Before deadline' }, { bytes, mime: 'image/png' });
    const files = assetFiles(fixture);
    const client = slowClient(operation === 'reference' ? 'AssetVersion' : 'Asset');
    const delayed = createAssetService(client, { uploadDir: fixture.uploads });
    try {
      const work = operation === 'update' ? delayed.update({ userId }, asset.id, { name: 'Must not persist' })
        : operation === 'recycle' ? delayed.recycle({ userId }, asset.id)
          : delayed.createReference({ userId }, { assetVersionId: asset.versions[0].id, role: 'product-subject' });
      await expect(work).rejects.toMatchObject({ statusCode: 409 });
      expect(await db.asset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({ name: 'Before deadline', deletedAt: null });
      expect(await db.assetReference.count({ where: { assetVersionId: asset.versions[0].id } })).toBe(0);
      expect(assetFiles(fixture)).toEqual(files);
      // The caller can deliberately retry with a new transaction; no implicit double-use.
      if (operation === 'update') expect((await service.update({ userId }, asset.id, { name: 'Retried' })).name).toBe('Retried');
      else if (operation === 'recycle') await service.recycle({ userId }, asset.id);
      else expect((await service.createReference({ userId }, { assetVersionId: asset.versions[0].id, role: 'product-subject' })).assetVersionId).toBe(asset.versions[0].id);
    } finally { await client.$disconnect(); }
  });
});
