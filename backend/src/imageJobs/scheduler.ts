import {randomUUID} from 'node:crypto';
import type {Prisma,PrismaClient} from '@prisma/client';
import type {IdentityActor} from '../identity/types';
import {identityWrite,requireCurrentAccount} from '../identity/transaction';
import {HttpError} from '../utils/httpError';
import {reserveGenerationSlot,releaseGenerationSlot} from '../services/generationQuota';
import {assetId} from '../assets/validation';
import {assertBatchExecutable} from './access';
import {queueLimits,stagingReceipt} from './validation';
import type {ImageLease} from './types';
const unleased={leaseToken:null,leaseExpiresAt:null};
const conflict=()=>new HttpError(409,'Image task lease is expired, replaced or already completed');
export function createImageScheduler(db:PrismaClient,options:{now?:()=>Date;mayClaim?:()=>boolean}={}){
 const clock=options.now||(()=>new Date());
 const permitted=()=>options.mayClaim?.()!==false;const claimPaused=new Error('Image claim paused');
 const pausedResult=(error:unknown):null=>{if(error===claimPaused)return null;throw error;};
 const policy=(tx:Prisma.TransactionClient)=>tx.imageQueuePolicy.findUniqueOrThrow({where:{id:'default'}});
 async function configure(actor:IdentityActor,value:unknown){const limits=queueLimits(value);return identityWrite(db,async tx=>{
  await requireCurrentAccount(tx,actor,true);
  const current=await policy(tx);
  if(current.leaseMs!==limits.leaseMs&&await tx.imageJob.findFirst({where:{leaseToken:{not:null}},select:{id:true}}))throw new HttpError(409,'Wait for active image leases to finish before changing their duration');
  return tx.imageQueuePolicy.update({where:{id:'default'},data:{globalLimit:limits.global,providerLimit:limits.provider,userLimit:limits.user,storageLimit:limits.storage,leaseMs:limits.leaseMs,maxStorageAttempts:limits.maxStorageAttempts}});
 });}
 async function lease(tx:Prisma.TransactionClient,claim:Pick<ImageLease,'id'|'leaseToken'>,phase?:string){
  const row=await tx.imageJob.findUnique({where:{id:claim.id},include:{batch:true}});
  if(!row||!claim.leaseToken||row.leaseToken!==claim.leaseToken||!row.leaseExpiresAt||row.leaseExpiresAt<=clock()||!['generating','saving'].includes(row.status)||(phase&&row.status!==phase))throw conflict();
  return row as ImageLease;
 }
 async function recoverIn(tx:Prisma.TransactionClient){
  const now=clock(),p=await policy(tx);
  const expired=await tx.imageJob.findMany({where:{status:{in:['generating','saving']},leaseExpiresAt:{lte:now}}});
  for(const row of expired){
   if(row.status==='saving'&&await finishCommitted(tx,row.id))continue;
   const terminal=row.status==='saving'&&row.storageAttempts>=p.maxStorageAttempts;
   await tx.imageJob.update({where:{id:row.id},data:row.status==='generating'
    ? {...unleased,status:row.modelStartedAt?'interrupted':'queued',holdsModelSlot:Boolean(row.modelStartedAt),errorCode:row.modelStartedAt?'OUTCOME_UNKNOWN':null,finishedAt:row.modelStartedAt?now:null}
    : {...unleased,status:terminal?'failed':'saving',errorCode:terminal?'STORAGE_RETRIES_EXHAUSTED':'STORAGE_INTERRUPTED',notBefore:now,finishedAt:terminal?now:null}});
  }
  return expired.length;
 }
 async function recover(){return identityWrite(db,recoverIn);}
 async function claimModel(){return identityWrite(db,async tx=>{
  if(!permitted())return null;
  await recoverIn(tx);const p=await policy(tx),now=clock();
  if(await tx.imageJob.count({where:{holdsModelSlot:true}})>=p.globalLimit)return null;
  // Eligibility and fairness are evaluated by the shared database, not a bounded
  // process-local FIFO prefix. A busy provider/user cannot block another lane.
  for(let rejected=0;rejected<100;rejected++){
   const rows=await tx.$queryRaw<Array<{id:string}>>`
    SELECT j.id FROM ImageJob j LEFT JOIN ImageJobTurn t ON t.ownerId=j.ownerId
    WHERE j.status='queued' AND j.notBefore<=${now}
      AND (SELECT COUNT(*) FROM ImageJob a WHERE a.holdsModelSlot=1 AND a.provider=j.provider)
          < COALESCE((SELECT "limit" FROM ImageProviderCapacity c WHERE c.provider=j.provider),${p.providerLimit})
      AND (SELECT COUNT(*) FROM ImageJob a WHERE a.holdsModelSlot=1 AND a.ownerId=j.ownerId)<${p.userLimit}
    ORDER BY COALESCE(t.sequence,0), j.createdAt, j.id LIMIT 1`;
   if(!rows.length)return null;
   const row=await tx.imageJob.findUniqueOrThrow({where:{id:rows[0].id},include:{batch:true}});
   try{await assertBatchExecutable(tx,row.batch);}catch(error){
    if(!(error instanceof HttpError))throw error;
    await tx.imageJob.update({where:{id:row.id},data:{status:'failed',errorCode:'SOURCE_OR_ACCOUNT_CHANGED',finishedAt:now}});continue;
   }
   const next=await tx.imageQueuePolicy.update({where:{id:'default'},data:{dispatchSequence:{increment:1}}});
   await tx.imageJobTurn.upsert({where:{ownerId:row.ownerId},create:{ownerId:row.ownerId,sequence:next.dispatchSequence},update:{sequence:next.dispatchSequence}});
   if(!permitted())throw claimPaused;
   return await tx.imageJob.update({where:{id:row.id},data:{status:'generating',holdsModelSlot:true,leaseToken:randomUUID(),leaseExpiresAt:new Date(now.getTime()+p.leaseMs)},include:{batch:true}}) as ImageLease;
  }
  return null; // Bounded invalid-input cleanup; the next worker tick continues.
 }).catch(pausedResult);}
 async function beginModel(claim:ImageLease){return identityWrite(db,async tx=>{
  const row=await lease(tx,claim,'generating');if(row.modelStartedAt||row.modelAttempts!==0)throw conflict();
  await assertBatchExecutable(tx,row.batch);
  await reserveGenerationSlot(tx,row.ownerId,clock());
  await tx.imageJob.update({where:{id:row.id},data:{modelStartedAt:clock(),modelAttempts:{increment:1}}});
 });}
 async function renew(claim:ImageLease){return identityWrite(db,async tx=>{
  const row=await lease(tx,claim),p=await policy(tx);
  await tx.imageJob.update({where:{id:row.id},data:{leaseExpiresAt:new Date(clock().getTime()+p.leaseMs)}});
 });}
 async function acceptOutput(claim:ImageLease,value:unknown){const receipt=stagingReceipt(value);return identityWrite(db,async tx=>{
  const row=await lease(tx,claim,'generating');if(!row.modelStartedAt)throw conflict();
  await tx.imageJob.update({where:{id:row.id},data:{...unleased,status:'saving',holdsModelSlot:false,stagingReceipt:JSON.stringify(receipt),notBefore:clock(),errorCode:null}});
 });}
 async function rejectBeforeStart(claim:ImageLease){return identityWrite(db,async tx=>{
  const row=await lease(tx,claim,'generating');if(row.modelStartedAt)throw conflict();
  await tx.imageJob.update({where:{id:row.id},data:{...unleased,status:'failed',holdsModelSlot:false,errorCode:'SOURCE_OR_PROVIDER_REJECTED',finishedAt:clock()}});
 });}
 async function interrupt(claim:ImageLease){return identityWrite(db,async tx=>{
  const row=await lease(tx,claim,'generating');if(!row.modelStartedAt)throw conflict();
  // Unknown external work retains its slot. Releasing it on a lease timeout could
  // start more paid requests while the first request is still running upstream.
  await tx.imageJob.update({where:{id:row.id},data:{...unleased,status:'interrupted',holdsModelSlot:true,errorCode:'OUTCOME_UNKNOWN',finishedAt:clock()}});
 });}
 async function failModel(claim:ImageLease,code:string,requestSent=true){return identityWrite(db,async tx=>{
  const row=await lease(tx,claim,'generating');if(!row.modelStartedAt)throw conflict();
  if(!requestSent)await releaseGenerationSlot(tx,row.ownerId,row.modelStartedAt);
  await tx.imageJob.update({where:{id:row.id},data:{...unleased,status:'failed',holdsModelSlot:false,errorCode:code,finishedAt:clock()}});
 });}
 async function restoreStagedOutput(id:string,value:unknown){assetId(id);const receipt=stagingReceipt(value);if(receipt.key!==id)throw new HttpError(409,'Recovered output is not bound to this task');return identityWrite(db,async tx=>{
  const row=await tx.imageJob.findUnique({where:{id}});if(!row||row.status!=='interrupted'||!row.holdsModelSlot||row.modelAttempts!==1||!row.modelStartedAt||row.stagingReceipt)throw conflict();
  await tx.imageJob.update({where:{id},data:{status:'saving',holdsModelSlot:false,stagingReceipt:JSON.stringify(receipt),notBefore:clock(),finishedAt:null,errorCode:null}});
 });}
 async function resolveUnknown(actor:IdentityActor,id:string,note:string){
  assetId(id);if(typeof note!=='string'||note.trim().length<12||note.length>1000)throw new HttpError(400,'Record the provider reconciliation before releasing unknown work');
  return identityWrite(db,async tx=>{await requireCurrentAccount(tx,actor,true);const row=await tx.imageJob.findUnique({where:{id}});
   if(!row||row.status!=='interrupted'||!row.holdsModelSlot)throw new HttpError(409,'No unresolved model reservation');
   await tx.identityEvent.create({data:{type:'image-job-unknown-resolved',actorId:actor.userId,subjectId:row.ownerId,detail:JSON.stringify({jobId:id,note:note.trim()})}});
   await tx.imageJob.update({where:{id},data:{status:'failed',holdsModelSlot:false,errorCode:'OUTCOME_MANUALLY_RESOLVED',finishedAt:clock()}});
  });
 }
 async function claimStorage(){return identityWrite(db,async tx=>{
  if(!permitted())return null;
  await recoverIn(tx);const p=await policy(tx),now=clock();
  const committed=await tx.imageJob.findMany({where:{status:'saving',leaseToken:null,storedResult:{isNot:null}},select:{id:true},take:32});
  for(const item of committed)await finishCommitted(tx,item.id);
  if(await tx.imageJob.count({where:{status:'saving',leaseToken:{not:null}}})>=p.storageLimit)return null;
  const exhausted=await tx.imageJob.findMany({where:{status:'saving',leaseToken:null,storageAttempts:{gte:p.maxStorageAttempts}},select:{id:true}});
  for(const item of exhausted)if(!await finishCommitted(tx,item.id))await tx.imageJob.update({where:{id:item.id},data:{status:'failed',errorCode:'STORAGE_RETRIES_EXHAUSTED',finishedAt:now}});
  const row=await tx.imageJob.findFirst({where:{status:'saving',leaseToken:null,notBefore:{lte:now},storageAttempts:{lt:p.maxStorageAttempts}},orderBy:[{notBefore:'asc'},{createdAt:'asc'},{id:'asc'}]});
  if(!row)return null;
  if(!permitted())throw claimPaused;
  return await tx.imageJob.update({where:{id:row.id},data:{leaseToken:randomUUID(),leaseExpiresAt:new Date(now.getTime()+p.leaseMs),storageAttempts:{increment:1}},include:{batch:true}}) as ImageLease;
 }).catch(pausedResult);}
 async function failStorage(claim:ImageLease){return identityWrite(db,async tx=>{
  const row=await lease(tx,claim,'saving');if(await finishCommitted(tx,row.id))return;const p=await policy(tx),exhausted=row.storageAttempts>=p.maxStorageAttempts;
  await tx.imageJob.update({where:{id:row.id},data:{...unleased,status:exhausted?'failed':'saving',errorCode:exhausted?'STORAGE_RETRIES_EXHAUSTED':'STORAGE_RETRY_PENDING',notBefore:new Date(clock().getTime()+Math.min(30000,1000*2**row.storageAttempts)),finishedAt:exhausted?clock():null}});
 });}
 async function finishVersion(tx:Prisma.TransactionClient,row:Prisma.ImageJobGetPayload<{include:{batch:true}}>,versionId:string){
  const receipt=stagingReceipt(JSON.parse(row.stagingReceipt!));
  const version=await tx.assetVersion.findUnique({where:{id:versionId},include:{asset:true}}),scheme=await tx.creationScheme.findUniqueOrThrow({where:{id:row.batch.schemeId}});
  if(!version||version.asset.deletedAt||version.asset.projectId!==scheme.projectId||version.asset.schemeId!==scheme.id||version.asset.ownerId!==row.ownerId||version.asset.createdById!==row.ownerId||version.asset.visibility!=='private'||version.checksum!==receipt.checksum||version.mime!==receipt.mime||version.bytes!==receipt.bytes)throw new HttpError(409,'Stored result does not match the private task output');
  const asset=version.asset;
  const existingReference=await tx.assetReference.findFirst({where:{assetVersionId:version.id,schemeId:scheme.id,description:'Image task result '+row.id,role:'edit-source',createdById:row.ownerId}});
  if(!existingReference)await tx.assetReference.create({data:{assetVersionId:version.id,role:'edit-source',description:'Image task result '+row.id,schemeId:scheme.id,createdById:row.ownerId,assetName:asset.name,assetDescription:asset.description,assetOwnerId:asset.ownerId,assetProjectId:asset.projectId,assetSchemeId:asset.schemeId}});
  await tx.imageJob.update({where:{id:row.id},data:{...unleased,status:'succeeded',resultAssetVersionId:versionId,errorCode:null,finishedAt:clock()}});
 }
 /** Database-only acknowledgement recovery is not another storage attempt. */
 async function finishCommitted(tx:Prisma.TransactionClient,id:string){
  const row=await tx.imageJob.findUnique({where:{id},include:{batch:true,storedResult:true}});
  if(!row||row.status!=='saving'||!row.stagingReceipt||!row.storedResult)return false;
  const receipt=stagingReceipt(JSON.parse(row.stagingReceipt));
  if(row.storedResult.receiptKey!==receipt.key||row.storedResult.checksum!==receipt.checksum)return false;
  try{await finishVersion(tx,row,row.storedResult.assetVersionId);return true;}catch(error){if(error instanceof HttpError&&[400,409].includes(error.statusCode))return false;throw error;}
 }
 async function complete(claim:ImageLease,versionId:string){assetId(versionId);return identityWrite(db,async tx=>{const row=await lease(tx,claim,'saving');await finishVersion(tx,row,versionId);});}
 async function heartbeatMs(){return Math.max(100,Math.floor((await db.imageQueuePolicy.findUniqueOrThrow({where:{id:'default'}})).leaseMs/3));}
 return {failModel,restoreStagedOutput,configure,claimModel,beginModel,renew,acceptOutput,rejectBeforeStart,interrupt,resolveUnknown,claimStorage,failStorage,complete,recover,heartbeatMs};
}
export type ImageScheduler=ReturnType<typeof createImageScheduler>;
