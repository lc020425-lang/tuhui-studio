import type {PrismaClient} from '@prisma/client';
import {createImageTaskHost} from '../imageJobs/host';
import {createImageScheduler} from '../imageJobs/scheduler';
import {createImageJobStorage} from '../imageJobs/storage';
import {runImageWorkerOnce} from '../imageJobs/worker';
import {createSampleExecutionAdapter} from './execution';
import {samplesSchemaReady} from './schema';
import {isMaintenanceActive,trackMaintenanceWork} from '../services/maintenance';
import {logger} from '../utils/logger';
export async function recoverSampleOutputs(db:PrismaClient,queue:ReturnType<typeof createImageScheduler>,storage:Pick<ReturnType<typeof createImageJobStorage>,'findStaged'>){
 await queue.recover();const rows=await db.imageJob.findMany({where:{status:'interrupted',holdsModelSlot:true,modelAttempts:1},include:{batch:true},take:32,orderBy:{createdAt:'asc'}});
 for(const row of rows){try{const receipt=await storage.findStaged(row);if(receipt)await queue.restoreStagedOutput(row.id,receipt);}catch{/* Preserve the suspect result for manual review; never block unrelated tasks or replay its model. */}}
}

/** Start only after checked task tables exist. No model/config probing on startup. */
export async function startSampleWorkers(db:PrismaClient){
 if(!await samplesSchemaReady(db))return null;
 let stopping=false;
 const queue=createImageScheduler(db,{mayClaim:()=>!stopping&&!isMaintenanceActive()}),storage=createImageJobStorage(db),adapter=createSampleExecutionAdapter(db);let lastError=0;
 const recover=()=>recoverSampleOutputs(db,queue,storage);
 const host=createImageTaskHost({maxWorkers:4,pollMs:1000,isPaused:isMaintenanceActive,
  runOnce:()=>trackMaintenanceWork(()=>runImageWorkerOnce(queue,adapter)),recover:()=>trackMaintenanceWork(recover),
  onError:()=>{if(Date.now()-lastError>30000){lastError=Date.now();logger.warn('Persistent image worker check failed; bounded recovery will retry without exposing upstream errors');}},
 });await host.start();return {stop:async()=>{stopping=true;await host.stop();}};
}
