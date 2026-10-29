import type { PrismaClient } from '@prisma/client';

export async function findStudyReferenceImage(
  publicUrl: string,
  repository: Pick<PrismaClient['generatedImage'], 'findFirst'>,
) {
  const match = /^\/uploads\/study-references\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.webp$/.exec(publicUrl);
  if (!match || match[0] !== publicUrl) return null;

  // 文件名中的生成记录 ID 才是资源归属，提示词和来源字段不能作为授权依据。
  const image = await repository.findFirst({
    where: { id: match[1], lifecycle: { not: 'discarded' } },
    select: { storageDir: true, isPublic: true, accessToken: true, jobPayload: true },
  });
  if (!image) return null;

  let payload: { study?: { referenceUrl?: unknown } } | null;
  try {
    payload = JSON.parse(image.jobPayload);
  } catch {
    return null;
  }
  return payload?.study?.referenceUrl === publicUrl ? image : null;
}
