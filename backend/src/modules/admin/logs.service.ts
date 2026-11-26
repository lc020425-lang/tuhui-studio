import { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { readableProviderName } from '../../services/providerLabels';
import { presentImageGenerationLog, presentVideoGenerationLog } from './logs.view';

export type AdminLogKindFilter = 'all' | 'image' | 'video';
export type AdminLogStatusFilter = 'all' | 'completed' | 'failed' | 'pending';

export interface GenerationLogsQueryOptions {
  kind?: AdminLogKindFilter;
  status?: AdminLogStatusFilter;
  q?: string;
}

const USER_SELECT = { select: { id: true, username: true, displayName: true } } as const;

function shouldHideEmptyPromptImages(): boolean {
  return process.env.ADMIN_HIDE_EMPTY_PROMPT_IMAGES === 'true';
}

function escapeIlikePattern(value: string): string {
  return `%${value.replace(/[!%_]/g, '!$&')}%`;
}

function matchProviderIdsByLabel(
  providerConfigs: Array<{ provider: string; displayName: string | null }>,
  q: string,
): string[] {
  if (!q) return [];
  const lower = q.toLowerCase();
  const matched: string[] = [];
  for (const config of providerConfigs) {
    const rawDisplay = (config.displayName || '').toLowerCase();
    const readable = readableProviderName(config.provider, config.displayName).toLowerCase();
    if (rawDisplay.includes(lower) || readable.includes(lower)) {
      matched.push(config.provider);
    }
  }
  return matched;
}

function buildStatusPrismaFilter(status: AdminLogStatusFilter): Record<string, unknown> {
  if (status === 'completed') return { status: 'completed' };
  if (status === 'failed') return { status: 'failed' };
  if (status === 'pending') return { status: { notIn: ['completed', 'failed'] } };
  return {};
}

function buildImageWhere(
  status: AdminLogStatusFilter,
  q: string,
  hideEmptyPrompt: boolean,
  matchedProviders: string[] = [],
): Prisma.GeneratedImageWhereInput {
  const andClauses: Prisma.GeneratedImageWhereInput[] = [];
  if (hideEmptyPrompt) andClauses.push({ prompt: { not: '' } });
  const statusFilter = buildStatusPrismaFilter(status);
  if (Object.keys(statusFilter).length) andClauses.push(statusFilter as Prisma.GeneratedImageWhereInput);
  if (q) {
    const orClauses: Prisma.GeneratedImageWhereInput[] = [
      { id: { contains: q, mode: 'insensitive' } },
      { prompt: { contains: q, mode: 'insensitive' } },
      { provider: { contains: q, mode: 'insensitive' } },
      { model: { contains: q, mode: 'insensitive' } },
      { error: { contains: q, mode: 'insensitive' } },
      { diagnostics: { contains: q, mode: 'insensitive' } },
      { user: { is: { OR: [{ username: { contains: q, mode: 'insensitive' } }, { displayName: { contains: q, mode: 'insensitive' } }] } } },
    ];
    if (matchedProviders.length > 0) {
      orClauses.push({ provider: { in: matchedProviders } });
    }
    andClauses.push({ OR: orClauses });
  }
  return andClauses.length ? { AND: andClauses } : {};
}

function buildVideoWhere(
  status: AdminLogStatusFilter,
  q: string,
  matchedProviders: string[] = [],
): Prisma.GeneratedVideoWhereInput {
  const andClauses: Prisma.GeneratedVideoWhereInput[] = [];
  const statusFilter = buildStatusPrismaFilter(status);
  if (Object.keys(statusFilter).length) andClauses.push(statusFilter as Prisma.GeneratedVideoWhereInput);
  if (q) {
    const orClauses: Prisma.GeneratedVideoWhereInput[] = [
      { id: { contains: q, mode: 'insensitive' } },
      { prompt: { contains: q, mode: 'insensitive' } },
      { provider: { contains: q, mode: 'insensitive' } },
      { model: { contains: q, mode: 'insensitive' } },
      { error: { contains: q, mode: 'insensitive' } },
      { user: { is: { OR: [{ username: { contains: q, mode: 'insensitive' } }, { displayName: { contains: q, mode: 'insensitive' } }] } } },
    ];
    if (matchedProviders.length > 0) {
      orClauses.push({ provider: { in: matchedProviders } });
    }
    andClauses.push({ OR: orClauses });
  }
  return andClauses.length ? { AND: andClauses } : {};
}

function buildRawStatusSql(alias: string, status: AdminLogStatusFilter): Prisma.Sql {
  if (status === 'completed') return Prisma.sql`${Prisma.raw(alias)}."status" = 'completed'`;
  if (status === 'failed') return Prisma.sql`${Prisma.raw(alias)}."status" = 'failed'`;
  if (status === 'pending') return Prisma.sql`${Prisma.raw(alias)}."status" NOT IN ('completed', 'failed')`;
  return Prisma.sql`TRUE`;
}

export async function queryCombinedGenerationLogs(
  page = 1,
  limit = 20,
  options: GenerationLogsQueryOptions = {},
) {
  const skip = (page - 1) * limit;
  const kind: AdminLogKindFilter = options.kind === 'image' || options.kind === 'video' ? options.kind : 'all';
  const status: AdminLogStatusFilter = options.status === 'completed' || options.status === 'failed' || options.status === 'pending'
    ? options.status
    : 'all';
  const q = typeof options.q === 'string' ? options.q.trim() : '';
  const hideEmptyPrompt = shouldHideEmptyPromptImages();

  let preloadedProviderConfigs: Array<{ provider: string; displayName: string | null }> | null = null;
  let matchedProviders: string[] = [];
  if (q) {
    preloadedProviderConfigs = await prisma.apiConfig.findMany({ select: { provider: true, displayName: true } });
    matchedProviders = matchProviderIdsByLabel(preloadedProviderConfigs, q);
  }

  if (kind === 'video') {
    const where = buildVideoWhere(status, q, matchedProviders);
    const [videos, total, providerConfigs] = await Promise.all([
      prisma.generatedVideo.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit,
        include: { user: USER_SELECT },
      }),
      prisma.generatedVideo.count({ where }),
      preloadedProviderConfigs
        ? Promise.resolve(preloadedProviderConfigs)
        : prisma.apiConfig.findMany({ select: { provider: true, displayName: true } }),
    ]);
    const providerLabels = new Map(providerConfigs.map(config => [config.provider, config.displayName]));
    return {
      items: videos.map(video => presentVideoGenerationLog(video as never, providerLabels)),
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  if (kind === 'image') {
    const where = buildImageWhere(status, q, hideEmptyPrompt, matchedProviders);
    const [images, total, providerConfigs] = await Promise.all([
      prisma.generatedImage.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit,
        include: { user: USER_SELECT },
      }),
      prisma.generatedImage.count({ where }),
      preloadedProviderConfigs
        ? Promise.resolve(preloadedProviderConfigs)
        : prisma.apiConfig.findMany({ select: { provider: true, displayName: true } }),
    ]);
    const providerLabels = new Map(providerConfigs.map(config => [config.provider, config.displayName]));
    return {
      items: images.map(image => presentImageGenerationLog(image as never, providerLabels)),
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  let pageRows: Array<{ id: string; kind: 'image' | 'video'; createdAt: Date }>;
  let imageCount: number;
  let videoCount: number;
  let providerConfigs: Array<{ provider: string; displayName: string | null }>;

  if (status === 'all' && !q) {
    const pageQuery = hideEmptyPrompt
      ? prisma.$queryRaw<Array<{ id: string; kind: 'image' | 'video'; createdAt: Date }>>`
          SELECT "id", "kind", "createdAt" FROM (
            SELECT "id", 'image' AS "kind", "createdAt" FROM "GeneratedImage" WHERE "prompt" <> ''
            UNION ALL
            SELECT "id", 'video' AS "kind", "createdAt" FROM "GeneratedVideo"
          ) AS "generation_logs"
          ORDER BY "createdAt" DESC, "id" DESC
          LIMIT ${limit} OFFSET ${skip}
        `
      : prisma.$queryRaw<Array<{ id: string; kind: 'image' | 'video'; createdAt: Date }>>`
          SELECT "id", "kind", "createdAt" FROM (
            SELECT "id", 'image' AS "kind", "createdAt" FROM "GeneratedImage"
            UNION ALL
            SELECT "id", 'video' AS "kind", "createdAt" FROM "GeneratedVideo"
          ) AS "generation_logs"
          ORDER BY "createdAt" DESC, "id" DESC
          LIMIT ${limit} OFFSET ${skip}
        `;
    [pageRows, imageCount, videoCount, providerConfigs] = await Promise.all([
      pageQuery,
      hideEmptyPrompt ? prisma.generatedImage.count({ where: { prompt: { not: '' } } }) : prisma.generatedImage.count(),
      prisma.generatedVideo.count(),
      prisma.apiConfig.findMany({ select: { provider: true, displayName: true } }),
    ]);
  } else {
    const imageConditions: Prisma.Sql[] = [buildRawStatusSql('gi', status)];
    const videoConditions: Prisma.Sql[] = [buildRawStatusSql('gv', status)];
    if (hideEmptyPrompt) imageConditions.push(Prisma.sql`gi."prompt" <> ''`);
    if (q) {
      const pattern = escapeIlikePattern(q);
      const imageProviderMatch = matchedProviders.length > 0
        ? Prisma.sql`OR gi."provider" IN (${Prisma.join(matchedProviders)})`
        : Prisma.empty;
      const videoProviderMatch = matchedProviders.length > 0
        ? Prisma.sql`OR gv."provider" IN (${Prisma.join(matchedProviders)})`
        : Prisma.empty;
      imageConditions.push(Prisma.sql`(
        gi."id" ILIKE ${pattern} ESCAPE '!'
        OR gi."prompt" ILIKE ${pattern} ESCAPE '!'
        OR gi."provider" ILIKE ${pattern} ESCAPE '!'
        OR gi."model" ILIKE ${pattern} ESCAPE '!'
        OR COALESCE(gi."error", '') ILIKE ${pattern} ESCAPE '!'
        OR COALESCE(gi."diagnostics", '') ILIKE ${pattern} ESCAPE '!'
        OR COALESCE(u."username", '') ILIKE ${pattern} ESCAPE '!'
        OR COALESCE(u."displayName", '') ILIKE ${pattern} ESCAPE '!'
        ${imageProviderMatch}
      )`);
      videoConditions.push(Prisma.sql`(
        gv."id" ILIKE ${pattern} ESCAPE '!'
        OR gv."prompt" ILIKE ${pattern} ESCAPE '!'
        OR gv."provider" ILIKE ${pattern} ESCAPE '!'
        OR gv."model" ILIKE ${pattern} ESCAPE '!'
        OR COALESCE(gv."error", '') ILIKE ${pattern} ESCAPE '!'
        OR COALESCE(u."username", '') ILIKE ${pattern} ESCAPE '!'
        OR COALESCE(u."displayName", '') ILIKE ${pattern} ESCAPE '!'
        ${videoProviderMatch}
      )`);
    }
    const imageWhereSql = Prisma.join(imageConditions, ' AND ');
    const videoWhereSql = Prisma.join(videoConditions, ' AND ');
    const imageWhere = buildImageWhere(status, q, hideEmptyPrompt, matchedProviders);
    const videoWhere = buildVideoWhere(status, q, matchedProviders);

    [pageRows, imageCount, videoCount, providerConfigs] = await Promise.all([
      prisma.$queryRaw<Array<{ id: string; kind: 'image' | 'video'; createdAt: Date }>>(Prisma.sql`
        SELECT "id", "kind", "createdAt" FROM (
          SELECT gi."id", 'image' AS "kind", gi."createdAt"
          FROM "GeneratedImage" gi
          LEFT JOIN "User" u ON u."id" = gi."userId"
          WHERE ${imageWhereSql}
          UNION ALL
          SELECT gv."id", 'video' AS "kind", gv."createdAt"
          FROM "GeneratedVideo" gv
          LEFT JOIN "User" u ON u."id" = gv."userId"
          WHERE ${videoWhereSql}
        ) AS "generation_logs"
        ORDER BY "createdAt" DESC, "id" DESC
        LIMIT ${limit} OFFSET ${skip}
      `),
      prisma.generatedImage.count({ where: imageWhere }),
      prisma.generatedVideo.count({ where: videoWhere }),
      preloadedProviderConfigs
        ? Promise.resolve(preloadedProviderConfigs)
        : prisma.apiConfig.findMany({ select: { provider: true, displayName: true } }),
    ]);
  }

  const imageIds = pageRows.filter(row => row.kind === 'image').map(row => row.id);
  const videoIds = pageRows.filter(row => row.kind === 'video').map(row => row.id);
  const [images, videos] = await Promise.all([
    imageIds.length ? prisma.generatedImage.findMany({ where: { id: { in: imageIds } }, include: { user: USER_SELECT } }) : [],
    videoIds.length ? prisma.generatedVideo.findMany({ where: { id: { in: videoIds } }, include: { user: USER_SELECT } }) : [],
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
