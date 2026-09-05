import { PrismaClient } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';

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
  return record.isPublic ? record.imageUrl : appendAccessToken(record.imageUrl, record.accessToken);
}

export function thumbnailUrlForAccess(record: ImageAccessRecord): string {
  const thumbnailUrl = record.thumbnailUrl || '';
  return record.isPublic ? thumbnailUrl : appendAccessToken(thumbnailUrl, record.accessToken);
}

export async function migratePrivateImageAccessTokens(prisma: PrismaClient): Promise<number> {
  const images = await prisma.generatedImage.findMany({
    where: { isPublic: false, accessToken: '' },
    select: { id: true },
  });
  if (images.length === 0) return 0;

  await prisma.$transaction(images.map(image => prisma.generatedImage.update({
    where: { id: image.id },
    data: { accessToken: uuidv4() },
  })));
  return images.length;
}
