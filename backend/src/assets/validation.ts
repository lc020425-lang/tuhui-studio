import { HttpError } from '../utils/httpError';
import { AssetMetadataInput, AssetMime, AssetReferenceInput, AssetRole, AssetUpdateInput, AssetVisibility } from './types';

export function fields(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new HttpError(400, 'Unsupported asset fields');
  return value;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function assetId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw new HttpError(400, 'A valid asset identifier is required');
  return value;
}
function text(value: unknown, max: number, required = false): string {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value) || (required && !value.trim())) throw new HttpError(400, 'Invalid asset text');
  return value.trim();
}
export function visibility(value: unknown): AssetVisibility {
  if (value !== 'private' && value !== 'internal') throw new HttpError(400, 'Invalid asset visibility');
  return value;
}
export function assetMime(value: unknown): AssetMime {
  if (value !== 'image/png' && value !== 'image/jpeg' && value !== 'image/webp') throw new HttpError(400, 'Only PNG, JPEG and WebP are supported');
  return value;
}
export function role(value: unknown): AssetRole {
  if (value !== 'product-subject' && value !== 'product-detail' && value !== 'scene-reference' && value !== 'edit-source') throw new HttpError(400, 'Invalid asset reference role');
  return value;
}
export function parseMetadata(value: unknown): AssetMetadataInput {
  const row = fields(value, ['name', 'description', 'visibility', 'projectId', 'schemeId']);
  return { name: text(row.name, 200, true), description: text(row.description ?? '', 4000), visibility: visibility(row.visibility ?? 'private'),
    ...(row.projectId !== undefined ? { projectId: assetId(row.projectId) } : {}),
    ...(row.schemeId !== undefined ? { schemeId: assetId(row.schemeId) } : {}) };
}
export function parseUpdate(value: unknown): AssetUpdateInput {
  const row = fields(value, ['name', 'description', 'visibility']);
  if (!Object.keys(row).length) throw new HttpError(400, 'No asset changes supplied');
  return { ...(row.name !== undefined ? { name: text(row.name, 200, true) } : {}),
    ...(row.description !== undefined ? { description: text(row.description, 4000) } : {}),
    ...(row.visibility !== undefined ? { visibility: visibility(row.visibility) } : {}) };
}
export function parseReference(value: unknown): AssetReferenceInput {
  const row = fields(value, ['assetVersionId', 'role', 'description', 'schemeId']);
  return { assetVersionId: assetId(row.assetVersionId), role: role(row.role), description: text(row.description ?? '', 4000),
    ...(row.schemeId !== undefined ? { schemeId: assetId(row.schemeId) } : {}) };
}
export function parsePage(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || Number(value) > max) throw new HttpError(400, 'Invalid pagination');
  return Number(value);
}

/** Search is a trimmed, bounded string; an omitted or blank search adds no predicate. */
export function parseSearch(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, 'Search must be a string');
  const search = value.trim();
  if (search.length > 200) throw new HttpError(400, 'Search must contain at most 200 characters');
  return search || undefined;
}
