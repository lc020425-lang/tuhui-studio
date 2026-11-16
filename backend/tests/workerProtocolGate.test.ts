import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
const m=vi.hoisted(()=>({members:[] as string[],up:true}));
vi.mock('../src/queue/redis',()=>({withControlRedis:async(fn:any)=>{if(!m.up)throw Error('redis down');return fn({zrangebyscore:async()=>m.members,zcount:async()=>m.members.length,zrem:async()=>1,zadd:async()=>1,zremrangebyscore:async()=>0})},withQueueDeadline:(p:any)=>p,redisConnectionOptions:()=>({}),
 queueOperationTimeoutMs:()=>1000}));
vi.mock('../src/utils/logger',()=>({logger:{info:vi.fn(),warn:vi.fn(),error:vi.fn()}}));
vi.mock('../src/services/generation',()=>({failGeneration:vi.fn()}));
vi.mock('../src/services/generationRunner',()=>({runGenerationAttempt:vi.fn()}));
vi.mock('../src/utils/prisma',()=>({prisma:{generatedImage:{findMany:vi.fn()}}}));
import { assertGenerationAvailable,generationJobSchemaVersion,GENERATION_JOB_ATTEMPTS } from '../src/queue/generationQueue';
import { getLiveGenerationWorkerSchemas } from '../src/queue/workerHeartbeat';
beforeEach(()=>{m.members=[];m.up=true;vi.unstubAllEnvs();});
afterEach(()=>vi.unstubAllEnvs());

describe('worker/API job protocol gate',()=>{
 it('defaults to legacy version 1 and requires only old workers',async()=>{
  m.members=['host:1:uuid;v=1'];expect(generationJobSchemaVersion()).toBe(1);
  await expect(assertGenerationAvailable()).resolves.toBeUndefined();
 });
 it('paid protection submits version 2',()=>{
  vi.stubEnv('PAID_IMAGE_PROTECTION','true');
  expect(generationJobSchemaVersion()).toBe(2);
  expect(GENERATION_JOB_ATTEMPTS).toBe(2);
 });
 it('refuses paid submissions while only legacy workers are live',async()=>{
  vi.stubEnv('PAID_IMAGE_PROTECTION','true');m.members=['old:1:x;v=1','new:2:x;v=2'];
  await expect(assertGenerationAvailable()).rejects.toMatchObject({statusCode:503});
 });
 it('allows paid submissions only when every live worker understands v2',async()=>{
  vi.stubEnv('PAID_IMAGE_PROTECTION','true');m.members=['new:2:x;v=2','other:3:y;v=2'];
  await expect(assertGenerationAvailable()).resolves.toBeUndefined();
 });
 it('treats a heartbeat without a version as incapable, not as unknown-ok',async()=>{
  m.members=['legacy:1:uuid'];expect(await getLiveGenerationWorkerSchemas()).toEqual([{identity:'legacy:1:uuid',version:0}]);
  vi.stubEnv('PAID_IMAGE_PROTECTION','true');
  await expect(assertGenerationAvailable()).rejects.toMatchObject({statusCode:503});
 });
 it('also refuses unprotected v1 submissions to a v2-only worker', async()=>{
  m.members=['new:2:x;v=2'];await expect(assertGenerationAvailable()).rejects.toMatchObject({statusCode:503});
 });
 it('fails closed when no worker or Redis is available',async()=>{
  await expect(assertGenerationAvailable()).rejects.toMatchObject({statusCode:503});
  m.members=['host:1:x;v=2'];m.up=false;
  await expect(assertGenerationAvailable()).rejects.toMatchObject({statusCode:503});
 });
 it('parses only the trailing version marker from replica identities',async()=>{
  m.members=['p;v=2','name:1:uuid;v=2'];
  expect(await getLiveGenerationWorkerSchemas()).toEqual([{identity:'p',version:2},{identity:'name:1:uuid',version:2}]);
 });
});
