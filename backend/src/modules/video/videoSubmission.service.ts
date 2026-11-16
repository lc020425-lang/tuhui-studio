import type { GeneratedVideo, Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { withDatabaseRetry } from '../../utils/databaseRetry';
import { attachVideoChannelPin } from '../../services/videoChannelPin';
import { reserveGenerationSlot, withGenerationQuotaTransaction } from '../../services/generationQuota';

export async function findVideoSubmission(userId: string, requestKey: string | null, requestHash: string): Promise<GeneratedVideo | null> {
  if (!requestKey) return null;
  const existing = await prisma.generatedVideo.findFirst({ where: { userId, requestKey } });
  if (existing && existing.requestHash !== requestHash) throw new HttpError(409, '相同幂等键的视频参数不同');
  return existing;
}

export async function queueVideoSubmission(data: Prisma.GeneratedVideoUncheckedCreateInput, channelRevision?: string): Promise<GeneratedVideo> {
  return withGenerationQuotaTransaction('Queue video generation', async tx => {
    const createdAt = new Date();
    await reserveGenerationSlot(tx, data.userId, 'video', createdAt);
    const video = await tx.generatedVideo.create({ data: { ...data, createdAt } });
    await attachVideoChannelPin(tx, video.id, channelRevision);
    return video;
  });
}

export async function claimVideoSubmission(id: string, userId: string): Promise<boolean> {
  const claimed = await withDatabaseRetry('Claim video submission', () => prisma.generatedVideo.updateMany({
    where: { id, userId, acceptanceState: 'not_submitted', status: 'queued' },
    data: { acceptanceState: 'submitting' },
  }));
  return claimed.count === 1;
}

export async function acceptVideoSubmission(id: string, userId: string, remote: { taskId: string; videoId: string }): Promise<boolean> {
  const accepted = await withDatabaseRetry('Persist video acceptance identifiers', () => prisma.generatedVideo.updateMany({
    where: { id, userId, acceptanceState: { in: ['submitting', 'unknown_acceptance'] }, status: { in: ['queued', 'in_progress'] } },
    data: { acceptanceState: 'accepted', providerRequestId: remote.taskId || remote.videoId || null, remoteTaskId: remote.taskId, remoteVideoId: remote.videoId },
  }));
  return accepted.count === 1;
}
