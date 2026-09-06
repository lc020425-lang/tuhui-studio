import { lstatSync, mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PrismaClient, Prisma } from '@prisma/client';

type FileIdentity = Readonly<{ dev: bigint; ino: bigint }>;
interface FixtureAllocation {
  readonly root: string;
  readonly uploads: string;
  readonly databasePath: string;
  readonly databaseUrl: string;
  readonly rootIdentity: FileIdentity;
  readonly databaseIdentity: FileIdentity;
}

// A matching prefix or an environment variable is NOT ownership evidence.
// Only this module can register allocations or authorize an initialized client.
const allocations = new Map<string, FixtureAllocation>();
const initializedClients = new WeakMap<PrismaClient, FixtureAllocation>();
const initializingClients = new WeakSet<PrismaClient>();

function pathKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function assertOwnedFiles(allocation: FixtureAllocation): void {
  const root = lstatSync(allocation.root, { bigint: true });
  if (!root.isDirectory() || root.isSymbolicLink()
    || root.dev !== allocation.rootIdentity.dev || root.ino !== allocation.rootIdentity.ino
    || pathKey(realpathSync(allocation.root)) !== pathKey(allocation.root)) {
    throw new Error('Registered fixture directory changed');
  }
  const database = lstatSync(allocation.databasePath, { bigint: true });
  if (!database.isFile() || database.isSymbolicLink() || database.nlink !== 1n
    || database.dev !== allocation.databaseIdentity.dev || database.ino !== allocation.databaseIdentity.ino
    || pathKey(realpathSync(allocation.databasePath)) !== pathKey(allocation.databasePath)) {
    throw new Error('Registered fixture database changed');
  }
}

function registeredAllocation(databaseUrl: string): FixtureAllocation {
  const allocation = allocations.get(databaseUrl);
  if (!allocation || process.env.NODE_ENV !== 'test' || process.env.LOG_TO_FILES !== 'false'
    || process.env.DATABASE_URL !== allocation.databaseUrl) {
    throw new Error('Registered disposable fixture required');
  }
  assertOwnedFiles(allocation);
  return allocation;
}

function initializedAllocation(db: PrismaClient): FixtureAllocation {
  const allocation = initializedClients.get(db);
  if (!allocation) throw new Error('Successfully initialized fixture client required');
  return registeredAllocation(allocation.databaseUrl);
}

async function verifyDatabaseTarget(db: PrismaClient, allocation: FixtureAllocation): Promise<void> {
  // Validate our own allocation BEFORE issuing even read-only SQL. Compare the
  // returned path lexically first; never realpath/stat a driver-reported foreign path.
  registeredAllocation(allocation.databaseUrl);
  const databases = await db.$queryRawUnsafe<Array<{ name: string; file: string }>>('PRAGMA database_list');
  const main = Array.isArray(databases) ? databases.filter(row => row?.name === 'main') : [];
  if (main.length !== 1 || typeof main[0].file !== 'string' || !path.isAbsolute(main[0].file)
    || pathKey(main[0].file) !== pathKey(allocation.databasePath)
    || databases.some(row => row?.name !== 'main' && !(row?.name === 'temp' && row.file === ''))) {
    throw new Error('Prisma database target does not match the registered fixture');
  }
  registeredAllocation(allocation.databaseUrl);
}

export function allocateImageFixture() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'drawing-image-containment-')));
  const uploads = path.join(root, 'uploads');
  mkdirSync(path.join(uploads, 'thumbnails'), { recursive: true });
  const databasePath = path.join(root, 'fixture.db');
  // Exclusive creation establishes file identity before Prisma can open anything.
  writeFileSync(databasePath, '', { flag: 'wx' });
  const databaseUrl = `file:${databasePath.replace(/\\/g, '/')}`;
  const allocation: FixtureAllocation = Object.freeze({
    root, uploads, databasePath, databaseUrl,
    rootIdentity: lstatSync(root, { bigint: true }),
    databaseIdentity: lstatSync(databasePath, { bigint: true }),
  });
  allocations.set(databaseUrl, allocation);
  process.env.NODE_ENV = 'test';
  process.env.LOG_TO_FILES = 'false';
  process.env.DATABASE_URL = databaseUrl;
  process.env.UPLOAD_DIR = uploads;
  process.env.JWT_SECRET = randomUUID();
  return { root, uploads, databaseUrl };
}

// A real SQLite subset of the existing schema, NOT a migration acceptance test.
// No app bootstrap, seed scripts, external DB, credentials, or generated test client.
export async function initializeImageFixture(db: PrismaClient, databaseUrl: string) {
  const allocation = registeredAllocation(databaseUrl);
  if (initializedClients.has(db) || initializingClients.has(db)) throw new Error('Fixture client already initialized or initializing');
  initializingClients.add(db);
  try {
    await verifyDatabaseTarget(db, allocation);
    await db.$executeRawUnsafe(`CREATE TABLE "User" (
      id TEXT PRIMARY KEY NOT NULL, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL,
      tokenVersion INTEGER NOT NULL DEFAULT 0, isActive BOOLEAN NOT NULL DEFAULT true,
      identityRevision INTEGER NOT NULL DEFAULT 1, isBootstrap BOOLEAN NOT NULL DEFAULT false,
      dailyGenerationQuota INTEGER NOT NULL DEFAULT 50,
      canUseWorkspace BOOLEAN NOT NULL DEFAULT true, canUseProductTools BOOLEAN NOT NULL DEFAULT true,
      canUseProductSuite BOOLEAN NOT NULL DEFAULT true, canUseGallery BOOLEAN NOT NULL DEFAULT true,
      canUseSharedPresets BOOLEAN NOT NULL DEFAULT true,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updatedAt DATETIME NOT NULL
    )`);
    await db.$executeRawUnsafe(`CREATE TABLE "UserRole" (userId TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE, role TEXT NOT NULL, createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(userId,role))`);
    await db.$executeRawUnsafe(`CREATE TABLE "GalleryGroup" (
      id TEXT PRIMARY KEY NOT NULL, userId TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
      name TEXT NOT NULL, coverImageId TEXT NOT NULL,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updatedAt DATETIME NOT NULL
    )`);
    await db.$executeRawUnsafe(`CREATE TABLE "GeneratedImage" (
      id TEXT PRIMARY KEY NOT NULL, prompt TEXT NOT NULL, negPrompt TEXT NOT NULL DEFAULT '',
      provider TEXT NOT NULL, model TEXT NOT NULL, style TEXT NOT NULL DEFAULT 'default',
      width INTEGER NOT NULL DEFAULT 1024, height INTEGER NOT NULL DEFAULT 1024,
      quality TEXT NOT NULL DEFAULT 'standard', imageUrl TEXT NOT NULL, thumbnailUrl TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'completed', error TEXT, diagnostics TEXT NOT NULL DEFAULT '{}',
      duration INTEGER NOT NULL DEFAULT 0, ipAddress TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT 'txt2img',
      sourceImageUrl TEXT NOT NULL DEFAULT '', storageDir TEXT NOT NULL DEFAULT '', accessToken TEXT NOT NULL DEFAULT '',
      isPublic BOOLEAN NOT NULL DEFAULT true, isFavorite BOOLEAN NOT NULL DEFAULT false, tags TEXT NOT NULL DEFAULT '',
      userId TEXT REFERENCES "User"(id) ON DELETE SET NULL,
      galleryGroupId TEXT REFERENCES "GalleryGroup"(id) ON DELETE SET NULL,
      lifecycle TEXT NOT NULL DEFAULT 'active', keptAt DATETIME, discardedAt DATETIME,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    await db.$executeRawUnsafe(`CREATE TABLE "GalleryFavorite" (
      id TEXT PRIMARY KEY NOT NULL, imageId TEXT NOT NULL REFERENCES "GeneratedImage"(id) ON DELETE CASCADE,
      visitorId TEXT NOT NULL, createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(imageId, visitorId)
    )`);
    initializedClients.set(db, allocation);
  } finally {
    initializingClients.delete(db);
  }
}

export async function resetImageFixture(db: PrismaClient) {
  const allocation = initializedAllocation(db);
  await verifyDatabaseTarget(db, allocation);
  await db.galleryFavorite.deleteMany();
  await db.generatedImage.deleteMany();
  await db.galleryGroup.deleteMany();
  await db.user.deleteMany();
}

export async function fixtureImage(db: PrismaClient, uploads: string, userId: string | null,
  overrides: Partial<Prisma.GeneratedImageUncheckedCreateInput> = {}) {
  const allocation = initializedAllocation(db);
  if (pathKey(uploads) !== pathKey(allocation.uploads) || pathKey(realpathSync(uploads)) !== pathKey(allocation.uploads)) {
    throw new Error('Registered fixture upload directory required');
  }
  await verifyDatabaseTarget(db, allocation);
  const id = randomUUID();
  const image = await db.generatedImage.create({ data: {
    id, userId, provider: 'test-provider', model: 'test-model', prompt: 'fixture image',
    imageUrl: `/uploads/${id}.png`, thumbnailUrl: `/uploads/thumbnails/${id}.webp`,
    storageDir: uploads, createdAt: new Date(Date.now() - 10 * 60_000),
    ...overrides,
  } });
  if (image.imageUrl) writeFileSync(path.join(uploads, path.basename(image.imageUrl)), 'test-original');
  if (image.thumbnailUrl) writeFileSync(path.join(uploads, 'thumbnails', path.basename(image.thumbnailUrl)), 'test-thumbnail');
  return image;
}
