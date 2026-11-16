import { beforeEach, describe, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({row:null as any,journal:null as any,generate:vi.fn(),save:vi.fn(),release:vi.fn(),resolve:vi.fn()}));
const cas=(where:any,data:any)=>{
 if(!m.row||where.id!==m.row.id)return {count:0};
 if(where.attempts!==undefined&&where.attempts!==m.row.attempts)return {count:0};
 if(where.status&&(typeof where.status==='string'?m.row.status!==where.status:!where.status.in.includes(m.row.status)))return {count:0};
 for(const [k,v] of Object.entries(data) as any)m.row[k]=v&&typeof v==='object'&&'increment'in v?m.row[k]+v.increment:v;
 return {count:1};
};
vi.mock('../src/utils/prisma',()=>({prisma:{generatedImage:{findUnique:async()=>({...m.row}),updateMany:async({where,data}:any)=>cas(where,data)},$transaction:async(fn:any)=>fn({generatedImage:{updateMany:async({where,data}:any)=>cas(where,data)}})}}));
vi.mock('../src/services/paidImageRuntime',()=>({
 paidImageProtectionEnabled:()=>true,imageChannelVault:()=>({resolve:m.resolve}),
 imageDispatchStore:()=>({insertIfAbsent:async(r:any)=>{m.journal??={...r};return {...m.journal}},read:async()=>m.journal,
 compareAndSet:async(a:any,b:any)=>{if(m.journal.version!==a.version||m.journal.state!==a.state)return false;m.journal={...b};return true}}),
 holdImageForReview:async(id:string,attempts:number)=>cas({id,attempts,status:{in:['pending','running']}},{status:'needs_review'}),
}));
vi.mock('../src/queue/generationEvents',()=>({publishGenerationState:async()=>{}}));
vi.mock('../src/utils/logger',()=>({logger:{info:vi.fn(),warn:vi.fn(),error:vi.fn()}}));
vi.mock('../src/utils/databaseRetry',()=>({withDatabaseRetry:async(_n:string,fn:any)=>fn()}));
vi.mock('../src/utils/apiKeyCrypto',()=>({decryptApiKey:()=>'',decryptProxyUrl:()=>''}));
vi.mock('../src/services/aiProviders',()=>({isCustomProviderName:()=>false,getProvider:()=>({generate:m.generate})}));
vi.mock('../src/services/imageStorage',()=>({getUploadDirectory:()=>'/fixture',getImageStorage:()=>({save:m.save,remove:async()=>({failedPaths:[]})})}));
vi.mock('../src/services/generationQuota',()=>({localDayBounds:()=>({date:new Date()}),releaseGenerationSlot:m.release}));
vi.mock('../src/services/usageStats',()=>({recordGenerationSuccess:async()=>{}}));
import { runGenerationAttempt } from '../src/services/generationRunner';
beforeEach(()=>{
 vi.clearAllMocks();m.journal=null;
 m.row={id:'fixture',status:'pending',attempts:0,execution:'server',provider:'test',model:'image',prompt:'fixture',negPrompt:'',style:'default',width:1024,height:1024,quality:'standard',storageDir:'/fixture',requestHash:'a'.repeat(64),jobPayload:JSON.stringify({channelRevision:'b'.repeat(64)})};
 m.resolve.mockResolvedValue({provider:'test',model:'image',protocol:'builtin',baseUrl:null,apiKey:'fixture-key',proxyUrl:null,capabilities:{textToImage:true}});
 m.generate.mockResolvedValue({imageUrl:'fixture',duration:1});m.save.mockResolvedValue({imageUrl:'/uploads/fixture.png',thumbnailUrl:'/uploads/fixture.webp'});
});
describe('actual generationRunner with persistent dispatch contract (offline mocks)',()=>{
 it('completes a pinned request once and ignores subsequent delivery',async()=>{
  await runGenerationAttempt({generationId:'fixture',schemaVersion:2});
  expect(m.row.status).toBe('completed');expect(m.journal.state).toBe('accepted');
  await runGenerationAttempt({generationId:'fixture',schemaVersion:2});expect(m.generate).toHaveBeenCalledTimes(1);
 });
 it('timeout is held and never causes a second upstream call or refund',async()=>{
  m.generate.mockRejectedValue(Error('socket lost'));
  await runGenerationAttempt({generationId:'fixture',schemaVersion:2});
  expect(m.row.status).toBe('needs_review');expect(m.journal.state).toBe('unknown');
  await runGenerationAttempt({generationId:'fixture',schemaVersion:2});expect(m.generate).toHaveBeenCalledTimes(1);expect(m.release).not.toHaveBeenCalled();
 });
 it('stalled re-delivery with sending journal does not send again',async()=>{
  m.journal={taskId:'fixture',requestHash:'a'.repeat(64),channelRevision:'b'.repeat(64),requestId:'stable',state:'sending',version:1,safeToRetry:false};
  await runGenerationAttempt({generationId:'fixture',schemaVersion:2});expect(m.generate).not.toHaveBeenCalled();expect(m.row.status).toBe('needs_review');
 });
 it('legacy payload or revoked snapshot is held without provider call',async()=>{
  m.row.jobPayload='{}';await runGenerationAttempt({generationId:'fixture',schemaVersion:2});expect(m.row.status).toBe('needs_review');expect(m.generate).not.toHaveBeenCalled();
 });
 it('a pre-protection v1 payload is never sent again after the switch',async()=>{
  await runGenerationAttempt({generationId:'fixture',schemaVersion:1});
  expect(m.row.status).toBe('needs_review');expect(m.generate).not.toHaveBeenCalled();expect(m.journal).toBeNull();expect(m.release).not.toHaveBeenCalled();
 });
 it('paid upstream success followed by storage failure never auto-regenerates',async()=>{
  m.save.mockRejectedValue(Error('disk unavailable'));
  await runGenerationAttempt({generationId:'fixture',schemaVersion:2});expect(m.journal.state).toBe('accepted');expect(m.row.status).toBe('needs_review');expect(m.release).not.toHaveBeenCalled();
 });
});
