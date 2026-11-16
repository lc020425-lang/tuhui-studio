import { streamAgentSession, type AgentSessionEvent } from '../api/agent';
const messages = new Map<string,AbortController>();
export function startAgentMessageTransport(id:string):AbortController { const controller=new AbortController();messages.set(id,controller);return controller; }
export function finishAgentMessageTransport(id:string,controller:AbortController):void { if(messages.get(id)===controller)messages.delete(id); }
export function detachAgentMessageTransports():void { for(const c of messages.values())c.abort();messages.clear(); }
/** One session subscription plus one bounded compensation read. Cleanup disconnects, never cancels. */
export function connectAgentSession(id:string,onUpdate:(event:AgentSessionEvent)=>void,refresh:(deep?:boolean)=>Promise<void>):()=>void {
  let closed=false,timer:ReturnType<typeof setTimeout>|undefined,connection:AbortController|undefined;
  let refreshing=false;
  let deepPending=false;
  const compensate=async(deep=false)=>{if(closed)return;if(refreshing){deepPending ||= deep;return;}refreshing=true;try{await refresh(deep);}finally{refreshing=false;if(deepPending&&!closed){deepPending=false;void compensate(true);}}};
  const loop=async()=>{ if(closed)return;connection=new AbortController();try{await streamAgentSession(id,event=>{if(!closed)onUpdate(event);},connection.signal);}catch{/* detail compensation remains authoritative */}if(!closed){await compensate(true);timer=setTimeout(()=>void loop(),3000);} };
  const interval=setInterval(()=>{if(document.visibilityState!=='hidden')void compensate();},10000);
  const visible=()=>{if(document.visibilityState==='visible')void compensate(true);};
  document.addEventListener('visibilitychange',visible);
  void compensate(true).then(()=>{if(!closed)void loop();});
  return ()=>{closed=true;connection?.abort();if(timer)clearTimeout(timer);clearInterval(interval);document.removeEventListener('visibilitychange',visible);};
}
