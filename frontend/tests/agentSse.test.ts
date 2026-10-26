import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/store',()=>({useUserStore:{getState:()=>({token:null})}}));
vi.mock('../src/api/index',()=>({apiClient:{}}));
import { streamAgentMessage } from '../src/api/agent';
afterEach(()=>vi.unstubAllGlobals());
describe('Agent event transport',()=>{
 it('dispatches an event id once even when the same frame is repeated',async()=>{
  const delta='event: delta\ndata: '+JSON.stringify({eventId:'repeat-id',text:'增量'})+'\n\n';
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(delta+delta,{headers:{'content-type':'text/event-stream'}})));
  const onDelta=vi.fn();await streamAgentMessage('session',{content:'fixture'},{onDelta});expect(onDelta).toHaveBeenCalledTimes(1);
 });
});
