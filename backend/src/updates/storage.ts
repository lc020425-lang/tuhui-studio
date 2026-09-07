import type { PrismaClient } from '@prisma/client';
import { realpathSync } from 'node:fs';
import { posix } from 'node:path';

interface ReleaseStorageConfiguration {
  databaseUrl: string | undefined;
  imageDirectory: string;
  videoDirectory: string;
}
const contained = (directory: string) => directory.startsWith('/data/') && !directory.includes('\\') && posix.normalize(directory) === directory;

/** Release Compose persists /data, not arbitrary app paths or SiteConfig overrides.
 * Resolve existing paths as well as checking spelling to reject symlinks escaping that
 * mount. Historical nonempty directory values must also be provably persisted. This
 * is read-only: ambiguous/missing history is an operator blocker, never silently moved.
 */
export async function releaseStorageSafe(
  db: PrismaClient,
  configuration: ReleaseStorageConfiguration,
  resolveExistingPath: (directory: string) => string = realpathSync,
): Promise<boolean> {
  if (configuration.databaseUrl !== 'file:/data/app.db') return false;
  try {
    if (resolveExistingPath('/data') !== '/data' || resolveExistingPath('/data/app.db') !== '/data/app.db') return false;
    const safeDirectory = (directory: string) => contained(directory) && contained(resolveExistingPath(directory));
    if (!safeDirectory(configuration.imageDirectory) || !safeDirectory(configuration.videoDirectory)) return false;
    const history = await db.$queryRaw<Array<{ storageDir: string }>>`
      SELECT DISTINCT storageDir FROM GeneratedImage WHERE storageDir <> ''
      UNION SELECT DISTINCT storageDir FROM GeneratedVideo WHERE storageDir <> '' LIMIT 257
    `;
    // Bound filesystem checks during status polling. Unverifiable excessive history is unsafe.
    return history.length <= 256 && history.every(row => safeDirectory(row.storageDir));
  } catch { return false; }
}
