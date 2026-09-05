import { describe, expect, it } from 'vitest';
import { galleryTagLabel, inferGalleryTagFromText, normalizeGalleryTag, parseGalleryTagFilter } from '../src/services/galleryTags';

describe('galleryTags', () => {
  it('maps ecommerce categories and falls back to other', () => {
    expect(normalizeGalleryTag('服装配饰')).toBe('apparel');
    expect(normalizeGalleryTag('美妆')).toBe('beauty');
    expect(normalizeGalleryTag('未知分类')).toBe('other');
    expect(inferGalleryTagFromText('真丝连衣裙主图')).toBe('apparel');
    expect(inferGalleryTagFromText('蓝牙耳机详情图')).toBe('digital');
    expect(inferGalleryTagFromText('风景插画')).toBe('other');
  });

  it('returns chinese labels for gallery filters', () => {
    expect(galleryTagLabel('digital')).toBe('数码3C');
    expect(galleryTagLabel('宠物用品')).toBe('宠物用品');
    expect(parseGalleryTagFilter('全部')).toBeUndefined();
    expect(parseGalleryTagFilter('家居生活')).toBe('home');
    expect(parseGalleryTagFilter('其他')).toBe('other');
  });
});
