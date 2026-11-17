import { HttpError } from '../../utils/httpError';

const MAX_STATS_RANGE_DAYS = 366;

export function parseStatsRange(queryValue: Record<string, unknown>, defaultDays = 1) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const defaultStart = new Date(today);
  defaultStart.setDate(defaultStart.getDate() - (defaultDays - 1));
  const parseDay = (value: unknown, fallback: Date) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(fallback);
    const parsed = new Date(`${value}T00:00:00`);
    return Number.isNaN(parsed.getTime()) ? new Date(fallback) : parsed;
  };
  const start = parseDay(queryValue.start, defaultStart);
  const endDay = parseDay(queryValue.end, today);
  if (endDay < start) throw new HttpError(400, 'end must be on or after start');
  const days = Math.floor((endDay.getTime() - start.getTime()) / 86_400_000) + 1;
  if (days > MAX_STATS_RANGE_DAYS) throw new HttpError(400, `date range must not exceed ${MAX_STATS_RANGE_DAYS} days`);
  const endExclusive = new Date(endDay);
  endExclusive.setDate(endExclusive.getDate() + 1);
  const dayKey = (date: Date) => {
    const local = new Date(date);
    return [local.getFullYear(), String(local.getMonth() + 1).padStart(2, '0'), String(local.getDate()).padStart(2, '0')].join('-');
  };
  return { start, endDay, endExclusive, days, startKey: dayKey(start), endKey: dayKey(endDay), dayKey };
}
