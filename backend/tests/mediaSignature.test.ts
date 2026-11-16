import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
vi.mock('node:fs',()=>({readFileSync:()=> 'fixture-signing-key-'.repeat(5)}));
import { issueMediaToken,verifyMediaToken,validateMediaSigningConfiguration } from '../src/services/mediaSignature';
import { imageUrlForAccess,canReadGeneratedImage,thumbnailUrlForAccess } from '../src/services/imageAccess';
const now=Date.parse('2026-11-13T06:00:00Z');
beforeEach(()=>{vi.stubEnv('MEDIA_SIGNING_KEY_FILE','/fixture/media-key');vi.stubEnv('MEDIA_LEGACY_TOKEN_UNTIL','2026-11-14T06:00:00Z')});
afterEach(()=>vi.unstubAllEnvs());
describe('short lived media capability',()=>{
 it('bounds expiry and rejects tampering and wrong scope',()=>{
  const token=issueMediaToken('image:abc','abc',now);
  expect(token).not.toContain('abc');
  expect(verifyMediaToken('image:abc',token,'abc',now)).toBe(true);
  expect(verifyMediaToken('image:other',token,'other',now)).toBe(false);
  expect(verifyMediaToken('video:abc',token,'abc',now)).toBe(false);
  expect(verifyMediaToken('image:abc',token+'x','abc',now)).toBe(false);
  expect(verifyMediaToken('image:abc',token,'abc',now+6*3600000)).toBe(false);
  expect(verifyMediaToken('image:abc',[token],'abc',now)).toBe(false);
 });
 it('legacy support stops at the fixed deadline, never restarts a grace period',()=>{
  expect(verifyMediaToken('image:abc','abc','abc',now)).toBe(true);
  expect(verifyMediaToken('image:abc','abc','abc',now+86400000)).toBe(false);
  vi.stubEnv('MEDIA_LEGACY_TOKEN_UNTIL','');
  expect(verifyMediaToken('image:abc','abc','abc',now)).toBe(false);
 });
 it('does not fall back to a legacy key when a versioned token is invalid',()=>{
  expect(verifyMediaToken('image:abc','v1.invalid','v1.invalid',now)).toBe(false);
 });
 it('allows explicit legacy deployment before signing rollout',()=>{
  vi.stubEnv('MEDIA_SIGNING_KEY_FILE','');
  expect(issueMediaToken('image:abc','abc',now)).toBe('abc');
  expect(verifyMediaToken('image:abc','abc','abc',now)).toBe(true);
 });
 it('checks deadline configuration at startup',()=>{
  vi.stubEnv('MEDIA_LEGACY_TOKEN_UNTIL','not-a-date');
  expect(validateMediaSigningConfiguration).toThrow();
 });
 it('image serializer and authorization agree without exposing record capability',()=>{
  const image={imageUrl:'/uploads/fixture.png',thumbnailUrl:'/uploads/thumbnails/fixture.webp',isPublic:false,accessToken:'fixture-original-token'};
  for(const url of [imageUrlForAccess(image),thumbnailUrlForAccess(image)]){
   expect(url).not.toContain(image.accessToken);
   expect(canReadGeneratedImage(image,new URL(url,'https://fixture.test').searchParams.get('access_token'))).toBe(true);
  }
 });
});
