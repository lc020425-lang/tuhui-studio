import { createHmac, timingSafeEqual } from 'node:crypto';
import { getJwtSecret } from '../../config/environment';

const MEDIA_TTL_MS = 24 * 60 * 60 * 1000;

function computeSignature(payload: string): string {
  return createHmac('sha256', getJwtSecret())
    .update(payload)
    .digest('base64url');
}

function verifySignature(payload: string, candidate: unknown, expRaw: unknown): boolean {
  if (typeof candidate !== 'string' || !candidate) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp <= Date.now()) return false;
  const expected = Buffer.from(computeSignature(`${payload}:${exp}`));
  const submitted = Buffer.from(candidate);
  return expected.length === submitted.length && timingSafeEqual(expected, submitted);
}

export type ModelAssetVariant = 'original' | 'thumb' | 'depth';

export function signModelAssetUrl(assetId: string, variant: ModelAssetVariant, now = Date.now()): string {
  const exp = now + MEDIA_TTL_MS;
  const sig = computeSignature(`model-asset:${assetId}:${variant}:${exp}`);
  return `/api/model-design/media/asset/${encodeURIComponent(assetId)}?variant=${variant}&exp=${exp}&sig=${encodeURIComponent(sig)}`;
}

export function verifyModelAssetSignature(
  assetId: string,
  variant: ModelAssetVariant,
  sig: unknown,
  exp: unknown,
): boolean {
  return verifySignature(`model-asset:${assetId}:${variant}`, sig, exp);
}

export function signExternalMediaUrl(ref: string, now = Date.now()): string {
  const exp = now + MEDIA_TTL_MS;
  const sig = computeSignature(`model-ext:${ref}:${exp}`);
  return `/api/model-design/external-media?ref=${encodeURIComponent(ref)}&exp=${exp}&sig=${encodeURIComponent(sig)}`;
}

export function verifyExternalMediaSignature(ref: string, sig: unknown, exp: unknown): boolean {
  return verifySignature(`model-ext:${ref}`, sig, exp);
}
