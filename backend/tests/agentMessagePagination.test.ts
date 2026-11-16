import express from 'express';
import request from 'supertest';
import { beforeEach,describe,expect,it,vi } from 'vitest';
const f=vi.hoisted(()=>{
 const rows=Array.from({length:95},(_,i)=>({id:'m'+i,position:i,sessionId:'11111111-1111-4111-8111-111111111111',role:i%2?'assistant':'user',updatedAt:new Date(Date.UTC(2026,10,1,0,0,i))}));
 const db={
  agentChatSession:{
   findFirst:vi.fn(async()=>({id:'session',userId:'owner',title:'long',provider:'p',model:'m',createdAt:new Date(),updatedAt:new Date(),_count:{messages:0},messages:[]})),
   findUnique:vi.fn(async()=>({id:'session',userId:'owner',title:'long',provider:'p',model:'m',createdAt:new Date(),updatedAt:new Date(),_count:{messages:0},messages:[]})),
  },
  agentChatMessage:{
   findMany:vi.fn(async({where,take,orderBy}:any)=>rows.filter(r=>(!where.position||r.position<where.position.lt)&&(!where.updatedAt||r.updatedAt>=where.updatedAt.gte))
    .sort((a,b)=>orderBy.position==='desc'?b.position-a.position:orderBy.position==='asc'?a.position-b.position:a.updatedAt-b.updatedAt).slice(0,take)),
   findManyStates:vi.fn(),
  },
  $queryRaw:vi.fn(async()=>[]),
 };
 return {rows,db};
});
vi.mock('../src/utils/prisma',()=>({prisma:{...f.db,agentChatMessage:{...f.db.agentChatMessage,findMany:async({where,take,orderBy}:any)=>{
 const list=await f.db.agentChatMessage.findMany({where,take,orderBy});
 return list.map((r:any)=>({...r,content:'',status:'completed',error:'',imageCount:0,provider:'',model:'',createdAt:new Date(),completedAt:null,updatedAt:r.updatedAt,revision:1,textOffset:0,trace:'[]',images:[],attachments:[]}));
},},agentChatImage:{findMany:vi.fn(async()=>[])},generatedImage:{findMany:vi.fn(async()=>[]),updateMany:vi.fn()},$transaction:async(action:any)=>action({})}}));
vi.mock('../src/utils/logger',()=>({logger:{info:vi.fn(),warn:vi.fn(),error:vi.fn()}}));
vi.mock('../src/utils/databaseRetry',()=>({withDatabaseRetry:async(_l:string,a:any)=>a(),withSerializedDatabaseWrite:async(_l:string,a:any)=>a()}));
vi.mock('../src/services/agent/runtime',()=>({reconcileAgentTurns:vi.fn(),AGENT_LEASE_MS:1000,cancelAgentMessage:vi.fn()}));
vi.mock('../src/services/agent/image-tool',()=>({readAgentImageSnapshots:vi.fn(async()=>[]),keepAgentImages:vi.fn()}));
vi.mock('../src/services/agent/session-events',()=>({openAgentSessionEvents:vi.fn()}));
vi.mock('../src/services/maintenance',()=>({trackMaintenanceWork:vi.fn()}));
vi.mock('../src/services/imageModelCatalog',()=>({loadImageToolModels:vi.fn(async()=>({models:[]}))}));
vi.mock('../src/services/agent/turn-service',()=>({prepareAgentTurn:vi.fn(),runAgentTurn:vi.fn()}));
vi.mock('../src/services/languageModelConfig',()=>({loadLanguageModelConfig:vi.fn(),languageModelLabel:vi.fn(),resolveLanguageModel:vi.fn()}));
vi.mock('../src/middleware/auth',()=>({userAuthMiddleware:(req:any,_res:any,next:any)=>{req.userId='owner';next()},requireUserPermission:()=>(_a:any,_b:any,n:any)=>n()}));
vi.mock('../src/middleware/rateLimits',()=>({agentChatRateLimit:(_a:any,_b:any,n:any)=>n()}));
import { agentRouter } from '../src/routes/agent';
import { getAgentSession } from '../src/services/agent/session-service';
const app=express();app.use(express.json());app.use('/api/agent',agentRouter);
app.use((e:any,_q:any,r:any,_n:any)=>r.status(e.statusCode||500).json({error:e.message}));
beforeEach(()=>vi.clearAllMocks());
describe('agent message pagination',()=>{
 it('returns only a bounded newest page with an older cursor',async()=>{
  const res=await request(app).get('/api/agent/sessions/11111111-1111-4111-8111-111111111111?limit=40');
  expect(res.status).toBe(200);expect(res.body.messages).toHaveLength(40);
  expect(res.body.messages.at(-1).id).toBe('m94');expect(res.body.messages[0].id).toBe('m55');
  expect(res.body.pagination).toEqual({hasOlder:true,nextBefore:55});
 });
 it('walks backwards without duplicates or gaps',async()=>{
  const first=await request(app).get('/api/agent/sessions/11111111-1111-4111-8111-111111111111?limit=40');
  const second=await request(app).get(`/api/agent/sessions/11111111-1111-4111-8111-111111111111?limit=40&before=${first.body.pagination.nextBefore}`);
  expect(second.body.messages[0].id).toBe('m15');expect(second.body.messages.at(-1).id).toBe('m54');
  const third=await request(app).get(`/api/agent/sessions/11111111-1111-4111-8111-111111111111?limit=40&before=${second.body.pagination.nextBefore}`);
  expect(third.body.messages.map((m:any)=>m.id)).toEqual(f.rows.slice(0,15).map(r=>r.id));
  expect(third.body.pagination).toEqual({hasOlder:false,nextBefore:null});
 });
 it.each(['0','101','abc','1.5','-1'])('rejects invalid limit %s without reading history',async limit=>{
  const res=await request(app).get(`/api/agent/sessions/11111111-1111-4111-8111-111111111111?limit=${limit}`);
  expect(res.status).toBe(400);expect(f.db.agentChatMessage.findMany).not.toHaveBeenCalled();
 });
 it('adds rows updated outside the tail so missed notices heal without full history',async()=>{
  const original=f.rows[2].updatedAt;
  f.rows[2].updatedAt=new Date('2026-11-02T00:00:00Z');
  const detail=await getAgentSession('owner','11111111-1111-4111-8111-111111111111',{limit:40},'2026-11-01T00:01:10.000Z').finally(()=>{f.rows[2].updatedAt=original;});
  const ids=detail.messages.map(m=>m.id);
  expect(ids).toHaveLength(41);expect(ids).toContain('m2');expect(ids).toContain('m94');expect(ids).not.toContain('m0');
  expect(detail.pagination).toEqual({hasOlder:true,nextBefore:55});
 });
 it('does not scan for updates when the whole session already fits one page',async()=>{
  const detail=await getAgentSession('owner','11111111-1111-4111-8111-111111111111',{limit:100},'2026-11-01T00:01:10.000Z');
  expect(detail.messages).toHaveLength(95);expect(detail.pagination).toEqual({hasOlder:false,nextBefore:null});
  expect(f.db.agentChatMessage.findMany).toHaveBeenCalledTimes(1);
 });
 it('keeps legacy full read when no paging parameters are sent',async()=>{
  const res=await request(app).get('/api/agent/sessions/11111111-1111-4111-8111-111111111111');
  expect(res.status).toBe(200);expect(res.body.messages).toHaveLength(95);expect(res.body.pagination).toBeUndefined();
 });
});
