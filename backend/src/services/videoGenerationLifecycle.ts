import { randomUUID } from 'crypto';
import type { GeneratedVideo } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { withDatabaseRetry } from '../utils/databaseRetry';
import { releaseGenerationSlot } from './generationQuota';

export interface VideoPollLease {
  userId: string;
  pollOwner: string;
  pollEpoch: number;
}

export function videoLeaseWhere(lease: VideoPollLease) {
  return { ...lease, pollLeaseUntil: { gt: new Date() } };
}

export async function acquireVideoPollLease(video: GeneratedVideo): Promise<VideoPollLease | null> {
  const now = new Date();
  const pollOwner = randomUUID();
  return withDatabaseRetry('Acquire video poll lease', () => prisma.$transaction(async tx => {
    const changed = await tx.generatedVideo.updateMany({
      where: {
        id: video.id,
        userId: video.userId,
        status: { in: ['queued', 'in_progress', 'completed'] },
        OR: [{ pollLeaseUntil: null }, { pollLeaseUntil: { lte: now } }],
      },
      data: { pollOwner, pollLeaseUntil: new Date(now.getTime() + 180_000), pollEpoch: { increment: 1 } },
    });
    if (!changed.count) return null;
    const current = await tx.generatedVideo.findFirst({ where: { id: video.id, userId: video.userId, pollOwner } });
    return current ? { userId: current.userId, pollOwner, pollEpoch: current.pollEpoch } : null;
  }));
}

export async function releaseVideoPollLease(id: string, lease: VideoPollLease): Promise<void> {
  await withDatabaseRetry('Release video poll lease', () => prisma.generatedVideo.updateMany({
    where: { id, ...lease },
    data: { pollOwner: null, pollLeaseUntil: null },
  }));
}

export async function markVideoAcceptanceUnknown(id: string, userId: string, submissionOwner: string): Promise<GeneratedVideo | null> {
  try {
    await withDatabaseRetry('Record unknown video acceptance', () => prisma.generatedVideo.updateMany({
      where: { id, userId, status: { in: ['queued', 'in_progress'] }, submissionOwner, acceptanceState: { in: ['submitting', 'unknown_acceptance'] } },
      data: { acceptanceState: 'unknown_acceptance', error: '供应商受理结果暂不确定，请等待核对，不要重新提交' },
    }));
  } catch {
    // The remote call may already have been accepted. If this CAS fails, keep the
    // durable submitting row visible so recovery can reconcile it; never refund.
    return prisma.generatedVideo.findFirst({ where: { id, userId } }).catch(() => null);
  }
  return prisma.generatedVideo.findFirst({ where: { id, userId } }).catch(() => null);
}

/** 只有确定拒绝或供应商明确失败才能退款；同一任务的终态 CAS 确保至多一次。 */
export async function failVideoGeneration(
  id: string,
  message: string,
  remote: { remoteTaskId?: string; remoteVideoId?: string; progress?: number } = {},
  guard: { userId?: string; lease?: VideoPollLease; definitive?: boolean; onlyUnsubmitted?: boolean } = {},
): Promise<GeneratedVideo | null> {
  return withDatabaseRetry('Compensate failed video generation', () => prisma.$transaction(async tx => {
    const video = await tx.generatedVideo.findFirst({
      where: { id, ...(guard.userId ? { userId: guard.userId } : {}), ...(guard.lease ? videoLeaseWhere(guard.lease) : {}) },
      select: { status: true, userId: true, createdAt: true, acceptanceState: true },
    });
    if (!video || !['queued', 'in_progress'].includes(video.status) || guard.onlyUnsubmitted && video.acceptanceState !== 'not_submitted') return null;
    if (!guard.definitive && ['submitting', 'unknown_acceptance'].includes(video.acceptanceState)) return null;
    const changed = await tx.generatedVideo.updateMany({
      where: { id, userId: video.userId, status: video.status, ...(guard.onlyUnsubmitted ? {acceptanceState:'not_submitted'} : {}), ...(guard.lease ? videoLeaseWhere(guard.lease) : {}) },
      data: { ...remote, status: 'failed', acceptanceState: remote.remoteTaskId || remote.remoteVideoId ? 'reconciled' : 'rejected', error: message, completedAt: new Date() },
    });
    if (!changed.count) return null;
    await releaseGenerationSlot(tx, video.userId, video.createdAt);
    return tx.generatedVideo.findUnique({ where: { id } });
  }));
}
