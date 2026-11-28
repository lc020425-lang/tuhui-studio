import type { GeneratedVideo, Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { withDatabaseRetry } from '../../utils/databaseRetry';
import { reserveGenerationSlot, withGenerationQuotaTransaction } from '../../services/generationQuota';

export async function findVideoSubmission(userId: string, requestKey: string | null, requestHash: string): Promise<GeneratedVideo | null> {
  if (!requestKey) return null;
  const existing = await prisma.generatedVideo.findFirst({ where: { userId, requestKey } });
  if (existing && existing.requestHash !== requestHash) throw new HttpError(409, '相同幂等键的视频参数不同');
  return existing;
}

export async function queueVideoSubmission(data: Prisma.GeneratedVideoUncheckedCreateInput): Promise<GeneratedVideo> {
  return withGenerationQuotaTransaction('Queue video generation', async tx => {
    const createdAt = new Date();
    await reserveGenerationSlot(tx, data.userId, 'video', createdAt);
    return tx.generatedVideo.create({ data: { ...data, createdAt } });
  });
}

export async function claimVideoSubmission(
  id: string,
  userId: string,
  owner: string,
  options?: { leaseMs?: number; markInProgress?: boolean },
): Promise<boolean> {
  const leaseMs = options?.leaseMs ?? 5 * 60_000;
  const claimed = await withDatabaseRetry('Claim video submission', () => prisma.generatedVideo.updateMany({
    where: { id, userId, acceptanceState: 'not_submitted', status: 'queued' },
    data: {
      acceptanceState: 'submitting',
      submissionOwner: owner,
      submissionLeaseUntil: new Date(Date.now() + leaseMs),
      ...(options?.markInProgress ? { status: 'in_progress', progress: 10 } : {}),
    },
  }));
  return claimed.count === 1;
}

export async function acceptVideoSubmission(id: string, userId: string, owner: string, remote: { taskId: string; videoId: string }): Promise<boolean> {
  const accepted = await withDatabaseRetry('Persist video acceptance identifiers', () => prisma.generatedVideo.updateMany({
    where: { id, userId, submissionOwner: owner, acceptanceState: { in: ['submitting', 'unknown_acceptance'] }, status: { in: ['queued', 'in_progress'] } },
    data: { acceptanceState: 'accepted', submissionOwner: null, submissionLeaseUntil: null, providerRequestId: remote.taskId || remote.videoId || null, remoteTaskId: remote.taskId, remoteVideoId: remote.videoId },
  }));
  return accepted.count === 1;
}
