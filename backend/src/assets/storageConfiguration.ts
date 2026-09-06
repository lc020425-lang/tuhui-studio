import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { HttpError } from '../utils/httpError';
import { isTransientDatabaseError } from '../utils/databaseRetry';

// Internal SiteConfig keys, deliberately NOT writable through generic settings.
export const ASSET_STORAGE_ROOT_KEY = 'asset_storage_root';
export const ASSET_STORAGE_COORDINATION_KEY = 'asset_storage_coordination';
export interface AssetStorageOptions {
  /** Deployment fallback only; persisted upload_dir and an existing pin take precedence. */
  uploadDir?: string | (() => string);
}
function fallbackRoot(options: AssetStorageOptions): string {
  const fallback = typeof options.uploadDir === 'function' ? options.uploadDir() : options.uploadDir;
  return path.resolve(fallback || process.env.UPLOAD_DIR || './uploads');
}
function pinnedRoot(value: string): string {
  if (!value || !path.isAbsolute(value)) throw new HttpError(409, 'Asset storage pin is invalid; explicit storage recovery is required');
  return path.resolve(value);
}

/** Take SQLite's writer reservation BEFORE any config read. A read-first deferred
 * transaction (or a process-local mutex) cannot coordinate independent processes.
 * Only DB configuration work / bounded directory preparation belongs in this lock,
 * never image decoding or blob writes. Busy/expired transactions are retryable 409s.
 */
async function coordinated<T>(db: PrismaClient, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await db.$transaction(async tx => {
      await tx.$executeRaw`INSERT INTO "SiteConfig" ("id", "key", "value", "updatedAt")
        VALUES (${randomUUID()}, ${ASSET_STORAGE_COORDINATION_KEY}, '1', ${new Date()})
        ON CONFLICT("key") DO UPDATE SET "updatedAt" = excluded."updatedAt"`;
      return work(tx);
    });
  } catch (error) {
    if (isTransientDatabaseError(error) || (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2028'].includes(error.code))) {
      throw new HttpError(409, 'Storage configuration changed concurrently; retry the operation');
    }
    throw error;
  }
}

/** Resolve lazily, from the DB rather than the process-local image-storage cache.
 * Commit the immutable pin before the caller may touch original/preview files.
 * A failed upload retains the pin: compensation never silently releases it.
 */
export async function resolveAssetStorageRoot(db: PrismaClient, options: AssetStorageOptions = {}): Promise<string> {
  // Pins cannot be changed through application writers. Read an existing pin
  // without serializing every thumbnail request behind the SQLite writer.
  const existing = await db.siteConfig.findUnique({ where: { key: ASSET_STORAGE_ROOT_KEY } });
  if (existing) return pinnedRoot(existing.value);
  // Recheck after acquiring the writer reservation: another instance may win.
  return coordinated(db, async tx => {
    const pin = await tx.siteConfig.findUnique({ where: { key: ASSET_STORAGE_ROOT_KEY } });
    if (pin) return pinnedRoot(pin.value);
    const configured = await tx.siteConfig.findUnique({ where: { key: 'upload_dir' } });
    const fallback = fallbackRoot(options);
    const root = configured?.value.trim() ? path.resolve(configured.value.trim()) : fallback;
    await assertLegacyRoot(tx, root, fallback);
    await tx.siteConfig.create({ data: { key: ASSET_STORAGE_ROOT_KEY, value: root } });
    return root;
  });
}

function sameRoot(left: string, right: string): boolean {
  const normalize = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  return normalize(left) === normalize(right);
}

/** Pre-fix app instances captured the deployment fallback before bootstrap. With
 * existing unpinned rows and differing roots there is no recorded locator proving
 * where those bytes live. Never pin a guess, scan directories, or rewrite keys.
 * Matching legacy roots can be adopted; ambiguous installations require recovery.
 */
async function assertLegacyRoot(tx: Prisma.TransactionClient, root: string, legacyRoot: string): Promise<void> {
  if (!sameRoot(root, legacyRoot) && await tx.assetVersion.findFirst({ select: { id: true } })) {
    throw new HttpError(409, 'Existing assets have no storage pin and the configured root differs from the legacy root; explicit storage recovery is required');
  }
}
/** The generic SiteConfig writer uses the SAME SQLite reservation as first IO.
 * Reject relocation before any directory preparation or settings mutation. Keep
 * the whole batch atomic, including unrelated settings supplied with upload_dir.
 */
export async function saveSiteConfigWithAssetRootGuard(
  db: PrismaClient,
  updates: Readonly<Record<string, string>>,
  prepare: () => Promise<void> = async () => {},
): Promise<void> {
  const proposed = { ...updates };
  if (ASSET_STORAGE_ROOT_KEY in proposed || ASSET_STORAGE_COORDINATION_KEY in proposed) {
    throw new HttpError(400, 'Internal asset storage configuration is not writable');
  }
  await coordinated(db, async tx => {
    if ('upload_dir' in proposed) {
      const fallback = fallbackRoot({});
      const nextRoot = proposed.upload_dir.trim() ? path.resolve(proposed.upload_dir.trim()) : fallback;
      const pin = await tx.siteConfig.findUnique({ where: { key: ASSET_STORAGE_ROOT_KEY } });
      if (!pin) await assertLegacyRoot(tx, nextRoot, fallback);
      if (pin && !sameRoot(pinnedRoot(pin.value), nextRoot)) {
        throw new HttpError(409, 'Upload directory is pinned by asset storage; relocation requires an explicit offline migration');
      }
    }
    await prepare();
    for (const [key, value] of Object.entries(proposed)) {
      await tx.siteConfig.upsert({ where: { key }, update: { value }, create: { key, value } });
    }
  });
}