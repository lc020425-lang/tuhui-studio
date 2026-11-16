import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import type { AgentChatMessage,AgentChatSessionDetail } from '../src/api/agent';
const api=vi.hoisted(()=>({detail:vi.fn()}));
vi.mock('../src/api/agent',()=>({getAgentSession:api.detail,createAgentBranch:vi.fn(),streamAgentMessage:vi.fn(),getAgentModels:vi.fn(),getAgentSessions:vi.fn(),createAgentSession:vi.fn(),updateAgentSession:vi.fn(),cancelAgentMessage:vi.fn(),deleteAgentSession:vi.fn()}));
vi.mock('../src/store/agentTurnController',()=>({connectAgentSession:vi.fn(()=>()=>{}),detachAgentMessageTransports:vi.fn(),startAgentMessageTransport:vi.fn(()=>new AbortController()),finishAgentMessageTransport:vi.fn()}));
import { useAgentStore } from '../src/store/agentStore';
import { useUserStore } from '../src/store';
const initial=useAgentStore.getState();
const sessionId='10000000-0000-4000-8000-000000000001';
const message=(position:number):AgentChatMessage=>({id:'m'+position,position,role:position%2?'assistant':'user',content:'内容'+position,status:'completed',error:'',images:[],imageCount:0,provider:'',model:'',createdAt:new Date(Date.UTC(2026,10,1,0,0,position)).toISOString(),completedAt:null,revision:1});
const session={id:sessionId,title:'长会话',provider:'p',model:'m',createdAt:'',updatedAt:'',messageCount:95,lastMessagePreview:''};
const view=(from:number,to:number,hasOlder:boolean,nextBefore:number|null):AgentChatSessionDetail=>({session,messages:Array.from({length:to-from+1},(_,i)=>message(from+i)),imageModels:[],pagination:{hasOlder,nextBefore}});
beforeEach(()=>{vi.resetAllMocks();useUserStore.getState().setAuth('fixture-alice','alice');useAgentStore.setState({...initial,sessions:[session],sessionsLoaded:true});});
afterEach(()=>{useUserStore.getState().logout();useAgentStore.setState(initial);});

describe('长会话历史分页',()=>{
 it('loads only the newest page and exposes an older cursor',async()=>{
  api.detail.mockResolvedValue(view(55,94,true,55));
  await useAgentStore.getState().openSession(sessionId);
  expect(api.detail).toHaveBeenCalledWith(sessionId,{limit:40});
  expect(useAgentStore.getState().messages).toHaveLength(40);
  expect(useAgentStore.getState().historyCursor).toBe(55);
 });
 it('prepends older pages without dropping the tail or duplicating rows',async()=>{
  api.detail.mockResolvedValueOnce(view(55,94,true,55));
  await useAgentStore.getState().openSession(sessionId);
  api.detail.mockResolvedValueOnce(view(15,54,true,15));
  await useAgentStore.getState().loadEarlierMessages();
  expect(api.detail).toHaveBeenLastCalledWith(sessionId,{limit:40,before:55});
  const messages=useAgentStore.getState().messages;
  expect(messages).toHaveLength(80);
  expect(messages[0].id).toBe('m15');expect(messages.at(-1)!.id).toBe('m94');
  expect(new Set(messages.map(m=>m.id)).size).toBe(80);
  expect(useAgentStore.getState().historyCursor).toBe(15);
  api.detail.mockResolvedValueOnce(view(0,14,false,null));
  await useAgentStore.getState().loadEarlierMessages();
  expect(useAgentStore.getState().messages).toHaveLength(95);
  expect(useAgentStore.getState().historyCursor).toBeNull();
 });
 it('keeps a failed older read retryable instead of silently truncating history',async()=>{
  api.detail.mockResolvedValueOnce(view(55,94,true,55));
  await useAgentStore.getState().openSession(sessionId);
  api.detail.mockRejectedValueOnce(new Error('网络中断'));
  await useAgentStore.getState().loadEarlierMessages();
  expect(useAgentStore.getState().error).toContain('网络中断');
  expect(useAgentStore.getState().historyCursor).toBe(55);
  expect(useAgentStore.getState().historyLoading).toBe(false);
  api.detail.mockResolvedValueOnce(view(15,54,true,15));
  await useAgentStore.getState().loadEarlierMessages();
  expect(useAgentStore.getState().historyCursor).toBe(15);
 });
 it('tail refresh does not move the cursor below already loaded rows',async()=>{
  api.detail.mockResolvedValueOnce(view(55,94,true,55));
  await useAgentStore.getState().openSession(sessionId);
  api.detail.mockResolvedValueOnce(view(55,94,true,55));
  await useAgentStore.getState().openSession(sessionId);
  expect(api.detail).toHaveBeenLastCalledWith(sessionId,{limit:40});
  expect(useAgentStore.getState().historyCursor).toBe(55);
  expect(useAgentStore.getState().messages.map(m=>m.id)).toContain('m60');
 });
 it('bridges a gap larger than the 40-row tail on reconnect',async()=>{
  api.detail.mockResolvedValueOnce(view(15,54,true,15));await useAgentStore.getState().openSession(sessionId);
  api.detail.mockResolvedValueOnce(view(85,124,true,85)).mockResolvedValueOnce(view(45,84,true,45));
  await useAgentStore.getState().openSession(sessionId);
  expect(useAgentStore.getState().messages.map(m=>m.position)).toEqual(Array.from({length:110},(_,i)=>i+15));
  expect(useAgentStore.getState().historyCursor).toBe(15);
 });
 it('ignores a stale older-page response after switching sessions',async()=>{
  api.detail.mockResolvedValueOnce(view(55,94,true,55));
  await useAgentStore.getState().openSession(sessionId);
  let release!: (value:AgentChatSessionDetail)=>void;
  api.detail.mockReturnValueOnce(new Promise(resolve=>{release=resolve}));
  const pending=useAgentStore.getState().loadEarlierMessages();
  useAgentStore.getState().openSession(null);
  release(view(15,54,true,15));
  await pending;
  expect(useAgentStore.getState().messages).toHaveLength(0);
  expect(useAgentStore.getState().historyCursor).toBeNull();
 });
});
