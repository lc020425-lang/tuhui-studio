import type {Prisma,PrismaClient} from '@prisma/client';
import type {IdentityActor} from '../identity/types';
import {identityWrite,requireCurrentAccount} from '../identity/transaction';
import {assetId} from '../assets/validation';
import {HttpError} from '../utils/httpError';
import {imageContext,assertCurrentInputs} from './access';
import {submission,fingerprint} from './validation';
import type {ImageBatchView,ImageJobStatus} from './types';
async function view(tx:Prisma.TransactionClient,actor:IdentityActor,id:string):Promise<ImageBatchView>{
 const batch=await tx.imageJobBatch.findUnique({where:{id},include:{jobs:{orderBy:{ordinal:'asc'}}}});
 if(!batch)throw new HttpError(404,'Image task batch not found');
 const ctx=await imageContext(tx,actor,batch.schemeId);
 const stamp=JSON.parse(batch.inputSnapshot).dependencyStamp;
 const dependenciesChanged=stamp.projectRevision!==ctx.scheme.project.revision||stamp.platformId!==ctx.scheme.platformId||stamp.platformRulesVersion!==ctx.scheme.platform.rulesVersion||!ctx.scheme.platform.isActive||Boolean(ctx.scheme.archivedAt||ctx.scheme.project.archivedAt);
 return {id:batch.id,schemeId:batch.schemeId,inputRevision:batch.inputRevision,stale:dependenciesChanged||ctx.scheme.workspace?.inputRevision!==batch.inputRevision||ctx.scheme.workspace?.selectedDirectionId!==batch.directionChoiceId,createdAt:batch.createdAt.toISOString(),jobs:batch.jobs.map(job=>({id:job.id,ordinal:job.ordinal,status:job.status as ImageJobStatus,modelAttempts:job.modelAttempts,storageAttempts:job.storageAttempts,errorCode:job.errorCode,resultAssetVersionId:job.resultAssetVersionId,createdAt:job.createdAt.toISOString(),finishedAt:job.finishedAt?.toISOString()||null}))};
}
/** Internal submission boundary. Not mounted on HTTP until provider preparation,
 * verified staging/asset adapters and complete sample UI are wired and tested. */
export function createImageJobService(db:PrismaClient){
 async function submit(actor:IdentityActor,value:unknown,metadata?:{publicRequestFingerprint:string;workspaceRevision?:number;directionChoiceId?:string}){
  const input=submission(value),digest=fingerprint({input,metadata:metadata||null});
  return identityWrite(db,async tx=>{
   const ctx=await imageContext(tx,actor,input.schemeId,true);
   const existing=await tx.imageJobBatch.findUnique({where:{schemeId_createdById_requestKey:{schemeId:input.schemeId,createdById:ctx.user.id,requestKey:input.requestKey}}});
   if(existing){if(existing.requestFingerprint!==digest)throw new HttpError(409,'Request key already belongs to different image inputs');return view(tx,actor,existing.id);}
   if(metadata?.workspaceRevision!==undefined&&ctx.scheme.workspace?.revision!==metadata.workspaceRevision)throw new HttpError(409,'Workspace changed before image enqueue');
   if(metadata?.directionChoiceId!==undefined&&ctx.scheme.workspace?.selectedDirectionId!==metadata.directionChoiceId)throw new HttpError(409,'Selected direction changed before image enqueue');
   const {workspace,choice,input:stored}=await assertCurrentInputs(tx,ctx,input.inputRevision);
   const batch=await tx.imageJobBatch.create({data:{schemeId:input.schemeId,inputRevision:input.inputRevision,directionChoiceId:choice.id,createdById:ctx.user.id,sessionVersion:ctx.user.tokenVersion,requestKey:input.requestKey,requestFingerprint:digest,inputSnapshot:JSON.stringify({schemaVersion:1,input:stored,direction:JSON.parse(choice.content),dependencyStamp:JSON.parse(workspace.dependencyStamp),project:{id:ctx.scheme.project.id,sku:ctx.scheme.project.sku,name:ctx.scheme.project.name,productRules:JSON.parse(ctx.scheme.project.productRules)},platform:{id:ctx.scheme.platform.id,name:ctx.scheme.platform.name,rules:JSON.parse(ctx.scheme.platform.rules)},...(metadata||{})}),jobs:{create:input.jobs.map((job,ordinal)=>({ownerId:ctx.user.id,ordinal,provider:job.provider,descriptor:JSON.stringify(job),notBefore:new Date(0)}))}}});
   return view(tx,actor,batch.id);
  });
 }
 async function get(actor:IdentityActor,id:string){return db.$transaction(tx=>view(tx,actor,assetId(id)));}
 async function summary(actor:IdentityActor){return db.$transaction(async tx=>{
  const user=await requireCurrentAccount(tx,actor);
  const rows=await tx.imageJob.groupBy({by:['status'],_count:{_all:true}}),count=(status:string)=>rows.find(row=>row.status===status)?._count._all||0;
  return {queued:count('queued'),generating:count('generating'),saving:count('saving'),unknown:count('interrupted'),mine:await tx.imageJob.count({where:{ownerId:user.id,status:{in:['queued','generating','saving','interrupted']}}}),updatedAt:new Date().toISOString()};
 });}
 return {submit,get,summary};
}
