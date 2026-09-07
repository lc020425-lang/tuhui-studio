import {afterEach,describe,expect,it,vi} from 'vitest';
import {createImageTaskHost} from '../src/imageJobs/host';
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes});return {promise,resolve};}
afterEach(()=>vi.useRealTimers());
describe('bounded persistent worker host',()=>{
 it('recovers before any work and caps simultaneous phases independently of clients',async()=>{
  vi.useFakeTimers();const pending=deferred<{worked:boolean}>(),recover=vi.fn(async()=>{}),run=vi.fn(()=>pending.promise);const host=createImageTaskHost({runOnce:run,recover,isPaused:()=>false,maxWorkers:2,pollMs:1000});
  await host.start();await vi.advanceTimersByTimeAsync(1000);expect(recover).toHaveBeenCalledTimes(1);expect(run).toHaveBeenCalledTimes(2);await vi.advanceTimersByTimeAsync(3000);expect(run).toHaveBeenCalledTimes(2);
  const stopped=host.stop();pending.resolve({worked:true});await stopped;await vi.advanceTimersByTimeAsync(5000);expect(run).toHaveBeenCalledTimes(2);
 });
 it('does not admit while maintenance is active and waits for already accepted work',async()=>{
  vi.useFakeTimers();let paused=true;const pending=deferred<{worked:boolean}>(),run=vi.fn(()=>pending.promise);const host=createImageTaskHost({runOnce:run,recover:async()=>{},isPaused:()=>paused,maxWorkers:1,pollMs:1000});await host.start();await vi.advanceTimersByTimeAsync(1000);expect(run).not.toHaveBeenCalled();paused=false;await vi.advanceTimersByTimeAsync(1000);expect(run).toHaveBeenCalledTimes(1);paused=true;
  let done=false;const stopping=host.stop().then(()=>{done=true;});await Promise.resolve();expect(done).toBe(false);pending.resolve({worked:true});await stopping;expect(done).toBe(true);
 });
 it('isolates phase errors, does not print their contents and continues later ticks',async()=>{
  vi.useFakeTimers();const run=vi.fn().mockRejectedValueOnce(Error('SECRET_FAKE_UPSTREAM')).mockResolvedValue({worked:false}),error=vi.fn();const host=createImageTaskHost({runOnce:run,recover:async()=>{},isPaused:()=>false,maxWorkers:1,pollMs:1000,onError:error});await host.start();await vi.advanceTimersByTimeAsync(1000);await vi.advanceTimersByTimeAsync(1000);await host.stop();expect(error).toHaveBeenCalledWith();expect(JSON.stringify(error.mock.calls)).not.toContain('SECRET_FAKE');expect(run.mock.calls.length).toBeGreaterThan(1);
 });
});
