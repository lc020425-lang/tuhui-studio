import { afterAll, expect, it, vi } from 'vitest';
await vi.hoisted(async () => (await import('./databaseFixture')).allocateDatabaseFixture());
import { prisma } from '../src/utils/prisma';
import { identityWrite } from '../src/identity/transaction';

afterAll(async () => { await prisma.$disconnect(); });

it('the runtime client completes concurrent SQLite writes without starving an active transaction', async () => {
  const before = await prisma.identityWriteLock.findUniqueOrThrow({ where: { id: 'identity' } });
  const revisions = await Promise.all(Array.from({ length: 4 }, () => identityWrite(prisma, async tx => {
    await tx.user.count();
    const row = await tx.identityWriteLock.findUniqueOrThrow({ where: { id: 'identity' } });
    await tx.imageJob.count();
    return row.revision;
  })));
  expect(revisions.sort((a, b) => a - b)).toEqual([1, 2, 3, 4].map(offset => before.revision + offset));
}, 5_000);
