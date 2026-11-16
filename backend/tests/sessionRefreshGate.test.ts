import { afterEach,describe,it,expect,vi } from 'vitest';
import { SessionRefreshGate } from '../src/services/agent/session-refresh';
afterEach(()=>vi.useRealTimers());
describe('bounded session invalidation',()=>{
 it('collapses a burst and never overlaps a slow snapshot read',async()=>{
  vi.useFakeTimers();let finish!:()=>void;const refresh=vi.fn().mockImplementationOnce(()=>new Promise<void>(r=>{finish=r})).mockResolvedValue(undefined);
  const gate=new SessionRefreshGate(refresh,500);
  for(let i=0;i<1000;i++)gate.notify();await vi.advanceTimersByTimeAsync(500);expect(refresh).toHaveBeenCalledTimes(1);
  for(let i=0;i<1000;i++)gate.notify();await vi.advanceTimersByTimeAsync(10000);expect(refresh).toHaveBeenCalledTimes(1);
  finish();await vi.advanceTimersByTimeAsync(0);await vi.advanceTimersByTimeAsync(499);expect(refresh).toHaveBeenCalledTimes(1);await vi.advanceTimersByTimeAsync(1);expect(refresh).toHaveBeenCalledTimes(2);gate.close();
 });
 it('reports snapshot rejection without an unhandled rejection and can refresh again',async()=>{
  vi.useFakeTimers();const refresh=vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(undefined),errors=vi.fn(),gate=new SessionRefreshGate(refresh,500,errors);
  gate.notify();await vi.advanceTimersByTimeAsync(500);expect(errors).toHaveBeenCalledTimes(1);
  gate.notify();await vi.advanceTimersByTimeAsync(500);expect(refresh).toHaveBeenCalledTimes(2);gate.close();
 });
 it('close cancels scheduled refresh and never reschedules in-flight dirtiness',async()=>{
  vi.useFakeTimers();const refresh=vi.fn(async()=>{}),gate=new SessionRefreshGate(refresh);gate.notify();gate.close();await vi.advanceTimersByTimeAsync(1000);expect(refresh).not.toHaveBeenCalled();
 });
});
