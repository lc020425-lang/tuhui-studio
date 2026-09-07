import { PrismaClient } from '@prisma/client';
import { sqliteDatasourceUrl } from './sqliteConnection';

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

export const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({
    datasourceUrl: sqliteDatasourceUrl(process.env.DATABASE_URL),
    log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
    transactionOptions: {
      maxWait: 15_000,
      timeout: 15_000,
    },
  });

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;

/**
 * Apply production-grade SQLite pragmas for performance and reliability.
 * Safe to call multiple times; only meaningful for sqlite.
 * Uses $queryRawUnsafe because some PRAGMAs (e.g. journal_mode) return a row,
 * and Prisma's sqlite driver rejects $executeRawUnsafe when results are produced.
 */
export async function applySqlitePragmas(): Promise<void> {
  try {
    // These only affect sqlite; safe no-op on other providers.
    // journal_mode returns the active mode (e.g. 'wal'), so must query.
    await prisma.$queryRawUnsafe(`PRAGMA journal_mode = WAL;`);
    await prisma.$queryRawUnsafe(`PRAGMA synchronous = NORMAL;`);
    await prisma.$queryRawUnsafe(`PRAGMA busy_timeout = 5000;`);
    await prisma.$queryRawUnsafe(`PRAGMA temp_store = MEMORY;`);
    await prisma.$queryRawUnsafe(`PRAGMA cache_size = -64000;`); // ~64MB negative = pages
    await prisma.$queryRawUnsafe(`PRAGMA foreign_keys = ON;`);
  } catch (e) {
    // Non-fatal; log at debug level if available
    if (process.env.NODE_ENV !== 'production') {
      // eslint-disable-next-line no-console
      console.warn('SQLite PRAGMA application warning:', e);
    }
  }
}
