import { prisma } from '../../utils/prisma';
import { presentImageGenerationLog, presentVideoGenerationLog } from './logs.view';

export async function queryCombinedGenerationLogs(page = 1, limit = 20) {
  const skip = (page - 1) * limit;
  const user = { select: { id: true, username: true, displayName: true } };
  const [pageRows, imageCount, videoCount, providerConfigs] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string; kind: 'image' | 'video'; createdAt: Date }>>`
      SELECT "id", "kind", "createdAt" FROM (
        SELECT "id", 'image' AS "kind", "createdAt" FROM "GeneratedImage"
        UNION ALL
        SELECT "id", 'video' AS "kind", "createdAt" FROM "GeneratedVideo"
      ) AS "generation_logs"
      ORDER BY "createdAt" DESC, "id" DESC
      LIMIT ${limit} OFFSET ${skip}
    `,
    prisma.generatedImage.count(),
    prisma.generatedVideo.count(),
    prisma.apiConfig.findMany({ select: { provider: true, displayName: true } }),
  ]);

  const imageIds = pageRows.filter(row => row.kind === 'image').map(row => row.id);
  const videoIds = pageRows.filter(row => row.kind === 'video').map(row => row.id);
  const [images, videos] = await Promise.all([
    imageIds.length ? prisma.generatedImage.findMany({ where: { id: { in: imageIds } }, include: { user } }) : [],
    videoIds.length ? prisma.generatedVideo.findMany({ where: { id: { in: videoIds } }, include: { user } }) : [],
  ]);

  const providerLabels = new Map(providerConfigs.map(config => [config.provider, config.displayName]));
  const details = [
    ...images.map(image => presentImageGenerationLog(image as never, providerLabels)),
    ...videos.map(video => presentVideoGenerationLog(video as never, providerLabels)),
  ];

  const detailById = new Map(details.map(item => [item.kind + ':' + item.id, item]));
  const items = pageRows.flatMap(row => {
    const item = detailById.get(row.kind + ':' + row.id);
    return item ? [item] : [];
  });
  const total = imageCount + videoCount;

  return {
    items,
    total,
    page,
    totalPages: Math.ceil(total / limit),
  };
}
