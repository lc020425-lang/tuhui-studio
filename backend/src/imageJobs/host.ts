export interface ImageTaskHostOptions {
 runOnce:()=>Promise<{worked:boolean}>;recover:()=>Promise<void>;isPaused:()=>boolean;
 maxWorkers?:number;pollMs?:number;onError?:()=>void;
}
/** Fixed-size asynchronous consumers; empty queues never spin or accumulate work. */
export function createImageTaskHost(options:ImageTaskHostOptions){
 const maximum=options.maxWorkers??4,pollMs=options.pollMs??1000;
 if(!Number.isInteger(maximum)||maximum<1||maximum>8||!Number.isInteger(pollMs)||pollMs<250||pollMs>10000)throw Error('Invalid image worker bounds');
 const inFlight=new Set<Promise<void>>();let running=false,timer:ReturnType<typeof setInterval>|undefined,tick:Promise<void>|null=null,startPromise:Promise<void>|null=null,lastRecovery=0;
 const report=()=>{try{options.onError?.();}catch{/* Error reporting must not leak or break lease recovery. */}};
 async function pump(){if(!running||options.isPaused())return;
  if(Date.now()-lastRecovery>=10000){await options.recover();lastRecovery=Date.now();}
  if(!running||options.isPaused())return;
  while(inFlight.size<maximum){let work:Promise<void>;work=Promise.resolve().then(async()=>{if(running&&!options.isPaused())await options.runOnce();}).catch(report).finally(()=>{inFlight.delete(work);});inFlight.add(work);}
 }
 function schedule(){if(tick||!running)return;tick=pump().catch(report).finally(()=>{tick=null;});}
 async function start(){if(startPromise)return startPromise;startPromise=(async()=>{running=true;try{await options.recover();lastRecovery=Date.now();if(running){timer=setInterval(schedule,pollMs);timer.unref();}}catch{running=false;report();throw Error('Image task startup recovery failed');}})();return startPromise;}
 async function stop(){running=false;if(timer)clearInterval(timer);await startPromise?.catch(()=>{});await tick;await Promise.allSettled([...inFlight]);}
 return {start,stop};
}
