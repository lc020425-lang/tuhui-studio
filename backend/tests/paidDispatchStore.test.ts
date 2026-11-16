import { describe,it,expect,vi } from 'vitest';
import { PostgresDispatchStore } from '../src/services/paidDispatchStore';
import type { DispatchRecord } from '../src/services/paidDispatch';
const row:DispatchRecord={taskId:'fixture',requestHash:'a'.repeat(64),channelRevision:'b'.repeat(64),requestId:'request',state:'prepared',version:0,safeToRetry:false};
describe('Postgres dispatch adapter query contracts (mock client only)',()=>{
 it('reads the committed winner with a new statement after conflict insert',async()=>{
  const winner={...row,requestId:'winner'};
  const calls:string[]=[];
  const db={$executeRaw:vi.fn(async()=>{calls.push('insert');return 0}),$queryRaw:vi.fn(async()=>{calls.push('read');return [winner]})};
  expect(await new PostgresDispatchStore(db as any).insertIfAbsent(row)).toEqual(winner);
  expect(calls).toEqual(['insert','read']);
  expect(db.$executeRaw.mock.calls[0]).toContain(row.taskId);
 });
 it('fails closed when the committed identity cannot be read',async()=>{
  const db={$executeRaw:vi.fn(async()=>1),$queryRaw:vi.fn(async()=>[])};
  await expect(new PostgresDispatchStore(db as any).insertIfAbsent(row)).rejects.toThrow('disappeared');
 });
 it('CAS matches version, state and immutable request/channel identity',async()=>{
  const tx={$executeRaw:vi.fn(async()=>1),$queryRaw:vi.fn(async()=>[{status:'running'}])};
  const db={...tx,$transaction:async(fn:any)=>fn(tx)};
  expect(await new PostgresDispatchStore(db as any).compareAndSet(row,{...row,state:'sending',version:1})).toBe(true);
  const args=db.$executeRaw.mock.calls[0] as unknown as unknown[];
  for(const value of [row.taskId,row.version,row.state,row.requestId,row.requestHash,row.channelRevision])expect(args).toContain(value);
 });
 it('stale CAS does not report ownership',async()=>{
  const tx={$executeRaw:vi.fn(async()=>0),$queryRaw:vi.fn(async()=>[{status:'running'}])};
  const db={...tx,$transaction:async(fn:any)=>fn(tx)};
  expect(await new PostgresDispatchStore(db as any).compareAndSet(row,{...row,state:'sending',version:1})).toBe(false);
 });
 it('cannot dispatch after compensation has made task terminal',async()=>{
  const tx={$executeRaw:vi.fn(),$queryRaw:vi.fn(async()=>[{status:'failed'}])};
  const db={$transaction:async(fn:any)=>fn(tx)};
  expect(await new PostgresDispatchStore(db as any).compareAndSet(row,{...row,state:'sending',version:1})).toBe(false);
  expect(tx.$executeRaw).not.toHaveBeenCalled();
 });
 it('refuses identity changes before issuing a database statement',async()=>{
  const db={$executeRaw:vi.fn()};const store=new PostgresDispatchStore(db as any);
  for(const patch of [{taskId:'other'},{requestId:'other'},{channelRevision:'c'.repeat(64)},{requestHash:'d'.repeat(64)},{version:2}]){
   await expect(store.compareAndSet(row,{...row,state:'sending',version:1,...patch})).rejects.toThrow();
  }
  expect(db.$executeRaw).not.toHaveBeenCalled();
 });
});
