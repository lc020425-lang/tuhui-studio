import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

const TTL_SECONDS = 6 * 3600;
let cachedFile: { path: string; key: string } | undefined;
function signingKey(): string | null {
  const file = process.env.MEDIA_SIGNING_KEY_FILE?.trim();
  if (file) {
    if (cachedFile?.path !== file) cachedFile = { path: file, key: readFileSync(file, 'utf8').trim() };
    if (cachedFile.key.length < 64) throw new Error('Media signing key must contain at least 64 characters');
    return cachedFile.key;
  }
  return null; // Legacy deployments must explicitly enable signing via mounted key.
}
export function validateMediaSigningConfiguration(): void {
  signingKey();
  const deadline = process.env.MEDIA_LEGACY_TOKEN_UNTIL;
  if (deadline && !Number.isFinite(Date.parse(deadline))) throw new Error('Invalid media legacy deadline');
}
function equal(a: string, b: string): boolean {
  const x=Buffer.from(a), y=Buffer.from(b);
  return x.length===y.length && timingSafeEqual(x,y);
}
function mac(key: string, scope: string, expires: number): string {
  return createHmac('sha256',key).update(JSON.stringify(['media-v1',scope,expires])).digest('base64url');
}
/** Scope includes the record's revocable capability or immutable owner/id, never
 * placed in the URL. Public media remains public; authorization policy is unchanged. */
export function issueMediaToken(scope: string, legacyToken: string, now = Date.now()): string {
  const key=signingKey(); if (!key) return legacyToken;
  const expires=Math.floor(now/1000)+TTL_SECONDS;
  return `v1.${expires}.${mac(key,scope,expires)}`;
}
export function verifyMediaToken(scope: string, candidate: unknown, legacyToken: string, now=Date.now()): boolean {
  if(typeof candidate!=='string'||!candidate||candidate.length>256)return false;
  const key=signingKey();
  if(!key)return Boolean(legacyToken)&&equal(candidate,legacyToken);
  if(candidate.startsWith('v1.')){
    const match=/^v1\.(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(candidate);
    if(!match)return false;
    const expires=Number(match[1]), seconds=Math.floor(now/1000);
    if(expires<=seconds||expires>seconds+TTL_SECONDS)return false;
    return equal(match[2],mac(key,scope,expires));
  }
  const until=Date.parse(process.env.MEDIA_LEGACY_TOKEN_UNTIL || '');
  return Number.isFinite(until)&&now<until&&Boolean(legacyToken)&&equal(candidate,legacyToken);
}
