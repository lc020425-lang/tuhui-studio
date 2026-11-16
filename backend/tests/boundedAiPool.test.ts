import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoundedAiPool, AiAdmissionError } from '../src/services/boundedAiPool';
function deferred<T=void>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r});return {promise,resolve}}
afterEach(()=>vi.useRealTimers());
describe('bounded AI admission',()=>{
 it('enforces queue capacity and FIFO without executing refused work',async()=>{
  const pool=new BoundedAiPool(1,2,1000),gate=deferred();const order:number[]=[];
  const active=pool.run(()=>gate.promise);
  const a=pool.run(async()=>{order.push(1)}),b=pool.run(async()=>{order.push(2)});
  const denied=vi.fn();await expect(pool.run(denied)).rejects.toMatchObject({reason:'full',statusCode:503});expect(denied).not.toHaveBeenCalled();
  expect(pool.status()).toEqual({active:1,limit:1,queued:2});gate.resolve();await Promise.all([active,a,b]);expect(order).toEqual([1,2]);expect(pool.status().active).toBe(0);
 });
 it('timed out waiter cannot run later and does not release another active slot',async()=>{
  vi.useFakeTimers();const pool=new BoundedAiPool(1,1,50),gate=deferred(),work=vi.fn();const active=pool.run(()=>gate.promise);
  const waiting=pool.run(work).catch(e=>e);await vi.advanceTimersByTimeAsync(51);
  expect(await waiting).toMatchObject({reason:'timeout'});expect(pool.status()).toEqual({active:1,limit:1,queued:0});gate.resolve();await active;expect(work).not.toHaveBeenCalled();
 });
 it('cancelled waiting request never starts or frees active work',async()=>{
  const pool=new BoundedAiPool(1,2,1000),gate=deferred(),c=new AbortController(),work=vi.fn();const active=pool.run(()=>gate.promise);
  const waiting=pool.run(work,c.signal).catch(e=>e);c.abort();expect(await waiting).toBeInstanceOf(AiAdmissionError);expect(pool.status().active).toBe(1);gate.resolve();await active;expect(work).not.toHaveBeenCalled();
 });
 it('checks cancellation in the grant-to-callback microtask window',async()=>{
  const pool=new BoundedAiPool(1),c=new AbortController(),work=vi.fn();const result=pool.run(work,c.signal).catch(e=>e);c.abort();expect(await result).toMatchObject({reason:'cancelled'});expect(work).not.toHaveBeenCalled();expect(pool.status().active).toBe(0);
 });
 it('running cancellation cannot increase effective concurrency',async()=>{
  const pool=new BoundedAiPool(1),gate=deferred(),c=new AbortController();let started=false;
  const active=pool.run(()=>gate.promise,c.signal);await Promise.resolve();const pending=pool.run(async()=>{started=true});c.abort();await Promise.resolve();expect(started).toBe(false);expect(pool.status().active).toBe(1);gate.resolve();await Promise.all([active,pending]);expect(started).toBe(true);
 });
 it('decreasing limit does not cancel active work; increasing releases FIFO slots',async()=>{
  const pool=new BoundedAiPool(2),a=deferred(),b=deferred();const pa=pool.run(()=>a.promise),pb=pool.run(()=>b.promise);pool.setLimit(1);const work=vi.fn(async()=>{}),pw=pool.run(work);a.resolve();await pa;expect(work).not.toHaveBeenCalled();pool.setLimit(2);await pw;expect(work).toHaveBeenCalledTimes(1);b.resolve();await pb;expect(pool.status().active).toBe(0);
 });
 it('releases a rejected callback exactly once',async()=>{
  const pool=new BoundedAiPool(1);await expect(pool.run(async()=>{throw Error('provider')})).rejects.toThrow('provider');await pool.run(async()=>{});expect(pool.status()).toEqual({active:0,limit:1,queued:0});
 });
});
