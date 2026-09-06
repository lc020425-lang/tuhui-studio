import { afterAll, expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./assetsFixture')).allocateAssetsFixture(false));
import { PrismaClient } from '@prisma/client';
import { migrateAssetsFixture } from './assetsFixture';
const db = new PrismaClient({ datasources: { db: { url: fixture.databaseUrl } } });
afterAll(async () => { await db.$disconnect(); });
it('upgrades checked repository migrations with history without changing existing scalar records or importing generated images', async () => {
  const owner = await db.user.create({ data: { username: 'legacy-fixture', password: 'not-login' } });
  const legacy = await db.generatedImage.create({ data: { userId: owner.id, provider: 'fixture', model: 'fixture', prompt: 'legacy', imageUrl: '/uploads/legacy.png', lifecycle: 'kept', isPublic: false } });
  const admin = await db.admin.create({ data: { username: owner.username, password: 'not-login' } });
  await db.$disconnect();
  migrateAssetsFixture(fixture, true);
  const reconnect = new PrismaClient({ datasources: { db: { url: fixture.databaseUrl } } });
  try {
    expect(await reconnect.user.findUnique({ where: { id: owner.id } })).toEqual(owner);
    expect(await reconnect.admin.findUnique({ where: { id: admin.id } })).toEqual(admin);
    expect(await reconnect.generatedImage.findUnique({ where: { id: legacy.id } })).toEqual(legacy);
    expect(await reconnect.asset.count()).toBe(0);
    expect(await reconnect.assetVersion.count()).toBe(0);
    expect(await reconnect.assetReference.count()).toBe(0);
    expect(await reconnect.$queryRaw`PRAGMA foreign_key_check`).toEqual([]);
  } finally { await reconnect.$disconnect(); }
}, 60_000);
