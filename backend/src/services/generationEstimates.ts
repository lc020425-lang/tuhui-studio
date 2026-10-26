import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';

const REFRESH_INTERVAL_MS = 10 * 60_000;
const SAMPLE_WINDOW_DAYS = 7;
const MIN_SAMPLES = 5;
/** Claiming or saving plus the next status poll, on top of the upstream call itself. */
const DELIVERY_ALLOWANCE_MS = 2_000;

export interface GenerationShape {
  provider: string;
  model: string;
  width: number;
  height: number;
  execution?: string | null;
}

interface EstimateRow extends GenerationShape {
  p50: number | null;
  samples: number;
}

let estimates = new Map<string, number>();
let loadedAt = 0;
let refreshing: Promise<void> | undefined;

const keyOf = ({ provider, model, width, height, execution }: GenerationShape) =>
  [provider, model, `${width}x${height}`, execution || '*'].join('\u0000');

/** Medians of recent completions per model, size and execution mode, plus an all-modes fallback. */
export async function refreshGenerationEstimates(): Promise<void> {
  const since = new Date(Date.now() - SAMPLE_WINDOW_DAYS * 86_400_000);
  const rows = await prisma.$queryRaw<EstimateRow[]>`
    SELECT provider, model, width, height, execution,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY duration) AS p50,
           count(*)::int AS samples
    FROM "GeneratedImage"
    WHERE status = 'completed' AND duration > 0 AND "createdAt" >= (${since}::timestamptz AT TIME ZONE 'UTC')
    GROUP BY GROUPING SETS ((provider, model, width, height, execution), (provider, model, width, height))`;
  estimates = new Map(rows
    .filter(row => Number(row.samples) >= MIN_SAMPLES && Number.isFinite(Number(row.p50)))
    .map(row => [keyOf(row), Math.round(Number(row.p50)) + DELIVERY_ALLOWANCE_MS]));
  loadedAt = Date.now();
}

/**
 * Typical submit-to-visible time of similar recent tasks, or undefined when unknown.
 * Never waits for the database: a stale cache is refreshed in the background.
 */
export function expectedGenerationMs(shape: GenerationShape): number | undefined {
  if (!refreshing && Date.now() - loadedAt > REFRESH_INTERVAL_MS) {
    refreshing = refreshGenerationEstimates()
      .catch(error => {
        // Back off for a full interval instead of querying on every status poll.
        loadedAt = Date.now();
        logger.warn(`Unable to refresh generation estimates: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => { refreshing = undefined; });
  }
  return estimates.get(keyOf(shape)) ?? estimates.get(keyOf({ ...shape, execution: null }));
}
