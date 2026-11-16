import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/utils/prisma',()=>({prisma:{}}));
vi.mock('../src/utils/logger',()=>({logger:{warn:vi.fn()}}));
vi.mock('../src/services/maintenance',()=>({isMaintenanceActive:()=>false,trackMaintenanceWork:(f:()=>unknown)=>f()}));
import { reconcileVideoBatch, recoveryWhere, startVideoRecovery, VIDEO_POLL_INTERVAL_MS } from '../src/services/videoRecovery';
afterEach(()=>vi.useRealTimers());
describe('video recovery without foreground page polling',()=>{
 it('does not even query while maintenance is active',async()=>{
  const findMany=vi.fn(),action=vi.fn();
  expect(await reconcileVideoBatch(action,{db:{generatedVideo:{findMany}} as any,maintenance:()=>true})).toBe(0);
  expect(findMany).not.toHaveBeenCalled();expect(action).not.toHaveBeenCalled();
 });
 it('bounds and orders sweeps, isolates failures, never submits tasks',async()=>{
  const findMany=vi.fn().mockResolvedValue([{id:'a'},{id:'b'}]);const action=vi.fn().mockRejectedValueOnce(Error()).mockResolvedValueOnce({});
  expect(await reconcileVideoBatch(action,{db:{generatedVideo:{findMany}} as any,maintenance:()=>false})).toBe(2);
  expect(action).toHaveBeenCalledTimes(2);expect(findMany).toHaveBeenCalledWith(expect.objectContaining({take:20,orderBy:[{updatedAt:'asc'},{id:'asc'}]}));
 });
 it('stops before another task if maintenance begins during a query',async()=>{
  let maintenance=false;const action=vi.fn(async()=>{maintenance=true});
  expect(await reconcileVideoBatch(action,{db:{generatedVideo:{findMany:async()=>[{id:'a'},{id:'b'}]}} as any,maintenance:()=>maintenance})).toBe(1);
 });
 it('filters to existing remote IDs or completed remote files and backs off errors',()=>{
  const q=JSON.stringify(recoveryWhere(new Date('2026-01-01T01:00:00Z')));
  expect(q).toContain('remoteTaskId');expect(q).toContain('startsWith');expect(q).toContain('00:30:00');expect(q).toContain('00:59:30');
 });
 it('completed archival has its own persistent budget and schedule, not a refreshable updatedAt delay',()=>{
  const branches=recoveryWhere(new Date()).OR!;expect(branches).toHaveLength(2);
  expect(branches[1]).toMatchObject({status:'completed',archiveReviewRequired:false,archiveAttempts:{lt:5},AND:expect.any(Array)});
  expect(JSON.stringify(branches[1])).toContain('archiveNextAttemptAt');expect(JSON.stringify(branches[1])).not.toContain('updatedAt');
 });
 it('can stop the scheduler before any sweep starts',async()=>{
  vi.useFakeTimers();const action=vi.fn();const stop=startVideoRecovery(action);stop();await vi.advanceTimersByTimeAsync(VIDEO_POLL_INTERVAL_MS*3);expect(action).not.toHaveBeenCalled();
 });
});
