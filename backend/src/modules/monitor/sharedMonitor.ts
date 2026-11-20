import type { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { imageUrlForAccess } from '../../services/imageAccess';
import { getAiConcurrencyStatus } from '../../services/aiConcurrency';
import { RealtimeMonitorService, type CompletedCallSeed } from './monitor.service';

const fields = {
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
type MonitorRow = Prisma.GeneratedImageGetPayload<{ select: typeof fields }>;
function seed(row: MonitorRow, labelMap: Map<string, string>): CompletedCallSeed {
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
    provider: row.provider,
    providerLabel: labelMap.get(row.provider) || undefined,
    model: row.model,
    userLabel: row.user?.displayName || row.user?.username || '用户',
    promptPreview: row.prompt?.slice(0, 120) || '',
    imageUrl: row.status === 'completed' ? imageUrlForAccess(row) : null,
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

export async function sharedMonitor(id?: string) {
  const monitor = new RealtimeMonitorService();
  monitor.setConcurrencyLimit(getAiConcurrencyStatus().limit);
  const rows = id
    ? [await prisma.generatedImage.findUnique({ where: { id }, select: fields })].filter(
        (r): r is MonitorRow => r !== null,
      )
    : (
        await Promise.all([
          prisma.generatedImage.findMany({
            where: { status: 'running' },
            orderBy: { createdAt: 'desc' },
            take: 100,
            select: fields,
          }),
          prisma.generatedImage.findMany({
            where: { status: { in: ['completed', 'failed'] } },
            orderBy: [{ completedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
            take: 50,
            select: fields,
          }),
        ])
      ).flat();
  const configs = await prisma.apiConfig.findMany({ select: { provider: true, displayName: true } });
  const labels = new Map(configs.map((c) => [c.provider, c.displayName || '']));
  const finished: CompletedCallSeed[] = [];
  for (const row of rows) {
    const item = seed(row, labels);
    if (row.status === 'running') {
      monitor.recordStart({ ...item, startedAtMs: row.createdAt.getTime() });
      try {
        const phase = JSON.parse(row.diagnostics || '{}').phase;
        if (phase === 'generate' || phase === 'download') monitor.recordPhase(row.id, phase);
      } catch {
        /* older rows */
      }
    } else if (row.status === 'completed' || row.status === 'failed') finished.push(item);
  }
  monitor.seedFromHistory(finished);
  return monitor;
}
