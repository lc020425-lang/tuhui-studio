import { readFileSync } from 'fs';
import { timingSafeEqual } from 'crypto';

export function updaterToken(): string {
  const file = process.env.UPDATE_TOKEN_FILE?.trim();
  if (!file) return '';
  try { return readFileSync(file, 'utf8').trim(); } catch { return ''; }
}
export function validUpdaterAuthorization(header: string | undefined): boolean {
  const secret = updaterToken();
  if (secret.length < 32 || !header?.startsWith('Bearer ')) return false;
  const a = Buffer.from(secret); const b = Buffer.from(header.slice(7));
  return a.length === b.length && timingSafeEqual(a, b);
}
export function releaseToken(): string {
  const file = process.env.UPDATE_GITHUB_TOKEN_FILE?.trim();
  try { return file ? readFileSync(file, 'utf8').trim() : process.env.UPDATE_GITHUB_TOKEN?.trim() || ''; }
  catch { return ''; }
}
