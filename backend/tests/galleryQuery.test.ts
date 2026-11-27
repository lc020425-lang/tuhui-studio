import { describe, expect, it } from 'vitest';
import { galleryFilters } from '../src/services/galleryQuery';

describe('gallery calendar-date filters', () => {
  it('uses local midnight and the next local midnight for a selected date', () => {
    expect(galleryFilters({ createdFrom: '2026-10-29', createdTo: '2026-10-29' }).createdAt)
      .toEqual({ gte: new Date(2026, 9, 29), lt: new Date(2026, 9, 30) });
  });
  it('includes early-morning work on the selected day', () => {
    const range = galleryFilters({ createdFrom: '2026-10-29', createdTo: '2026-10-29' }).createdAt!;
    const timestamp = new Date(2026, 9, 29, 1);
    expect(timestamp >= range.gte! && timestamp < range.lt!).toBe(true);
  });
  it('excludes early-morning work on the following day', () => {
    const range = galleryFilters({ createdFrom: '2026-10-29', createdTo: '2026-10-29' }).createdAt!;
    const timestamp = new Date(2026, 9, 30, 1);
    expect(timestamp >= range.gte! && timestamp < range.lt!).toBe(false);
  });
  it('preserves explicit ISO timestamps as inclusive instant bounds', () => {
    expect(galleryFilters({ createdFrom: '2026-10-29T02:00:00Z', createdTo: '2026-10-29T04:30:00.500Z' }).createdAt)
      .toEqual({ gte: new Date('2026-10-29T02:00:00Z'), lte: new Date('2026-10-29T04:30:00.500Z') });
  });
  it('allows an instant within the selected end date', () => {
    const from = new Date(2026, 9, 29, 12).toISOString();
    expect(galleryFilters({ createdFrom: from, createdTo: '2026-10-29' }).createdAt)
      .toEqual({ gte: new Date(from), lt: new Date(2026, 9, 30) });
  });
  it('keeps legacy date aliases and leap-day boundaries consistent', () => {
    expect(galleryFilters({ from: '2024-02-29', to: '2024-02-29' }).createdAt)
      .toEqual({ gte: new Date(2024, 1, 29), lt: new Date(2024, 2, 1) });
  });
  it.each(['2026-02-29', '2026-02-30', '2026-04-31', '2026-13-01', '2026-00-01', '2026-10-00', '2026-2-01', '2026-02-30T00:00:00Z'])('rejects invalid calendar dates: %s', value => {
    expect(() => galleryFilters({ createdFrom: value })).toThrow('日期格式无效');
  });
  it('rejects a start at or after the exclusive end-date boundary', () => {
    expect(() => galleryFilters({ createdFrom: '2026-10-30', createdTo: '2026-10-29' })).toThrow('结束日期不得早于开始日期');
  });
  it('passes through provider and model filters cleanly', () => {
    expect(galleryFilters({ provider: 'custom-video', model: 'grok-imagine-video-1.5' })).toEqual({
      provider: 'custom-video',
      model: 'grok-imagine-video-1.5',
    });
  });
});
