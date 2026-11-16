import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/utils/prisma',()=>({prisma:{}}));
vi.mock('../src/utils/logger',()=>({logger:{warn:vi.fn()}}));
import { archiveCompletedVideo } from '../src/services/videoArchive';
import { VideoDownloadHttpError, VideoArchiveConfigurationError, VIDEO_ARCHIVE_LEASE_MS } from '../src/services/videoArchivePolicy';
const now=new Date('2026-11-14T01:00:00Z');
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(now);});
afterEach(()=>vi.useRealTimers());
function matches(row:any,w:any):boolean {
 return Object.entries(w).every(([k,v]:any)=>{
  if(k==='AND')return v.every((x:any)=>matches(row,x));if(k==='OR')return v.some((x:any)=>matches(row,x));
  if(v && typeof v==='object' && !(v instanceof Date)){
   if(k==='user')return row.active===v.isActive;
   if('notIn'in v)return !v.notIn.includes(row[k]);
   if('lt'in v)return row[k]!==null&&row[k]<v.lt;
   if('lte'in v)return row[k]!==null&&row[k]<=v.lte;
   if('gt'in v)return row[k]!==null&&row[k]>v.gt;
   if('startsWith'in v)return v.mode==='insensitive'?row[k].toLowerCase().startsWith(v.startsWith.toLowerCase()):row[k].startsWith(v.startsWith);
   throw Error('unsupported fixture predicate '+k);
  }
  return row[k]===v;
 });
}
function fixture() {
 const row:any={id:'11111111-1111-4111-8111-111111111111',userId:'user',active:true,status:'completed',videoUrl:'https://fixture.invalid/original?private=secret',
  archiveSourceUrl:null,archiveAttempts:0,archiveNextAttemptAt:null,archiveReviewRequired:false,archiveErrorCode:null,pollOwner:null,pollLeaseUntil:null,pollEpoch:0,
  storageDir:'',completedAt:new Date('2026-10-15'),createdAt:new Date('2026-10-14'),remoteTaskId:'original-remote',acceptanceState:'reconciled',error:null};
 const update=vi.fn(async({where,data}:any)=>{
  if(!matches(row,where))return {count:0};
  for(const [k,v]of Object.entries(data) as any)row[k]=v&&typeof v==='object'&&'increment'in v?row[k]+v.increment:v;
  return {count:1};
 });
 const generatedVideo={updateMany:update,findFirst:vi.fn(async({where}:any)=>matches(row,where)?{...row}:null),findUnique:vi.fn(async()=>({...row}))};
 const db:any={generatedVideo,$transaction:async(fn:any)=>{const before={...row};try{return await fn({generatedVideo})}catch(e){Object.assign(row,before);throw e}}};
 const save=vi.fn(async()=>({videoUrl:'/videos/attempt-asset.mp4'}));const remove=vi.fn(async()=>true);
 const source=vi.fn(async()=>({url:row.videoUrl,credentials:{apiKey:'fixture-key',baseUrl:'https://fixture.invalid'}}));
 const maintenance=vi.fn(()=>false);
 const deps:any={db,storage:()=>({save,remove}),directory:()=>'/fixture/videos',maintenance};
 const run=(snapshot={...row})=>archiveCompletedVideo(snapshot as any,source,deps);
 return {row,db,save,remove,source,update,run,maintenance};
}
describe('archive lease and budget coordinator, real service / memory DB fixture',()=>{
 it('holds on first 404, keeps original metadata and never retries on stale caller',async()=>{
  const f=fixture(), before={...f.row};f.save.mockRejectedValue(new VideoDownloadHttpError(404));
  const result=await f.run();expect(result).toMatchObject({status:'completed',acceptanceState:before.acceptanceState,videoUrl:before.videoUrl,completedAt:before.completedAt,remoteTaskId:before.remoteTaskId,archiveReviewRequired:true,archiveErrorCode:'HTTP_404',archiveAttempts:1});
  await f.run(before);await f.run();expect(f.save).toHaveBeenCalledTimes(1);expect(f.remove).not.toHaveBeenCalled();expect(f.row.pollOwner).toBeNull();
 });
 it('budget is reserved before download; same stale snapshot wins only once',async()=>{
  const f=fixture(),before={...f.row};
  await Promise.all([f.run(before),f.run(before)]);
  expect(f.save).toHaveBeenCalledTimes(1);expect(f.row.archiveAttempts).toBe(1);expect(f.row.archiveSourceUrl).toBe(before.videoUrl);expect(f.row.videoUrl).toBe('/videos/attempt-asset.mp4');
 });
 it('transient retry schedule uses fresh durable attempts, even after a restart',async()=>{
  const f=fixture();f.save.mockRejectedValue(Error('temporary disk failure'));
  for(let i=1;i<=5;i++){
   await f.run();expect(f.row.archiveAttempts).toBe(i);const next=f.row.archiveNextAttemptAt;
   await f.run();expect(f.save).toHaveBeenCalledTimes(i);
   if(i<5){expect(+next).toBeGreaterThan(Date.now());vi.setSystemTime(next)}
  }
  expect(f.row.archiveReviewRequired).toBe(true);expect(f.row.archiveNextAttemptAt).toBeNull();vi.advanceTimersByTime(7*864e5);await f.run();expect(f.save).toHaveBeenCalledTimes(5);
 });
 it('configuration rejection never calls storage or rewrites generation',async()=>{
  const f=fixture();f.source.mockRejectedValue(new VideoArchiveConfigurationError());await f.run();
  expect(f.save).not.toHaveBeenCalled();expect(f.row.archiveErrorCode).toBe('CHANNEL_UNAVAILABLE');expect(f.row.status).toBe('completed');
 });
 it('commit acknowledgement loss keeps a file that the DB has committed',async()=>{
  const f=fixture();const update=f.update.getMockImplementation()!;
  f.update.mockImplementation(async args=>{const result=await update(args);if(args.data.videoUrl)throw Error('lost ack');return result});
  const row=await f.run();expect(row.videoUrl).toBe('/videos/attempt-asset.mp4');expect(f.remove).not.toHaveBeenCalled();expect(f.row.archiveReviewRequired).toBe(false);
 });
 it('unknown DB outcome after local file write never unlinks the file',async()=>{
  const f=fixture();const update=f.update.getMockImplementation()!;
  f.update.mockImplementation(async args=>{if(args.data.videoUrl){f.db.generatedVideo.findUnique.mockRejectedValue(Error('db unreachable'));throw Error('commit unknown')}return update(args)});
  await expect(f.run()).rejects.toThrow('commit unknown');expect(f.remove).not.toHaveBeenCalled();
 });
 it('expired lease cannot persist output or remove another owner lease',async()=>{
  const f=fixture();f.save.mockImplementation(async()=>{vi.advanceTimersByTime(VIDEO_ARCHIVE_LEASE_MS+1);f.row.pollOwner='new-owner';f.row.pollEpoch++;return {videoUrl:'/videos/attempt-asset.mp4'}});
  await f.run();expect(f.row.videoUrl).toContain('https:');expect(f.row.pollOwner).toBe('new-owner');expect(f.remove).toHaveBeenCalledWith('/videos/attempt-asset.mp4');
 });
 it('active lease or maintenance performs no download/claim',async()=>{
  const f=fixture();f.row.pollLeaseUntil=new Date(+now+60000);await f.run();expect(f.save).not.toHaveBeenCalled();expect(f.row.archiveAttempts).toBe(0);
  f.maintenance.mockReturnValue(true);f.update.mockClear();await f.run();expect(f.update).not.toHaveBeenCalled();
 });
 it('failed claim read rolls back budget and lease together',async()=>{
  const f=fixture();f.db.generatedVideo.findFirst.mockResolvedValue(null);await expect(f.run()).rejects.toThrow('disappeared');
  expect(f.row.archiveAttempts).toBe(0);expect(f.row.pollOwner).toBeNull();expect(f.save).not.toHaveBeenCalled();
 });
 it('does not derive local archive availability by overwriting an original relative URL',async()=>{
  const f=fixture();f.row.archiveSourceUrl='/v1/videos/original/content';await f.run();expect(f.row.archiveSourceUrl).toBe('/v1/videos/original/content');
 });
 it('fifth crashed attempt cannot be reclaimed later',async()=>{
  const f=fixture();f.row.archiveAttempts=5;f.row.pollLeaseUntil=new Date(+now-1);await f.run();expect(f.save).not.toHaveBeenCalled();expect(f.update).not.toHaveBeenCalled();
 });
});
