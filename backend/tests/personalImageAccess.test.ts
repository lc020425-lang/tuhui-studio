import type { PrismaClient } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canReadGeneratedImage, imageUrlForAccess, migratePrivateImageAccessTokens, thumbnailUrlForAccess } from '../src/services/imageAccess';

afterEach(() => vi.unstubAllEnvs());
const image = { imageUrl: '/uploads/image.png', thumbnailUrl: '/uploads/thumb.webp', isPublic: true, accessToken: 'fixture-capability-token' };

describe('personal generated media access', () => {
  it('requires the existing capability token for both historical public and private images', () => {
    vi.stubEnv('APP_EDITION', 'personal');
    for (const isPublic of [true, false]) {
      const record = { ...image, isPublic };
      expect(canReadGeneratedImage(record, undefined)).toBe(false);
      expect(canReadGeneratedImage(record, 'incorrect')).toBe(false);
      expect(canReadGeneratedImage(record, [image.accessToken])).toBe(false);
      expect(canReadGeneratedImage(record, image.accessToken)).toBe(true);
      expect(imageUrlForAccess(record)).toBe('/uploads/image.png?access_token=fixture-capability-token');
      expect(thumbnailUrlForAccess(record)).toBe('/uploads/thumb.webp?access_token=fixture-capability-token');
    }
    expect(canReadGeneratedImage({ ...image, accessToken: '' }, '')).toBe(false);
  });
  it('retains explicit public image URLs and private tokens in team mode', () => {
    vi.stubEnv('APP_EDITION', 'team');
    expect(canReadGeneratedImage(image, undefined)).toBe(true);
    expect(imageUrlForAccess(image)).toBe('/uploads/image.png');
    expect(thumbnailUrlForAccess(image)).toBe('/uploads/thumb.webp');
    expect(canReadGeneratedImage({ ...image, isPublic: false }, undefined)).toBe(false);
    expect(canReadGeneratedImage({ ...image, isPublic: false }, image.accessToken)).toBe(true);
  });
  it.each(['personal', 'team'])('only issues missing tokens without changing historic ownership or sharing flags in %s mode', async edition => {
    vi.stubEnv('APP_EDITION', edition);
    const db = {
      generatedImage: { findMany: vi.fn().mockResolvedValueOnce([{ id: 'historical' }]).mockResolvedValue([]), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      $transaction: vi.fn().mockImplementation(promises => Promise.all(promises)),
    };
    expect(await migratePrivateImageAccessTokens(db as unknown as PrismaClient)).toBe(1);
    expect(db.generatedImage.findMany).toHaveBeenCalledWith({
      where: edition === 'personal' ? { accessToken: '' } : { isPublic: false, accessToken: '' }, select: { id: true }, orderBy: { id: 'asc' }, take: 500,
    });
    expect(db.generatedImage.updateMany).toHaveBeenCalledWith({ where: { id: 'historical', accessToken: '' }, data: { accessToken: expect.stringMatching(/^[0-9a-f-]{36}$/) } });
  });

  it('backfills bounded batches, preserves concurrently issued tokens, and counts only successful writes', async () => {
    vi.stubEnv('APP_EDITION', 'personal');
    const rows = new Map(Array.from({ length: 503 }, (_, index) => [String(index).padStart(4, '0'), '']));
    let reads = 0;
    const db = {
      generatedImage: {
        findMany: vi.fn().mockImplementation(async ({ take }) => {
          const batch = [...rows].filter(([, token]) => token === '').slice(0, take).map(([id]) => ({ id }));
          if (reads++ === 0) rows.set('0000', 'concurrent-instance-token');
          return batch;
        }),
        updateMany: vi.fn().mockImplementation(async ({ where, data }) => {
          if (rows.get(where.id) !== where.accessToken) return { count: 0 };
          rows.set(where.id, data.accessToken);
          return { count: 1 };
        }),
      },
      $transaction: vi.fn().mockImplementation(promises => Promise.all(promises)),
    };
    expect(await migratePrivateImageAccessTokens(db as unknown as PrismaClient)).toBe(502);
    expect(db.generatedImage.findMany).toHaveBeenCalledTimes(3);
    expect(db.$transaction.mock.calls.map(([operations]) => operations.length)).toEqual([500, 3]);
    expect(db.generatedImage.updateMany.mock.calls.every(([args]) => args.where.accessToken === '')).toBe(true);
    expect(rows.get('0000')).toBe('concurrent-instance-token');
    expect([...rows.values()].every(Boolean)).toBe(true);
  });
});
