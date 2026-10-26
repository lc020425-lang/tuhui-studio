import type { GeneratedVideo } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { withDatabaseRetry } from '../utils/databaseRetry';
import { releaseGenerationSlot } from './generationQuota';

/**
 * Marks a non-terminal video task failed and refunds its quota exactly once.
 * A repeated failure notification returns null without touching the reservation.
 */
export async function failVideoGeneration(
  id: string,
  message: string,
  remote: { remoteTaskId?: string; remoteVideoId?: string; progress?: number } = {},
): Promise<GeneratedVideo | null> {
  return withDatabaseRetry('Compensate failed video generation', () => prisma.$transaction(async tx => {
    const video = await tx.generatedVideo.findUnique({
      where: { id },
      select: { status: true, userId: true, createdAt: true },
    });
    if (!video || !['queued', 'in_progress'].includes(video.status)) return null;

    const changed = await tx.generatedVideo.updateMany({
      where: { id, status: video.status },
      data: { ...remote, status: 'failed', error: message },
    });
    if (!changed.count) return null;

    await releaseGenerationSlot(tx, video.userId, video.createdAt);
    return tx.generatedVideo.findUnique({ where: { id } });
  }));
}
