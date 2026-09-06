import { Prisma, PrismaClient } from '@prisma/client';
import { HttpError } from '../utils/httpError';
import { IdentityActor } from './types';
// Reserve SQLite's writer before reading authorization/counts. Every retry is a new
// rolled-back transaction, never an independently committed part of a mutation.
export async function identityWrite<T>(db: PrismaClient, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(async tx => {
        await tx.identityWriteLock.update({ where: { id: 'identity' }, data: { revision: { increment: 1 } } });
        return work(tx);
      }, { maxWait: 5000, timeout: 10000 });
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
      if (!['P1008', 'P2034'].includes(String(code)) || attempt >= 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 30 * (attempt + 1)));
    }
  }
}
export async function requireCurrentAccount(tx: Prisma.TransactionClient, actor: IdentityActor, admin = false) {
  const user = await tx.user.findUnique({ where: { id: actor.userId }, include: { roles: true } });
  if (!user || !user.isActive || user.tokenVersion !== actor.tokenVersion) throw new HttpError(401, 'Your session is no longer active. Please sign in again');
  if (admin && !user.roles.some(row => row.role === 'admin')) throw new HttpError(403, 'Administrator role required');
  return user;
}
