import type { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { imageUrlForAccess } from '../../services/imageAccess';
import { videoUrlForAccess } from '../../services/videoAccess';
import { getAiConcurrencyStatus } from '../../services/aiConcurrency';
import { RealtimeMonitorService, type CompletedCallSeed } from './monitor.service';

const imageFields = {
  id: true,
  status: true,
  createdAt: true,
  completedAt: true,
  provider: true,
  model: true,
  prompt: true,
  attempts: true,
  diagnostics: true,
  duration: true,
  error: true,
  imageUrl: true,
  isPublic: true,
  accessToken: true,
  user: { select: { username: true, displayName: true } },
} as const;

const videoFields = {
  id: true,
  userId: true,
  status: true,
  createdAt: true,
  completedAt: true,
  provider: true,
  model: true,
  prompt: true,
  error: true,
  videoUrl: true,
  user: { select: { username: true, displayName: true } },
} as const;

type ImageMonitorRow = Prisma.GeneratedImageGetPayload<{ select: typeof imageFields }>;
type VideoMonitorRow = Prisma.GeneratedVideoGetPayload<{ select: typeof videoFields }>;

function seedImage(row: ImageMonitorRow, labelMap: Map<string, string>): CompletedCallSeed {
  let diag: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.diagnostics || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      diag = parsed as Record<string, unknown>;
    }
  } catch {
    /* ignore */
  }
  const timings =
    diag.timings && typeof diag.timings === 'object' && !Array.isArray(diag.timings)
      ? (diag.timings as Partial<Record<'request' | 'generate' | 'download', number>>)
      : {};
  return {
    id: row.id,
    endpoint: '/api/generate',
    provider: row.provider,
    providerLabel: labelMap.get(row.provider) || undefined,
    model: row.model,
    userLabel: row.user?.displayName || row.user?.username || '用户',
    promptPreview: row.prompt?.slice(0, 120) || '',
    imageUrl: row.status === 'completed' ? imageUrlForAccess(row) : null,
    outputUrl: row.status === 'completed' ? imageUrlForAccess(row) : null,
    status: row.status === 'completed' ? ('completed' as const) : ('failed' as const),
    durationMs: row.duration || 0,
    attempt: row.attempts || (typeof diag.attempt === 'number' ? diag.attempt : 1),
    timings,
    failureCode:
      typeof diag.failure_code === 'string'
        ? diag.failure_code
        : typeof diag.error_type === 'string'
          ? diag.error_type
          : null,
    failureScope: typeof diag.failure_scope === 'string' ? diag.failure_scope : null,
    statusCode: typeof diag.status_code === 'number' ? diag.status_code : null,
    retryable: diag.retryable === true,
    upscaled: diag.upscaled === true,
    publicError: typeof diag.public_error === 'string' ? diag.public_error : row.error || null,
    rawError: typeof diag.raw_error === 'string' ? diag.raw_error : row.error || null,
    startedAt: row.createdAt.toISOString(),
    finishedAt: (row.completedAt || row.createdAt).toISOString(),
  };
}

function seedVideo(row: VideoMonitorRow, labelMap: Map<string, string>): CompletedCallSeed {
  const finishedAt = row.completedAt || row.createdAt;
  const durationMs = row.completedAt
    ? Math.max(0, row.completedAt.getTime() - row.createdAt.getTime())
    : 0;
  const outputUrl = row.status === 'completed' && row.videoUrl ? videoUrlForAccess(row) : null;
  return {
    id: row.id,
    endpoint: '/api/videos',
    provider: row.provider,
    providerLabel: labelMap.get(row.provider) || undefined,
    model: row.model,
    userLabel: row.user?.displayName || row.user?.username || '用户',
    promptPreview: row.prompt?.slice(0, 120) || '',
    imageUrl: null,
    outputUrl,
    status: row.status === 'completed' ? ('completed' as const) : ('failed' as const),
    durationMs,
    attempt: 1,
    timings: durationMs > 0 ? { generate: durationMs } : {},
    failureCode: row.status === 'failed' ? 'video_generation_failed' : null,
    failureScope: null,
    statusCode: null,
    retryable: false,
    upscaled: false,
    publicError: row.error || null,
    rawError: row.error || null,
    startedAt: row.createdAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
  };
}

export async function sharedMonitor(id?: string) {
  const monitor = new RealtimeMonitorService();
  monitor.setConcurrencyLimit(getAiConcurrencyStatus().limit);
  const hideEmptyPrompt = process.env.ADMIN_HIDE_EMPTY_PROMPT_IMAGES === 'true';
  const hasVideoModel = typeof prisma.generatedVideo?.findMany === 'function'
    && typeof prisma.generatedVideo?.findUnique === 'function';

  let imageRows: ImageMonitorRow[];
  let videoRows: VideoMonitorRow[];

  if (id) {
    const [img, vid] = await Promise.all([
      hideEmptyPrompt && typeof prisma.generatedImage.findFirst === 'function'
        ? prisma.generatedImage.findFirst({ where: { id, prompt: { not: '' } }, select: imageFields })
        : prisma.generatedImage.findUnique({ where: { id }, select: imageFields }),
      hasVideoModel
        ? prisma.generatedVideo.findUnique({ where: { id }, select: videoFields })
        : Promise.resolve(null),
    ]);
    imageRows = img ? [img] : [];
    videoRows = vid ? [vid] : [];
  } else {
    const promptWhere = hideEmptyPrompt ? { prompt: { not: '' } } : {};
    const [runningImages, terminalImages, runningVideos, terminalVideos] = await Promise.all([
      prisma.generatedImage.findMany({
        where: { status: 'running', ...promptWhere },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: imageFields,
      }),
      prisma.generatedImage.findMany({
        where: { status: { in: ['completed', 'failed'] }, ...promptWhere },
        orderBy: [{ completedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        take: 50,
        select: imageFields,
      }),
      hasVideoModel
        ? prisma.generatedVideo.findMany({
            where: { status: { in: ['queued', 'in_progress'] } },
            orderBy: { createdAt: 'desc' },
            take: 50,
            select: videoFields,
          })
        : Promise.resolve([]),
      hasVideoModel
        ? prisma.generatedVideo.findMany({
            where: { status: { in: ['completed', 'failed'] } },
            orderBy: [{ completedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
            take: 50,
            select: videoFields,
          })
        : Promise.resolve([]),
    ]);
    imageRows = [...runningImages, ...terminalImages];
    videoRows = [...runningVideos, ...terminalVideos];
  }

  const configs = await prisma.apiConfig.findMany({ select: { provider: true, displayName: true } });
  const labels = new Map(configs.map((c) => [c.provider, c.displayName || '']));
  const finished: CompletedCallSeed[] = [];

  for (const row of imageRows) {
    const item = seedImage(row, labels);
    if (row.status === 'running') {
      monitor.recordStart({ ...item, startedAtMs: row.createdAt.getTime() });
      try {
        const phase = JSON.parse(row.diagnostics || '{}').phase;
        if (phase === 'generate' || phase === 'download') monitor.recordPhase(row.id, phase);
      } catch {
        /* older rows */
      }
    } else if (row.status === 'completed' || row.status === 'failed') {
      finished.push(item);
    }
  }

  for (const row of videoRows) {
    const item = seedVideo(row, labels);
    if (row.status === 'queued' || row.status === 'in_progress') {
      monitor.recordStart({ ...item, startedAtMs: row.createdAt.getTime() });
      monitor.recordPhase(row.id, row.status === 'queued' ? 'queued' : 'generate');
    } else if (row.status === 'completed' || row.status === 'failed') {
      finished.push(item);
    }
  }

  finished.sort((a, b) => Date.parse(b.finishedAt || '') - Date.parse(a.finishedAt || ''));
  monitor.seedFromHistory(finished.slice(0, 60));
  return monitor;
}
