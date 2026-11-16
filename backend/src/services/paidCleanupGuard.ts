import type { Prisma } from '@prisma/client';
import { HttpError } from '../utils/httpError';

type Db = Pick<Prisma.TransactionClient, 'generatedImage'>;

/** A reviewed task is terminal; accepted is NOT necessarily archived, and a
 * legacy uncertain task may have no journal at all. This read runs in the same
 * serializable transaction as SET NULL on image ownership. Keep all evidence. */
export async function assertPaidRowsResolved(db: Db, userId: string): Promise<void> {
  const blocked = await db.generatedImage.findFirst({
    where: { userId, OR: [
      { status: { in: ['pending', 'running', 'needs_review'] } },
      { paidDispatch: { is: { state: { in: ['prepared', 'sending', 'unknown'] } } }, paidReview: { is: null } },
    ] }, select: { id: true },
  });
  if (blocked) throw new HttpError(409, '账号仍有生成中或待核对的图片请求；请先完成核对，再删除账号');
}

/** Do not unlink files before knowing a hard delete is legal. Atomically claim
 * only terminal, non-journaled work. Paid records can be unpublished/discarded
 * through lifecycle/retention; hard-deleting their financial evidence is not a
 * media management operation. Errors (including missing schema) fail closed. */
export async function claimImageForHardDeletion(db: Db, id: string) {
  const eligible = { id, status: { in: ['completed', 'failed', 'deleting'] },
    paidDispatch: { is: null }, paidReview: { is: null } };
  try {
    return await db.generatedImage.update({ where: eligible, data: { status: 'deleting', isPublic: false },
      select: { id: true, imageUrl: true, thumbnailUrl: true, storageDir: true } });
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'P2025')) throw error;
    const row = await db.generatedImage.findUnique({ where: { id }, select: { id: true } });
    if (!row) throw new HttpError(404, 'Not found');
    throw new HttpError(409, '任务尚未结束或关联付费核对记录，不能永久删除');
  }
}
