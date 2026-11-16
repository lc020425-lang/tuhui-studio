import { describe, expect, it, vi } from 'vitest';
import { dispatchPaidRequest, classifyDispatchFailure, canAutomaticallyRefund, type DispatchRecord, type DispatchStore } from '../src/services/paidDispatch';
const identity={taskId:'fixture',requestHash:'a'.repeat(64),channelRevision:'b'.repeat(64)};
class MemoryStore implements DispatchStore {
  row: DispatchRecord|null=null;
  async insertIfAbsent(record:DispatchRecord){this.row??=structuredClone(record);return structuredClone(this.row)}
  async read(){return this.row?structuredClone(this.row):null}
  async compareAndSet(before:DispatchRecord,after:DispatchRecord){
    if(!this.row||this.row.version!==before.version||this.row.state!==before.state)return false;
    this.row=structuredClone(after);return true;
  }
}
const unknown=()=>({kind:'unknown'} as const);
describe('paid dispatch crash boundaries (no network/database)',()=>{
 it('only one of concurrent claimants can send',async()=>{
   const store=new MemoryStore(),send=vi.fn(async()=> 'result');
   const results=await Promise.allSettled(Array.from({length:10},()=>dispatchPaidRequest({identity,store,send,classifyFailure:unknown})));
   expect(send).toHaveBeenCalledTimes(1);expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(store.row?.state).toBe('accepted');
 });
 it('restarting after sending/timeout holds task instead of calling again or refunding',async()=>{
   const store=new MemoryStore(),send=vi.fn(async()=>{throw Error('timeout')});
   await expect(dispatchPaidRequest({identity,store,send,classifyFailure:unknown})).rejects.toThrow('timeout');
   expect(store.row?.state).toBe('unknown');
   await expect(dispatchPaidRequest({identity,store,send,classifyFailure:unknown})).rejects.toThrow('outcome_unknown');
   expect(send).toHaveBeenCalledTimes(1);expect(canAutomaticallyRefund(store.row,1)).toBe(false);
 });
 it('DB commit acknowledgement loss before network cannot cause sending twice',async()=>{
   const store=new MemoryStore(),send=vi.fn();const cas=store.compareAndSet.bind(store);
   store.compareAndSet=async(a,b)=>{const result=await cas(a,b);if(b.state==='sending')throw Error('lost ack');return result};
   await expect(dispatchPaidRequest({identity,store,send,classifyFailure:unknown})).rejects.toThrow('lost ack');
   await expect(dispatchPaidRequest({identity,store,send,classifyFailure:unknown})).rejects.toThrow('outcome_unknown');
   expect(send).not.toHaveBeenCalled();
 });
 it('DB failure after upstream success is not reclassified as provider rejection',async()=>{
   const store=new MemoryStore(),send=vi.fn(async()=> 'result'),classifier=vi.fn(()=>({kind:'rejected' as const,safeToRetry:true}));const cas=store.compareAndSet.bind(store);
   store.compareAndSet=async(a,b)=>{if(b.state==='accepted')throw Error('db down');return cas(a,b)};
   await expect(dispatchPaidRequest({identity,store,send,classifyFailure:classifier})).rejects.toThrow('db down');
   expect(classifier).not.toHaveBeenCalled();expect(store.row?.state).toBe('sending');
   await expect(dispatchPaidRequest({identity,store,send,classifyFailure:classifier})).rejects.toThrow('outcome_unknown');
   expect(send).toHaveBeenCalledTimes(1);
 });
 it('only explicit pre-work rejection may reopen with same stable request id',async()=>{
   const store=new MemoryStore(),send=vi.fn().mockRejectedValueOnce(Error('prework')).mockResolvedValueOnce('ok');
   const options={identity,store,send,classifyFailure:()=>({kind:'rejected' as const,safeToRetry:true})};
   await expect(dispatchPaidRequest(options)).rejects.toThrow();await expect(dispatchPaidRequest(options)).resolves.toBe('ok');
   expect(send.mock.calls[0][0]).toBe(send.mock.calls[1][0]);
 });
 it('will not move an existing paid identity to a changed channel or request',async()=>{
   const store=new MemoryStore(),send=vi.fn(async()=> 'ok');
   await dispatchPaidRequest({identity,store,send,classifyFailure:unknown});
   for(const changed of [{...identity,channelRevision:'c'.repeat(64)},{...identity,requestHash:'d'.repeat(64)}]){
     await expect(dispatchPaidRequest({identity:changed,store,send,classifyFailure:unknown})).rejects.toThrow('identity_changed');
   }expect(send).toHaveBeenCalledTimes(1);
 });
 it.each([429,503,502,504,408,401,404])('HTTP%s alone is not evidence that no work happened',responseStatus=>expect(classifyDispatchFailure({responseStatus})).toEqual({kind:'unknown'}));
 it('requires affirmative transport or validated provider evidence',()=>{
   expect(classifyDispatchFailure({transportFailure:true,requestBytesSent:false})).toEqual({kind:'rejected',safeToRetry:true});
   expect(classifyDispatchFailure({transportFailure:true})).toEqual({kind:'unknown'});
   expect(classifyDispatchFailure({validatedProviderRejection:true,providerAllowsRetry:false})).toEqual({kind:'rejected',safeToRetry:false});
 });
 it('never assumes legacy attempted tasks are refundable without evidence',()=>{
   expect(canAutomaticallyRefund(null,1)).toBe(false);expect(canAutomaticallyRefund(null,0)).toBe(true);
 });
});
