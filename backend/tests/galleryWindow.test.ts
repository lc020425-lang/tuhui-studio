import { describe, expect, it } from 'vitest';
import { galleryWindowStart } from '../src/routes/gallery';

describe('galleryWindowStart', () => {
  it('keeps the last 7 local calendar days including today', () => {
    const now = new Date('2026-08-27T15:30:00');
    const start = galleryWindowStart(now);
    expect(start.getFullYear()).toBe(2026);
    expect(start.getMonth()).toBe(7);
    expect(start.getDate()).toBe(21);
    expect(start.getHours()).toBe(0);
    expect(start.getMinutes()).toBe(0);
  });
});
