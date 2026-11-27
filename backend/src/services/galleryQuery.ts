import { query } from 'express-validator';
import { HttpError } from '../utils/httpError';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface GalleryFilters {
  search?: unknown; prompt?: unknown; tag?: unknown; provider?: unknown; model?: unknown;
  createdFrom?: unknown; createdTo?: unknown; lifecycle?: unknown;
  from?: unknown; to?: unknown;
}
interface GalleryCursor { id: string; createdAt: string }

function dateValue(value: unknown): Date | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(value)) throw new HttpError(400, '日期格式无效');
  if (value.length === 10) {
    // Calendar dates follow the site's TZ; ISO timestamps remain absolute instants.
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(0);
    date.setFullYear(year, month - 1, day);
    date.setHours(0, 0, 0, 0);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
      throw new HttpError(400, '日期格式无效');
    }
    return date;
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value.slice(0, 10)) throw new HttpError(400, '日期格式无效');
  return date;
}

export const galleryFilterValidation = [
  query('tag').optional().isString().trim().isLength({ max: 100 }),
  query('prompt').optional().isString().trim().isLength({ max: 200 }),
  query('provider').optional().isString().trim().isLength({ min: 1, max: 128 }),
  query('model').optional().isString().trim().isLength({ min: 1, max: 128 }),
  query('lifecycle').optional().isIn(['active', 'kept', 'discarded']),
  ...['createdFrom', 'createdTo', 'from', 'to'].map(key => query(key).optional().custom(value => { dateValue(value); return true; })),
  query().custom(value => { galleryFilters(value as GalleryFilters); return true; }),
];

export function galleryFilters(value: GalleryFilters) {
  const from = dateValue(value.createdFrom ?? value.from);
  const toValue = value.createdTo ?? value.to;
  const to = dateValue(toValue);
  const exclusiveEnd = typeof toValue === 'string' && toValue.length === 10;
  const upper = to ? new Date(to) : undefined;
  if (upper && exclusiveEnd) upper.setDate(upper.getDate() + 1);
  if (from && upper && (exclusiveEnd ? from >= upper : from > upper)) throw new HttpError(400, '结束日期不得早于开始日期');
  const prompt = value.prompt ?? value.search;
  return {
    ...(typeof prompt === 'string' && prompt ? { prompt: { contains: prompt } } : {}),
    ...(typeof value.provider === 'string' && value.provider ? { provider: value.provider } : {}),
    ...(typeof value.model === 'string' && value.model ? { model: value.model } : {}),
    ...(typeof value.lifecycle === 'string' && value.lifecycle ? { lifecycle: value.lifecycle } : {}),
    ...(from || upper ? { createdAt: { ...(from ? { gte: from } : {}), ...(upper ? (exclusiveEnd ? { lt: upper } : { lte: upper }) : {}) } } : {}),
  };
}

export function encodeGalleryCursor(row: { id: string; createdAt: Date }): string {
  return Buffer.from(JSON.stringify({ id: row.id, createdAt: row.createdAt.toISOString() })).toString('base64url');
}

export function validGalleryCursor(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 512) return false;
  if (UUID.test(value)) return true;
  try {
    const cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as GalleryCursor;
    return UUID.test(cursor.id) && new Date(cursor.createdAt).toISOString() === cursor.createdAt;
  } catch { return false; }
}

export async function galleryCursorWhere(value: string | undefined, anchor: (id: string) => Promise<{ id: string; createdAt: Date } | null>) {
  if (!value) return {};
  let cursor: GalleryCursor;
  if (UUID.test(value)) {
    const row = await anchor(value);
    if (!row) throw new HttpError(400, '无效画廊游标');
    cursor = { id: row.id, createdAt: row.createdAt.toISOString() };
  } else {
    if (!validGalleryCursor(value)) throw new HttpError(400, '无效画廊游标');
    cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as GalleryCursor;
  }
  return { OR: [{ createdAt: { lt: new Date(cursor.createdAt) } }, { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } }] };
}
