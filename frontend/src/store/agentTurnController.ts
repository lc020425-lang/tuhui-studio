import { streamAgentSession, type AgentSessionEvent } from '../api/agent';
const messages = new Map<string,AbortController>();
export function startAgentMessageTransport(id:string):AbortController { const controller=new AbortController();messages.set(id,controller);return controller; }
export function finishAgentMessageTransport(id:string,controller:AbortController):void { if(messages.get(id)===controller)messages.delete(id); }
export function detachAgentMessageTransports():void { for(const c of messages.values())c.abort();messages.clear(); }
/** One session subscription plus one bounded compensation read. Cleanup disconnects, never cancels. */
export function connectAgentSession(id:string,onUpdate:(event:AgentSessionEvent)=>void,refresh:()=>Promise<void>, check?:()=>Promise<void>):()=>void {
  let closed=false,timer:ReturnType<typeof setTimeout>|undefined,connection:AbortController|undefined;
  let refreshing=false;
  const compensate=async()=>{if(closed||refreshing)return;refreshing=true;try{await refresh();}finally{refreshing=false;}};
  const loop=async()=>{ if(closed)return;connection=new AbortController();try{await streamAgentSession(id,event=>{if(!closed)onUpdate(event);},connection.signal);}catch{/* detail compensation remains authoritative */}if(!closed){await compensate();timer=setTimeout(()=>void loop(),3000);} };
  const interval=setInterval(()=>{if(document.visibilityState!=='hidden' && !refreshing){refreshing=true;void (check || refresh)().catch(()=>undefined).finally(()=>{refreshing=false;});}},10000);
  const visible=()=>{if(document.visibilityState==='visible')void compensate();};
  document.addEventListener('visibilitychange',visible);
  void compensate().then(()=>{if(!closed)void loop();});
  return ()=>{closed=true;connection?.abort();if(timer)clearTimeout(timer);clearInterval(interval);document.removeEventListener('visibilitychange',visible);};
}
