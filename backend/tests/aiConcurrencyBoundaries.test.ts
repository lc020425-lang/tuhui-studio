import { afterEach,beforeEach,describe,it,expect,vi } from 'vitest';
const m=vi.hoisted(()=>({find:vi.fn()}));
vi.mock('../src/utils/prisma',()=>({prisma:{siteConfig:{findUnique:m.find}}}));
function gate<T>(){let resolve!:(x:T)=>void;const promise=new Promise<T>(r=>{resolve=r});return {promise,resolve}}
beforeEach(()=>{vi.resetModules();m.find.mockReset();vi.useFakeTimers()});
afterEach(()=>{vi.unstubAllEnvs();vi.useRealTimers()});
describe('API admission configuration does not create hidden unbounded waiters',()=>{
 it('continues admission with last limit while configuration read is stalled',async()=>{
  const blocked=gate<any>();m.find.mockReturnValue(blocked.promise);
  const {withAiConcurrencyLimit,getAiConcurrencyStatus}=await import('../src/services/aiConcurrency');
  const output=await Promise.all(Array.from({length:20},(_,i)=>withAiConcurrencyLimit(async()=>i)));
  expect(output).toHaveLength(20);expect(m.find).toHaveBeenCalledTimes(1);expect(getAiConcurrencyStatus().active).toBe(0);
  blocked.resolve({value:'4'});await Promise.resolve();
 });
 it('stale configuration read cannot undo an administrator limit change',async()=>{
  const blocked=gate<any>();m.find.mockReturnValue(blocked.promise);
  const mod=await import('../src/services/aiConcurrency');
  await mod.withAiConcurrencyLimit(async()=>{});mod.setAiConcurrencyLimit(2);blocked.resolve({value:'100'});
  await vi.advanceTimersByTimeAsync(1);expect(mod.getAiConcurrencyStatus().limit).toBe(2);
 });
 it('queued cancellation is propagated into the pool and never invokes callback',async()=>{
  m.find.mockResolvedValue({value:'1'});const mod=await import('../src/services/aiConcurrency');await mod.initializeAiConcurrencyLimit();
  const active=gate<void>(),c=new AbortController(),work=vi.fn();const first=mod.withAiConcurrencyLimit(()=>active.promise);
  const waiting=mod.withAiConcurrencyLimit(work,{signal:c.signal}).catch(e=>e);c.abort();
  expect(await waiting).toMatchObject({statusCode:499});expect(mod.getAiConcurrencyStatus()).toMatchObject({active:1,queued:0});active.resolve();await first;expect(work).not.toHaveBeenCalled();
 });
});
