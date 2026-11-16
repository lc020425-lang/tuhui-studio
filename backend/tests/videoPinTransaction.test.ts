import { beforeEach,afterEach,describe,it,expect,vi } from 'vitest';
const m=vi.hoisted(()=>({quota:0,video:null as any,pin:null as any,failPin:false,failTask:false}));
vi.mock('../src/utils/prisma',()=>({prisma:{}}));
vi.mock('../src/services/generationQuota',()=>({
 reserveGenerationSlot:async()=>{m.quota++;},
 withGenerationQuotaTransaction:async(_op:string,fn:any)=>{
  const before={quota:m.quota,video:m.video,pin:m.pin};
  try{return await fn({generatedVideo:{create:async({data}:any)=>{if(m.failTask)throw Error('task insert failed');m.video={...data};return m.video}},$executeRaw:async(...values:any[])=>{if(m.failPin)throw Error('pin insert failed');m.pin=values;return 1}})}
  catch(e){Object.assign(m,before);throw e;}
 },
}));
import { queueVideoSubmission } from '../src/modules/video/videoSubmission.service';
beforeEach(()=>{Object.assign(m,{quota:0,video:null,pin:null,failPin:false,failTask:false});vi.stubEnv('VIDEO_CHANNEL_PINNING','true')});
afterEach(()=>vi.unstubAllEnvs());
const task={id:'fixture',userId:'user',provider:'channel',model:'video',prompt:'fixture',mode:'text',width:1280,height:720,numFrames:121,frameRate:24};
describe('video pin shares task quota transaction',()=>{
 it('rolls back task and quota when pin persistence fails',async()=>{
  m.failPin=true;await expect(queueVideoSubmission(task,'a'.repeat(64))).rejects.toThrow('pin insert');expect(m.quota).toBe(0);expect(m.video).toBeNull();
 });
 it('missing required pin rolls back instead of creating an unpinned new task',async()=>{
  await expect(queueVideoSubmission(task)).rejects.toThrow();expect(m.quota).toBe(0);expect(m.video).toBeNull();
 });
 it('commits one task, one reservation and its revision together',async()=>{
  const result=await queueVideoSubmission(task,'a'.repeat(64));expect(result.id).toBe(task.id);expect(m.quota).toBe(1);expect(m.pin).toContain(task.id);expect(m.pin).toContain('a'.repeat(64));
 });
 it('task insert failure never commits pin or quota',async()=>{
  m.failTask=true;await expect(queueVideoSubmission(task,'a'.repeat(64))).rejects.toThrow('task insert');expect(m.quota).toBe(0);expect(m.pin).toBeNull();
 });
});
