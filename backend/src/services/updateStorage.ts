import { realpath } from 'fs/promises';
import path from 'path';
import { prisma } from '../utils/prisma';
import { getUploadDirectory } from './imageStorage';
import { getVideoUploadDirectory } from './videoStorage';
import { withQueueDeadline } from '../queue/redis';

const LIMIT = 256;
const inside = (directory: string) => directory === '/data' || directory.startsWith('/data/');
/** Resolve existing ancestors too: a missing leaf under an escaping symlink is unsafe. */
export async function isPersistentDataPath(directory: string, resolver = realpath): Promise<boolean> {
  let candidate = path.resolve(directory);
  if (!inside(candidate)) return false;
  for (;;) {
    try { return inside(await resolver(candidate)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || candidate === '/data') return false;
      candidate = path.dirname(candidate);
    }
  }
}

/** Only /data is supported by the automatic controller; arbitrary hot storage is manual-only. */
export async function isUpdateStorageSafe(): Promise<boolean> {
  const groups = await withQueueDeadline(Promise.all([
    prisma.generatedImage.findMany({ select: { storageDir: true }, distinct: ['storageDir'], take: LIMIT + 1 }),
    prisma.generatedVideo.findMany({ select: { storageDir: true }, distinct: ['storageDir'], take: LIMIT + 1 }),
    prisma.productSuitePreset.findMany({ select: { storageDir: true }, distinct: ['storageDir'], take: LIMIT + 1 }),
    prisma.chatAttachment.findMany({ select: { storageDir: true }, distinct: ['storageDir'], take: LIMIT + 1 }),
  ]), 5_000);
  if (groups.some(rows => rows.length > LIMIT)) return false;
  const legacy = await withQueueDeadline(prisma.creativeMessage.findMany({ where: { attachments: { notIn: ['', '[]'] } },
    select: { attachments: true }, take: LIMIT + 1 }), 5_000);
  if (legacy.length > LIMIT) return false;
  const upload = getUploadDirectory();
  const directories = new Set([upload, getVideoUploadDirectory(),
    path.resolve(process.env.CHAT_ATTACHMENT_DIR || path.join(upload, '..', 'chat-attachments')),
    ...groups.flatMap(rows => rows.map(row => row.storageDir).filter(Boolean)),
  ]);
  for (const row of legacy) {
    try {
      const attachments = JSON.parse(row.attachments);
      if (!Array.isArray(attachments) || attachments.length > 100) return false;
      for (const attachment of attachments) {
        if (!attachment || typeof attachment !== 'object') return false;
        if (attachment.storageDir) {
          if (typeof attachment.storageDir !== 'string') return false;
          directories.add(attachment.storageDir);
        }
      }
    } catch { return false; }
  }
  for (const directory of directories) if (!await isPersistentDataPath(directory)) return false;
  return true;
}
