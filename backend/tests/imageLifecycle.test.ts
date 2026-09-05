import { describe, expect, it } from 'vitest';
import { IMAGE_LIFECYCLE, wasteImageWhere } from '../src/services/imageLifecycle';

describe('waste image selection', () => {
  it('only selects completed active images older than five minutes', () => {
    const now = Date.parse('2026-08-26T12:00:00.000Z');
    const where = wasteImageWhere(now);
    expect(where.status).toBe('completed');
    expect(where.lifecycle).toBe(IMAGE_LIFECYCLE.active);
    expect(where.galleryGroupId).toBeNull();
    expect(where.createdAt).toEqual({ lt: new Date(now - 5 * 60 * 1000) });
  });
});
