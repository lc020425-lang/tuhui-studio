import { timingSafeEqual } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import { isPersonalEdition } from '../config/applicationEdition';

export function timingSafeTokenEqual(expected: string | null | undefined, candidate: unknown): boolean {
  if (!expected || typeof candidate !== 'string' || !candidate) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const candidateBuf = Buffer.from(candidate, 'utf8');
  return expectedBuf.length === candidateBuf.length && timingSafeEqual(expectedBuf, candidateBuf);
}

export interface ImageAccessRecord {
  imageUrl: string;
  thumbnailUrl?: string;
  isPublic: boolean;
  accessToken: string;
}

function appendAccessToken(url: string, accessToken: string): string {
  if (!url || !accessToken) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}access_token=${encodeURIComponent(accessToken)}`;
}

export function imageUrlForAccess(record: ImageAccessRecord): string {
  return record.isPublic && !isPersonalEdition() ? record.imageUrl : appendAccessToken(record.imageUrl, record.accessToken);
}

export function thumbnailUrlForAccess(record: ImageAccessRecord): string {
  const thumbnailUrl = record.thumbnailUrl || '';
  return record.isPublic && !isPersonalEdition() ? thumbnailUrl : appendAccessToken(thumbnailUrl, record.accessToken);
}

export function canReadGeneratedImage(record: Pick<ImageAccessRecord, 'isPublic' | 'accessToken'>, token: unknown): boolean {
  if (record.isPublic && !isPersonalEdition()) return true;
  return timingSafeTokenEqual(record.accessToken, token);
}

export async function migratePrivateImageAccessTokens(prisma: PrismaClient): Promise<number> {
  let issued = 0;
  const batchSize = 500;
  while (true) {
    const images = await prisma.generatedImage.findMany({
      // Personal mode also protects historical public images, without changing
      // their ownership or published flag. Existing non-empty sharing tokens stay valid.
      where: { ...(!isPersonalEdition() ? { isPublic: false } : {}), accessToken: '' },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: batchSize,
    });
    if (images.length === 0) return issued;

    const results = await prisma.$transaction(images.map(image => prisma.generatedImage.updateMany({
      // Another API instance may finish this batch first. Never rotate a token
      // that has already been issued or overwrite a concurrent repair.
      where: { id: image.id, accessToken: '' },
      data: { accessToken: uuidv4() },
    })));
    issued += results.reduce((count, result) => count + result.count, 0);
  }
}
