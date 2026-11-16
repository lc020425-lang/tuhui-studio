import { beforeEach,afterEach,describe,it,expect,vi } from 'vitest';
const m=vi.hoisted(()=>({resolve:vi.fn(),capture:vi.fn(),query:vi.fn()}));
vi.mock('../src/utils/prisma',()=>({prisma:{$queryRaw:m.query}}));
vi.mock('../src/services/paidImageRuntime',()=>({imageChannelVault:()=>({resolve:m.resolve,capture:m.capture})}));
import { resolveVideoChannelPin,attachVideoChannelPin,captureVideoChannel,assertVideoPinningReady } from '../src/services/videoChannelPin';
const video={id:'fixture',provider:'custom-video',model:'alias',createdAt:new Date('2026-11-14T00:00:00Z')};
const pin={provider:video.provider,model:video.model,protocol:'grok-video',baseUrl:'https://old.invalid/v1',apiKey:'fixture-old-key',proxyUrl:null};
const revision='a'.repeat(64);
beforeEach(()=>{vi.clearAllMocks();vi.stubEnv('VIDEO_CHANNEL_PINNING','true');vi.stubEnv('VIDEO_CHANNEL_PINNING_SINCE','2026-11-13T00:00:00Z');m.resolve.mockResolvedValue(pin)});
afterEach(()=>vi.unstubAllEnvs());
function deps(rows:any[]){return {db:{$queryRaw:vi.fn(async()=>rows)} as any,vault:()=>({resolve:m.resolve}) as any}}
describe('video channel pinning',()=>{
 it('startup fails closed on missing snapshot schema',async()=>{
  m.query.mockRejectedValueOnce(Error('missing relation'));await expect(assertVideoPinningReady()).rejects.toThrow('missing relation');
 });
 it('disabled startup does not need new schema or key',async()=>{
  vi.stubEnv('VIDEO_CHANNEL_PINNING','false');await assertVideoPinningReady();expect(m.query).not.toHaveBeenCalled();
 });
 it('resolves old credentials with no access to mutable provider configuration',async()=>{
  expect(await resolveVideoChannelPin(video,deps([{revision}]))).toEqual(pin);
  expect(m.resolve).toHaveBeenCalledWith(revision);
 });
 it('missing pin on post-cutover task fails closed',async()=>{
  await expect(resolveVideoChannelPin(video,deps([]))).rejects.toMatchObject({statusCode:409});
 });
 it('allows historical tasks without fabricating a pin from current keys',async()=>{
  expect(await resolveVideoChannelPin({...video,createdAt:new Date('2026-11-12')},deps([]))).toBeNull();expect(m.resolve).not.toHaveBeenCalled();
 });
 it('revoked old snapshot never falls back to live settings',async()=>{
  m.resolve.mockRejectedValue(Error('revoked'));await expect(resolveVideoChannelPin(video,deps([{revision}]))).rejects.toMatchObject({statusCode:409});
 });
 it('checks snapshot model/provider/protocol identity',async()=>{
  for(const patch of [{provider:'other'},{model:'other'},{protocol:'openai-images'},{baseUrl:null}]){
   m.resolve.mockResolvedValue({...pin,...patch});await expect(resolveVideoChannelPin(video,deps([{revision}]))).rejects.toThrow();
  }
 });
 it('disabled rollout does not query new schema',async()=>{
  vi.stubEnv('VIDEO_CHANNEL_PINNING','false');const d=deps([]);expect(await resolveVideoChannelPin(video,d)).toBeNull();expect(d.db.$queryRaw).not.toHaveBeenCalled();
 });
 it('enabled capture requires a fixed valid cutoff timestamp',async()=>{
  vi.stubEnv('VIDEO_CHANNEL_PINNING_SINCE','');await expect(captureVideoChannel(pin)).rejects.toThrow('fixed UTC');expect(m.capture).not.toHaveBeenCalled();
 });
 it('attachment requires revision when enabled and inserts using the supplied transaction',async()=>{
  const tx={$executeRaw:vi.fn(async()=>1)};
  await expect(attachVideoChannelPin(tx as any,video.id)).rejects.toThrow();expect(tx.$executeRaw).not.toHaveBeenCalled();
  await attachVideoChannelPin(tx as any,video.id,revision);expect(tx.$executeRaw.mock.calls[0]).toContain(video.id);expect(tx.$executeRaw.mock.calls[0]).toContain(revision);
 });
});
