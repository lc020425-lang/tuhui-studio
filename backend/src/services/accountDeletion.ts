import { pinAttachmentCleanup, removeAttachmentCleanup, type AttachmentCleanupEntry } from './chatAttachments';
import { prisma } from '../utils/prisma';
import { HttpError } from '../utils/httpError';
import { assertPaidRowsResolved } from './paidCleanupGuard';
import { videoArchiveExcludedIds } from './videoArchivePolicy';
import { logger } from '../utils/logger';
import { getVideoStorage, resolveVideoStorageDirectory } from './videoStorage';
import { editionAllowsUsername, getPersonalOwnerUsername, isPersonalEdition } from '../config/applicationEdition';

// A durable outbox in the existing key/value table avoids a schema migration. These
// internal keys are not settings and must not be exposed by GET /admin/site-config.
export const ACCOUNT_CLEANUP_PREFIX = '__account_video_cleanup:';
const TRANSFER_REQUIRED = '该用户仍有关联项目或创作方案，请选择接收账号，移交资料后再删除';

export class AccountTransferRequiredError extends HttpError {
  readonly code = 'ACCOUNT_TRANSFER_REQUIRED';

  constructor(public readonly references: { projects: number; schemes: number }) {
    super(409, TRANSFER_REQUIRED);
  }
}

export async function getAccountDeletionOptions(userId: string, search = '') {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, username: true } });
  if (!user) throw new HttpError(404, 'User not found');
  if (isPersonalEdition() && editionAllowsUsername(user.username)) throw new HttpError(400, '个人版不能删除拥有者账号');
  const references = { OR: [{ ownerId: userId }, { createdById: userId }] };
  const [projects, schemes, candidates] = await Promise.all([
    prisma.productProject.count({ where: references }),
    prisma.creationScheme.count({ where: references }),
    prisma.user.findMany({
      where: {
        id: { not: userId },
        isActive: true,
        ...(isPersonalEdition() ? { AND: [{ username: getPersonalOwnerUsername() }] } : {}),
        ...(search ? { username: { contains: search, mode: 'insensitive' as const } } : {}),
      },
      select: { id: true, username: true },
      orderBy: [{ username: 'asc' }, { id: 'asc' }],
      take: 51,
    }),
  ]);
  return { references: { projects, schemes }, candidates: candidates.slice(0, 50), hasMore: candidates.length > 50 };
}

type CleanupManifest = {
  userId: string;
  username: string;
  retainedImages: number;
  localVideos: Array<{ videoUrl: string; storageDir: string }>;
  attachments?: AttachmentCleanupEntry[];
};

function readManifest(value: string, userId: string): CleanupManifest {
  const data = JSON.parse(value) as CleanupManifest;
  if (!data || data.userId !== userId || typeof data.username !== 'string'
    || !Number.isInteger(data.retainedImages) || !Array.isArray(data.localVideos)
    || !data.localVideos.every(video => typeof video.videoUrl === 'string'
      && video.videoUrl.startsWith('/videos/') && typeof video.storageDir === 'string')) {
    throw new HttpError(503, 'User video cleanup record is invalid; administrator repair is required');
  }
  if (data.attachments !== undefined && (!Array.isArray(data.attachments) || !data.attachments.every(attachment => attachment && /^[a-f0-9-]{36}$/i.test(attachment.id) && typeof attachment.storageDir === 'string'))) throw new HttpError(503, '附件清理清单无效，请管理员核验');
  return data;
}

export async function deleteAccount(userId: string, transferToUserId?: string) {
  if (transferToUserId === userId) throw new HttpError(400, '接收账号不能是待删除用户本人');
  const key = `${ACCOUNT_CLEANUP_PREFIX}${userId}`;
  const manifest = await prisma.$transaction(async tx => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, username: true } });
    if (!user) {
      const pending = await tx.siteConfig.findUnique({ where: { key } });
      if (!pending) throw new HttpError(404, 'User not found');
      return readManifest(pending.value, userId);
    }
    if (isPersonalEdition() && editionAllowsUsername(user.username)) throw new HttpError(400, '个人版不能删除拥有者账号');

    // Re-check the recipient inside the serializable transaction: the UI list
    // may be stale, and a disabled/deleted account must not receive ownership.
    if (transferToUserId) {
      const recipient = await tx.user.findUnique({ where: { id: transferToUserId }, select: { id: true, username: true, isActive: true } });
      if (!recipient?.isActive) throw new HttpError(400, '接收账号不存在或已停用，请重新选择');
      if (!editionAllowsUsername(recipient.username)) throw new HttpError(400, '个人版只能将资料移交给拥有者账号');
    }

    // Check all four Restrict references, including archived projects.
    const references = { OR: [{ ownerId: userId }, { createdById: userId }] };
    const [projectCount, schemeCount] = await Promise.all([
      tx.productProject.count({ where: references }),
      tx.creationScheme.count({ where: references }),
    ]);
    if (projectCount || schemeCount) {
      if (!transferToUserId) throw new AccountTransferRequiredError({ projects: projectCount, schemes: schemeCount });
      // Handle the overlap first so every changed record advances exactly once.
      // All six writes, the cleanup outbox and deletion commit or roll back together.
      const transfers: Array<{
        where: { ownerId?: string; createdById?: string };
        data: { ownerId?: string; createdById?: string; revision: { increment: number } };
      }> = [
        {
          where: { ownerId: userId, createdById: userId },
          data: { ownerId: transferToUserId, createdById: transferToUserId, revision: { increment: 1 } },
        },
        {
          where: { ownerId: userId },
          data: { ownerId: transferToUserId, revision: { increment: 1 } },
        },
        {
          where: { createdById: userId },
          data: { createdById: transferToUserId, revision: { increment: 1 } },
        },
      ];
      for (const transfer of transfers) {
        await tx.productProject.updateMany(transfer);
        await tx.creationScheme.updateMany(transfer);
      }
    }

    // Images survive account deletion (userId becomes NULL). Their dispatch and
    // review evidence must survive too, including accepted-but-unarchived work.
    // Block unresolved work; never delete a journal to bypass its RESTRICT FK.
    await assertPaidRowsResolved(tx, userId);
    if (await tx.generatedVideo.findFirst({ where: { userId, OR: [
      { status: { notIn: ['completed', 'failed'] } },
      { archiveReviewRequired: true },
      { status: 'completed', NOT: { videoUrl: { startsWith: '/videos/' } } },
      ...(videoArchiveExcludedIds.length ? [{ id: { in: videoArchiveExcludedIds } }] : []),
    ] }, select: {id:true} })) throw new HttpError(409, '账号有未结束或待核对的视频，不能删除');

    const [retainedImages, localVideos, attachments] = await Promise.all([
      tx.generatedImage.count({ where: { userId } }),
      tx.generatedVideo.findMany({
        where: { userId, videoUrl: { startsWith: '/videos/' } },
        select: { videoUrl: true, storageDir: true },
      }),
      tx.chatAttachment.findMany({ where: { userId }, select: { id: true, storageDir: true } }),
    ]);
    // Pin each actual directory before committing: a later storage-setting change
    // must not turn a cleanup retry into a successful deletion of the wrong path.
    const pinnedVideos = await Promise.all(localVideos.map(async video => ({
      videoUrl: video.videoUrl,
      storageDir: await resolveVideoStorageDirectory(video.storageDir, video.videoUrl),
    })));
    const pinnedAttachments = await Promise.all(attachments.filter((entry, index, list) => list.findIndex(other => other.id === entry.id) === index).map(pinAttachmentCleanup));
    const pending: CleanupManifest = { userId, username: user.username, retainedImages, localVideos: pinnedVideos, attachments: pinnedAttachments };
    // The manifest and cascading database delete either both commit or neither does.
    await tx.siteConfig.upsert({ where: { key }, create: { key, value: JSON.stringify(pending) }, update: { value: JSON.stringify(pending) } });
    await tx.user.delete({ where: { id: userId } });
    return pending;
  }, { isolationLevel: 'Serializable' }).catch(error => {
    if (error?.code === 'P2003') throw new HttpError(409, TRANSFER_REQUIRED);
    if (error?.code === 'P2025') throw new HttpError(404, 'User not found');
    if (error?.code === 'P2034') throw new HttpError(409, 'Account changed during deletion; retry the request');
    throw error;
  });

  try {
    // Only committed deletions reach storage. Keep the whole manifest on failure;
    // remove() treats missing files as success, so retries also survive restarts.
    for (const video of manifest.localVideos) {
      if (!await getVideoStorage(video.storageDir).remove(video.videoUrl)) throw new Error('Video cleanup failed');
    }
    for (const attachment of manifest.attachments || []) await removeAttachmentCleanup(attachment);
    await prisma.siteConfig.deleteMany({ where: { key } });
  } catch {
    logger.warn(`User ${userId} deleted; local video cleanup remains pending`);
    return {
      success: false as const,
      userDeleted: true,
      cleanupPending: true,
      retryable: true,
      username: manifest.username,
      retainedImages: manifest.retainedImages,
      error: 'User deleted, but local video cleanup is pending. Retry DELETE for the same user id',
    };
  }
  return { success: true as const, username: manifest.username, retainedImages: manifest.retainedImages };
}
