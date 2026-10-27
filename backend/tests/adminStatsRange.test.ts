import { describe, expect, it } from 'vitest';
import { parseStatsRange } from '../src/routes/admin';

describe('admin statistics date range', () => {
  it('defaults to the current local day', () => {
    const range = parseStatsRange({});
    expect(range.days).toBe(1);
    expect(range.startKey).toBe(range.endKey);
  });

  it('includes the complete end date', () => {
    const range = parseStatsRange({ start: '2026-08-01', end: '2026-08-07' });
    expect(range.startKey).toBe('2026-08-01');
    expect(range.endKey).toBe('2026-08-07');
    expect(range.days).toBe(7);
    expect(range.endExclusive.getDate()).toBe(8);
  });

  it('rejects reversed and oversized ranges', () => {
    expect(() => parseStatsRange({ start: '2026-08-07', end: '2026-08-01' })).toThrow('end must be on or after start');
    expect(() => parseStatsRange({ start: '2025-01-01', end: '2026-08-01' })).toThrow('date range must not exceed 366 days');
  });
});
