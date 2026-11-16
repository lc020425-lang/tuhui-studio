import { describe,it,expect,vi } from 'vitest';
const m=vi.hoisted(()=>({refund:vi.fn()}));
vi.mock('../src/services/generationQuota',()=>({releaseGenerationSlot:m.refund}));
import { resolvePaidImageReview } from '../src/services/paidImageReview';
function setup(){
 let status='needs_review';let audit=0;
 // Serialized fixture models FOR UPDATE ordering; actual DB constraints tested separately.
 let chain=Promise.resolve();
 const tx={$queryRaw:async()=>[],generatedImage:{findUnique:async()=>({id:'task',status,userId:'user',createdAt:new Date(0)}),update:async({data}:any)=>{status=data.status}},$executeRaw:async()=>{audit++;return 1}};
 const db={$transaction:(fn:any)=>{const next=chain.then(()=>fn(tx));chain=next.catch(()=>{});return next}};
 return {db:db as any,audits:()=>audit,status:()=>status};
}
describe('manual paid-image reconciliation never regenerates',()=>{
 it('refunds at most once after confirmed no-charge evidence',async()=>{
  m.refund.mockClear();const {db,audits}=setup();const input={taskId:'task',adminId:'admin',decision:'confirmed_no_charge' as const,evidence:'Verified upstream billing request fixture has no charge'};
  const results=await Promise.allSettled([resolvePaidImageReview(db,input),resolvePaidImageReview(db,input)]);
  expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);expect(m.refund).toHaveBeenCalledTimes(1);expect(audits()).toBe(1);
 });
 it('charged unrecoverable result ends without refund',async()=>{
  m.refund.mockClear();const {db,status}=setup();await resolvePaidImageReview(db,{taskId:'task',adminId:'admin',decision:'confirmed_charged_unrecoverable',evidence:'Verified paid request and unrecoverable output fixture'});
  expect(status()).toBe('failed');expect(m.refund).not.toHaveBeenCalled();
 });
 it('rejects missing evidence before opening transaction',async()=>{
  const db={$transaction:vi.fn()};await expect(resolvePaidImageReview(db as any,{taskId:'task',adminId:'admin',decision:'confirmed_no_charge',evidence:'timeout'})).rejects.toThrow();expect(db.$transaction).not.toHaveBeenCalled();
 });
});
