import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

export function readUpdateToken(): string | undefined {
  const file = process.env.UPDATE_TOKEN_FILE?.trim();
  if (!file) return;
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 4096) return;
    const token = readFileSync(file, 'utf8').trim();
    if (token.length >= 32 && /^[A-Za-z0-9_+/=-]+$/.test(token)) return token;
  } catch { /* Missing or unreadable credentials disable access, never fall back to a JWT. */ }
}
export function isUpdateMachineToken(header: string | undefined): boolean {
  const token = readUpdateToken();
  if (!token || !header?.startsWith('Bearer ') || header.length > 4103) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(header.slice(7)), digest(token));
}
