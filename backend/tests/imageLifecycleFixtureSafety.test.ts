import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { allocateImageFixture, fixtureImage, initializeImageFixture, resetImageFixture } from './imageLifecycleFixture';

const clients: PrismaClient[] = [];
function ownedFixture() {
  const allocation = allocateImageFixture();
  const databasePath = path.join(allocation.root, 'fixture.db');
  // The pre-fix allocator did not create the file. Both versions are tested only
  // against this newly allocated directory, never a foreign database.
  if (!existsSync(databasePath)) writeFileSync(databasePath, '', { flag: 'wx' });
  const db = new PrismaClient({ datasources: { db: { url: allocation.databaseUrl } }, log: [] });
  clients.push(db);
  return { ...allocation, databasePath, db };
}
function sqlSpies(db: PrismaClient, reportedPath: string) {
  return {
    query: vi.spyOn(db, '$queryRawUnsafe').mockResolvedValue([{ seq: 0, name: 'main', file: reportedPath }]),
    ddl: vi.spyOn(db, '$executeRawUnsafe').mockResolvedValue(0),
    favorites: vi.spyOn(db.galleryFavorite, 'deleteMany').mockResolvedValue({ count: 0 }),
    images: vi.spyOn(db.generatedImage, 'deleteMany').mockResolvedValue({ count: 0 }),
    groups: vi.spyOn(db.galleryGroup, 'deleteMany').mockResolvedValue({ count: 0 }),
    users: vi.spyOn(db.user, 'deleteMany').mockResolvedValue({ count: 0 }),
  };
}
function expectNoDeletes(spies: ReturnType<typeof sqlSpies>) {
  for (const operation of [spies.favorites, spies.images, spies.groups, spies.users]) expect(operation).not.toHaveBeenCalled();
}
function expectNoSql(spies: ReturnType<typeof sqlSpies>) {
  expect(spies.query).not.toHaveBeenCalled();
  expect(spies.ddl).not.toHaveBeenCalled();
  expectNoDeletes(spies);
}
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { await Promise.all(clients.map(db => db.$disconnect())); });

describe('image fixture allocation and client-binding safety', () => {
  it('rejects an unregistered prefix-matching URL before any SQL', async () => {
    const owned = ownedFixture();
    const spies = sqlSpies(owned.db, owned.databasePath);
    const fabricated = `file:${path.join(owned.root, 'never-allocated.db').replace(/\\/g, '/')}`;
    process.env.DATABASE_URL = fabricated;
    await expect(initializeImageFixture(owned.db, fabricated)).rejects.toThrow();
    expectNoSql(spies);
  });

  it('rejects noncanonical aliases of an allocated URL before any SQL', async () => {
    const owned = ownedFixture();
    const spies = sqlSpies(owned.db, owned.databasePath);
    const alias = `file:${owned.root.replace(/\\/g, '/')}/../${path.basename(owned.root)}/fixture.db`;
    process.env.DATABASE_URL = alias;
    await expect(initializeImageFixture(owned.db, alias)).rejects.toThrow();
    expectNoSql(spies);
  });

  it('rejects reset of an uninitialized client before queries or deletes', async () => {
    const owned = ownedFixture();
    const spies = sqlSpies(owned.db, owned.databasePath);
    await expect(resetImageFixture(owned.db)).rejects.toThrow();
    expectNoSql(spies);
  });

  it('checks actual database_list before DDL and rejects a different owned target', async () => {
    const expected = ownedFixture();
    const different = ownedFixture();
    process.env.DATABASE_URL = expected.databaseUrl;
    const spies = sqlSpies(expected.db, different.databasePath);
    await expect(initializeImageFixture(expected.db, expected.databaseUrl)).rejects.toThrow();
    expect(spies.query).toHaveBeenCalledWith('PRAGMA database_list');
    expect(spies.ddl).not.toHaveBeenCalled();
    expectNoDeletes(spies);
  });

  it('does not authorize reset after initialization fails partway through DDL', async () => {
    const owned = ownedFixture();
    const spies = sqlSpies(owned.db, owned.databasePath);
    spies.ddl.mockResolvedValueOnce(0).mockRejectedValueOnce(new Error('fixture DDL failure'));
    await expect(initializeImageFixture(owned.db, owned.databaseUrl)).rejects.toThrow('fixture DDL failure');
    spies.query.mockClear();
    spies.ddl.mockClear();
    await expect(resetImageFixture(owned.db)).rejects.toThrow();
    expectNoSql(spies);
  });

  it('binds initialization to the client object, not just an allocated URL', async () => {
    const owned = ownedFixture();
    const originalSpies = sqlSpies(owned.db, owned.databasePath);
    await initializeImageFixture(owned.db, owned.databaseUrl);
    expect(originalSpies.ddl).toHaveBeenCalledTimes(5); // UserRole joins the four containment-fixture tables.
    const otherClient = new PrismaClient({ datasources: { db: { url: owned.databaseUrl } }, log: [] });
    clients.push(otherClient);
    const spies = sqlSpies(otherClient, owned.databasePath);
    await expect(resetImageFixture(otherClient)).rejects.toThrow();
    expectNoSql(spies);
  });

  it('rechecks the actual database target before resetting an initialized client', async () => {
    const owned = ownedFixture();
    const different = ownedFixture();
    process.env.DATABASE_URL = owned.databaseUrl;
    const spies = sqlSpies(owned.db, owned.databasePath);
    await initializeImageFixture(owned.db, owned.databaseUrl);
    spies.ddl.mockClear();
    spies.query.mockClear().mockResolvedValue([{ seq: 0, name: 'main', file: different.databasePath }]);
    await expect(resetImageFixture(owned.db)).rejects.toThrow();
    expect(spies.query).toHaveBeenCalledWith('PRAGMA database_list');
    expect(spies.ddl).not.toHaveBeenCalled();
    expectNoDeletes(spies);
  });

  it('does not treat a changed DATABASE_URL as authority to reset an initialized client', async () => {
    const owned = ownedFixture();
    const spies = sqlSpies(owned.db, owned.databasePath);
    await initializeImageFixture(owned.db, owned.databaseUrl);
    const different = ownedFixture();
    process.env.DATABASE_URL = different.databaseUrl;
    spies.query.mockClear(); spies.ddl.mockClear();
    await expect(resetImageFixture(owned.db)).rejects.toThrow();
    expectNoSql(spies);
  });

  it('rejects replacement of the allocated database file before opening it', async () => {
    const owned = ownedFixture();
    const spies = sqlSpies(owned.db, owned.databasePath);
    // Both paths are individual files in this fresh owned allocation, and the
    // client has never connected. The original is retained, not deleted.
    renameSync(owned.databasePath, path.join(owned.root, 'original-allocated.db'));
    writeFileSync(owned.databasePath, '', { flag: 'wx' });
    await expect(initializeImageFixture(owned.db, owned.databaseUrl)).rejects.toThrow();
    expectNoSql(spies);
  });

  it('rejects attached or missing main databases before creating fixture tables', async () => {
    const owned = ownedFixture();
    const different = ownedFixture();
    process.env.DATABASE_URL = owned.databaseUrl;
    const spies = sqlSpies(owned.db, owned.databasePath);
    spies.query.mockResolvedValueOnce([
      { seq: 0, name: 'main', file: owned.databasePath },
      { seq: 2, name: 'attached', file: different.databasePath },
    ]);
    await expect(initializeImageFixture(owned.db, owned.databaseUrl)).rejects.toThrow();
    spies.query.mockResolvedValueOnce([]);
    await expect(initializeImageFixture(owned.db, owned.databaseUrl)).rejects.toThrow();
    expect(spies.ddl).not.toHaveBeenCalled();
    expectNoDeletes(spies);
  });

  it('initializes and resets only synthetic data in a fresh owned real SQLite fixture', async () => {
    const owned = ownedFixture();
    await initializeImageFixture(owned.db, owned.databaseUrl);
    await owned.db.user.create({ data: { username: 'guard-synthetic-user', password: 'not-a-login-password' } });
    expect(await owned.db.user.count()).toBe(1);
    await resetImageFixture(owned.db);
    expect(await owned.db.user.count()).toBe(0);
  });

  it('rejects fixture inserts from an uninitialized client before any SQL', async () => {
    const owned = ownedFixture();
    const spies = sqlSpies(owned.db, owned.databasePath);
    const insert = vi.spyOn(owned.db.generatedImage, 'create').mockRejectedValue(new Error('Unexpected fixture insert'));
    await expect(fixtureImage(owned.db, owned.uploads, null)).rejects.toThrow();
    expect(insert).not.toHaveBeenCalled();
    expectNoSql(spies);
  });
});
