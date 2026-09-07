import {HttpError} from '../utils/httpError';
import {ImageRequestRejected} from './errors';
import type {ImageExecutionAdapter,ImageLease} from './types';
import type {ImageScheduler} from './scheduler';
/** One independently recoverable phase. Hosting/startup/poll scheduling is explicit
 * and must not be tied to an Express response or enabled without a real adapter. */
export async function runImageWorkerOnce(queue:ImageScheduler,adapter:ImageExecutionAdapter){
 const saving=await queue.claimStorage();const job=saving||await queue.claimModel();
 if(!job)return {worked:false as const};
 async function heartbeat<T>(work:()=>Promise<T>):Promise<T>{
  let renewal:Promise<void>|undefined,lost=false;
  const timer=setInterval(()=>{if(renewal)return;renewal=queue.renew(job!).catch(()=>{lost=true;}).finally(()=>{renewal=undefined;});},await queue.heartbeatMs());
  timer.unref();
  try{const value=await work();if(lost)throw new HttpError(409,'Image task lease was lost');return value;}
  finally{clearInterval(timer);await renewal;}
 }
 async function safelyTransition(work:()=>Promise<void>){try{await work();}catch(error){if(!(error instanceof HttpError)||error.statusCode!==409)throw error;/* Recovery, not another model call, owns expired leases. */}}
 if(saving){
  try{const version=await heartbeat(()=>adapter.store(job));await queue.complete(job,version);}
  catch{await safelyTransition(()=>queue.failStorage(job));}
 }else{
  let admitted=false;
  try{
   const receipt=await heartbeat(async()=>{await adapter.authorize(job);await queue.beginModel(job);admitted=true;return adapter.generateToStaging(job);});
   await queue.acceptOutput(job,receipt);
  }catch(error){await safelyTransition(()=>admitted?(error instanceof ImageRequestRejected?queue.failModel(job,error.code,error.requestSent):queue.interrupt(job)):queue.rejectBeforeStart(job));}
 }
 return {worked:true as const,phase:saving?'storage' as const:'model' as const,jobId:job.id};
}
