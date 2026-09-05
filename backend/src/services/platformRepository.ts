import type { PlatformData, PlatformRecord, PlatformRepository } from '../routes/commercePlatforms';

export interface PlatformTransaction {
  commercePlatform: {
    findMany(args: { where: { isActive?: boolean }; orderBy: Array<{ sortOrder?: 'asc'; name?: 'asc' }> }): Promise<PlatformRecord[]>;
    create(args: { data: PlatformData }): Promise<PlatformRecord>;
    updateMany(args: { where: { id: string; rulesVersion: number }; data: PlatformData & { rulesVersion: { increment: number } } }): Promise<{ count: number }>;
    findUnique(args: { where: { id: string } }): Promise<PlatformRecord | null>;
  };
}
export interface PlatformDatabase extends PlatformTransaction {
  $transaction<T>(work: (transaction: PlatformTransaction) => Promise<T>): Promise<T>;
}

// Structural adapter for Prisma, injected to avoid constructing a production
// client during tests. All edits bump the revision, including rename/disable.
export function createPlatformRepository(database: PlatformDatabase): PlatformRepository {
  return {
    list(activeOnly) {
      return database.commercePlatform.findMany({
        where: activeOnly ? { isActive: true } : {},
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      });
    },
    create(data) {
      return database.commercePlatform.create({ data });
    },
    update(id, expectedVersion, data) {
      return database.$transaction(async tx => {
        const updated = await tx.commercePlatform.updateMany({
          where: { id, rulesVersion: expectedVersion },
          data: { ...data, rulesVersion: { increment: 1 } },
        });
        if (updated.count !== 1) return null;
        return tx.commercePlatform.findUnique({ where: { id } });
      });
    },
  };
}
