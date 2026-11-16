import type { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { imageChannelVault } from './paidImageRuntime';
import type { ChannelSnapshot } from './channelSnapshot';
import { HttpError } from '../utils/httpError';

export class VideoChannelPinError extends HttpError {
  constructor() { super(409, '视频原通道版本不可用或已撤销，请联系管理员核对；不会自动切换通道'); }
}
export function videoPinningEnabled(): boolean { return process.env.VIDEO_CHANNEL_PINNING === 'true'; }
/** Fixed deployment boundary, not process startup time: restarts must not turn
 * new missing-pin tasks into legacy tasks. Configure only after draining writes. */
export function videoPinningBoundary(): Date {
  const value = process.env.VIDEO_CHANNEL_PINNING_SINCE || '';
  if (!/^\d{4}-\d{2}-\d{2}T.*Z$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error('VIDEO_CHANNEL_PINNING_SINCE must be a fixed UTC deployment timestamp');
  }
  return new Date(value);
}
export async function assertVideoPinningReady(): Promise<void> {
  if (!videoPinningEnabled()) return;
  videoPinningBoundary();
  imageChannelVault(); // Validate key before accepting any new request.
  // SELECT columns as well as tables: a partial migration must not pass startup.
  await prisma.$queryRaw`SELECT p."videoId",p.revision,s."keyId",s.ciphertext,s."revokedAt"
    FROM "VideoChannelPin" p JOIN "GenerationChannelSnapshot" s ON s.revision=p.revision LIMIT 0`;
}
export async function captureVideoChannel(channel: ChannelSnapshot): Promise<string | undefined> {
  if (!videoPinningEnabled()) return undefined;
  videoPinningBoundary();
  return imageChannelVault().capture(channel);
}
/** Called INSIDE task creation + quota reservation transaction. Missing insert
 * must roll back the task and quota; snapshot rows alone do not create tasks. */
export async function attachVideoChannelPin(tx: Prisma.TransactionClient, videoId: string, revision?: string): Promise<void> {
  if (!revision) {
    if (videoPinningEnabled()) throw new VideoChannelPinError();
    return;
  }
  if (!/^[a-f0-9]{64}$/.test(revision)) throw new VideoChannelPinError();
  await tx.$executeRaw`INSERT INTO "VideoChannelPin" ("videoId",revision) VALUES (${videoId},${revision})`;
}
export interface VideoPinIdentity { id: string; provider: string; model: string; createdAt: Date }
/** Read once-associated identity, NEVER current ApiConfig for pinned tasks. */
export async function resolveVideoChannelPin(
  video: VideoPinIdentity,
  dependencies = { db: prisma as Pick<PrismaClient, '$queryRaw'>, vault: () => imageChannelVault() },
): Promise<ChannelSnapshot | null> {
  if (!videoPinningEnabled()) return null;
  const boundary = videoPinningBoundary();
  const rows = await dependencies.db.$queryRaw<Array<{revision:string}>>`
    SELECT revision FROM "VideoChannelPin" WHERE "videoId"=${video.id}`;
  if (!rows.length) {
    // Historical credentials cannot be reconstructed. Only pre-cutover records
    // may use the legacy path; do not manufacture a snapshot from today's config.
    if (video.createdAt.getTime() < boundary.getTime()) return null;
    throw new VideoChannelPinError();
  }
  try {
    const snapshot = await dependencies.vault().resolve(rows[0].revision);
    if (snapshot.provider !== video.provider || snapshot.model !== video.model || !snapshot.baseUrl
      || !['grok-video','agnes-video'].includes(snapshot.protocol)) throw new Error('identity mismatch');
    return snapshot;
  } catch { throw new VideoChannelPinError(); }
}
