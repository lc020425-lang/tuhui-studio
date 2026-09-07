import type {ImageJob,ImageJobBatch,Prisma,PrismaClient} from '@prisma/client';
import {HttpError} from '../utils/httpError';
import {IdentityActor,objectFields} from '../identity/types';
import {identityWrite} from '../identity/transaction';
import {assetId} from '../assets/validation';
import {executableAssetFilter,assetReadFilter} from '../assets/access';
import {imageContext,assertCurrentInputs} from '../imageJobs/access';
import {createImageJobService} from '../imageJobs/service';
import {createImageScheduler} from '../imageJobs/scheduler';
import {fingerprint,integer} from '../imageJobs/validation';
import {createImageTaskProfiles,SampleModel} from './profiles';
import {samplesSchemaReady} from './schema';
export {samplesSchemaReady} from './schema';
export interface SampleResult {assetId:string;assetVersionId:string;previewPath:string;contentPath:string}
export interface SampleJob {id:string;ordinal:number;status:string;modelAttempts:number;storageAttempts:number;errorCode:string|null;createdAt:string;finishedAt:string|null;result:SampleResult|null}
export interface SampleReference {assetId:string;assetVersionId:string;role:string;label:string;available:boolean;previewPath:string|null;contentPath:string|null}
export interface SampleBatch {id:string;inputRevision:number;stale:boolean;createdAt:string;modelSelection:string;size:string;quality:string;references:SampleReference[];jobs:SampleJob[]}
export interface SamplesView {revision:number;inputRevision:number;directionChoiceId:string|null;models:SampleModel[];blockers:string[];selectedSample:(SampleResult&{id:string;jobId:string;batchId:string})|null;batches:SampleBatch[];page:number;hasMore:boolean;canReconcile:boolean}
const SAMPLE_PAGE_SIZE = 10;
const notReady=()=>new HttpError(503,'图片任务尚未初始化，请在独立本地数据库完成已检查的迁移。');
function parseRequest(value:unknown){const v=objectFields(value,['revision','inputRevision','requestKey','modelSelection','size','quality','count']);if(typeof v.modelSelection!=='string'||v.modelSelection.length>300||typeof v.size!=='string'||typeof v.quality!=='string')throw new HttpError(400,'请选择已配置的试样模型与参数。');return {revision:integer(v.revision,1,Number.MAX_SAFE_INTEGER),inputRevision:integer(v.inputRevision,1,Number.MAX_SAFE_INTEGER),requestKey:assetId(v.requestKey),modelSelection:v.modelSelection,size:v.size,quality:v.quality,count:integer(v.count,1,4)};}
function currentStamp(ctx:Awaited<ReturnType<typeof imageContext>>){return {projectRevision:ctx.scheme.project.revision,platformId:ctx.scheme.platformId,platformRulesVersion:ctx.scheme.platform.rulesVersion};}
function stale(batch:ImageJobBatch,ctx:Awaited<ReturnType<typeof imageContext>>){const snap=JSON.parse(batch.inputSnapshot);return batch.inputRevision!==ctx.scheme.workspace?.inputRevision||batch.directionChoiceId!==ctx.scheme.workspace?.selectedDirectionId||fingerprint(snap.dependencyStamp)!==fingerprint(currentStamp(ctx))||!!ctx.scheme.archivedAt||!!ctx.scheme.project.archivedAt||!ctx.scheme.platform.isActive;}
async function result(tx:Prisma.TransactionClient,ctx:Awaited<ReturnType<typeof imageContext>>,versionId:string|null):Promise<SampleResult|null>{
 if(!versionId)return null;const v=await tx.assetVersion.findFirst({where:{id:versionId,asset:{is:assetReadFilter({userId:ctx.user.id,tokenVersion:ctx.user.tokenVersion,isAdmin:ctx.isAdmin})}},select:{id:true,assetId:true}});if(!v)return null;const prefix=`/api/assets/${v.assetId}/versions/${v.id}`;return {assetId:v.assetId,assetVersionId:v.id,previewPath:prefix+'/preview',contentPath:prefix+'/content'};
}
export function createSamplesService(db:PrismaClient,options:{profiles?:ReturnType<typeof createImageTaskProfiles>}={}){
 const profiles=options.profiles||createImageTaskProfiles(db),tasks=createImageJobService(db);
 async function requireSchema(){if(!await samplesSchemaReady(db))throw notReady();}
 async function read(tx:Prisma.TransactionClient,actor:IdentityActor,schemeId:string,models:SampleModel[],page=1):Promise<SamplesView>{
  const ctx=await imageContext(tx,actor,schemeId),w=ctx.scheme.workspace;const blockers:string[]=[];
  const storedMaterials=w?JSON.parse(w.input).materials:[];const referenceCount=Array.isArray(storedMaterials)?storedMaterials.length:0;const configuredModels=models.length;models=models.filter(model=>referenceCount<=model.maxReferences);
  if(!w||!w.selectedDirectionId)blockers.push('direction_required');
  if(w&&w.selectedDirectionId){try{const checked=await assertCurrentInputs(tx,ctx,w.inputRevision);if(!checked.input.materials.some(m=>m.role==='product-subject'))blockers.push('至少需要一份可访问的产品主体素材。');}catch(error){if(!(error instanceof HttpError))throw error;blockers.push('资料、规则或访问权限已变化，请先重新保存并确认方向。');}}
  if(ctx.scheme.archivedAt||ctx.scheme.project.archivedAt)blockers.push('项目或方案已归档，不能创建新试样。');
  if(!ctx.isAdmin&&ctx.scheme.ownerId!==ctx.user.id)blockers.push('只有方案所有者或管理员可以生成和采用试样。');
  if(!models.length)blockers.push(configuredModels?'当前保存的素材数量超过已配置模型的参考图上限，请调整素材或模型契约。':'image_task_model_unavailable');
  const rows=await tx.imageJobBatch.findMany({where:{schemeId},include:{jobs:{orderBy:{ordinal:'asc'}}},orderBy:[{createdAt:'desc'},{id:'desc'}],skip:(page-1)*SAMPLE_PAGE_SIZE,take:SAMPLE_PAGE_SIZE+1});
  const batches:SampleBatch[]=[];for(const b of rows.slice(0,SAMPLE_PAGE_SIZE)){const descriptor=b.jobs[0]?JSON.parse(b.jobs[0].descriptor):{};const jobs:SampleJob[]=[];for(const job of b.jobs)jobs.push({id:job.id,ordinal:job.ordinal+1,status:job.status,modelAttempts:job.modelAttempts,storageAttempts:job.storageAttempts,errorCode:job.errorCode,createdAt:job.createdAt.toISOString(),finishedAt:job.finishedAt?.toISOString()||null,result:job.status==='succeeded'?await result(tx,ctx,job.resultAssetVersionId):null});const references:SampleReference[]=[];for(const m of JSON.parse(b.inputSnapshot).input.materials){const asset=await result(tx,ctx,m.assetVersionId);references.push({assetId:m.assetId,assetVersionId:m.assetVersionId,role:m.role,label:asset?m.name:'不可用素材',available:Boolean(asset),previewPath:asset?.previewPath||null,contentPath:asset?.contentPath||null});}batches.push({id:b.id,inputRevision:b.inputRevision,stale:stale(b,ctx),createdAt:b.createdAt.toISOString(),modelSelection:descriptor.model||'',size:`${descriptor.width||0}x${descriptor.height||0}`,quality:descriptor.quality||'',references,jobs});}
  let selectedSample:SamplesView['selectedSample']=null;const cursor=await tx.creationSampleCursor.findUnique({where:{schemeId},include:{choice:{include:{job:{include:{batch:true}}}}}});
  if(cursor&&w&&cursor.choice.inputRevision===w.inputRevision&&cursor.choice.directionChoiceId===w.selectedDirectionId&&!stale(cursor.choice.job.batch,ctx)){const view=await result(tx,ctx,cursor.choice.assetVersionId);if(view)selectedSample={...view,id:cursor.choice.id,jobId:cursor.choice.jobId,batchId:cursor.choice.job.batchId};}
  return {revision:w?.revision||0,inputRevision:w?.inputRevision||0,directionChoiceId:w?.selectedDirectionId||null,models,blockers,selectedSample,batches,page,hasMore:rows.length>SAMPLE_PAGE_SIZE,canReconcile:ctx.isAdmin};
 }
 async function get(actor:IdentityActor,schemeId:string,page=1){assetId(schemeId);integer(page,1,100000);await requireSchema();const models=await profiles.catalog();return db.$transaction(tx=>read(tx,actor,schemeId,models,page));}
 async function existing(actor:IdentityActor,schemeId:string,key:string){return db.$transaction(async tx=>{await imageContext(tx,actor,schemeId);return tx.imageJobBatch.findUnique({where:{schemeId_createdById_requestKey:{schemeId,createdById:actor.userId,requestKey:key}}});});}
 async function batchResponse(actor:IdentityActor,schemeId:string,batchId:string){
  const models=await profiles.catalog();
  return db.$transaction(async tx=>{
   await imageContext(tx,actor,schemeId);
   const batch=await tx.imageJobBatch.findFirst({where:{id:batchId,schemeId}});
   if(!batch)throw new HttpError(404,'尚未找到该提交记录，请先核对历史，不会自动重发。');
   // Use the same snapshot and tie-break order as the page query. Looking up an
   // old request must return its actual batch, not an unrelated first page.
   const newer=await tx.imageJobBatch.count({where:{schemeId,OR:[
    {createdAt:{gt:batch.createdAt}},
    {createdAt:batch.createdAt,id:{gt:batch.id}},
   ]}});
   const page=Math.floor(newer/SAMPLE_PAGE_SIZE)+1;
   return {batchId:batch.id,view:await read(tx,actor,schemeId,models,page)};
  });
 }
 async function byRequest(actor:IdentityActor,schemeId:string,key:string){await requireSchema();const row=await existing(actor,assetId(schemeId),assetId(key));if(!row)throw new HttpError(404,'尚未找到该提交记录，请先核对历史，不会自动重发。');return batchResponse(actor,schemeId,row.id);}
 async function submit(actor:IdentityActor,schemeId:string,value:unknown){assetId(schemeId);const body=parseRequest(value),requestHash=fingerprint(body);await requireSchema();const previous=await existing(actor,schemeId,body.requestKey);
  if(previous){if(JSON.parse(previous.inputSnapshot).publicRequestFingerprint!==requestHash)throw new HttpError(409,'该提交标识已用于不同的参数。');return batchResponse(actor,schemeId,previous.id);}
  const checked=await db.$transaction(async tx=>{const ctx=await imageContext(tx,actor,schemeId,true);if(ctx.scheme.workspace?.revision!==body.revision)throw new HttpError(409,'工作区已改变，请刷新后提交。');const input=await assertCurrentInputs(tx,ctx,body.inputRevision);if(!input.input.materials.some(m=>m.role==='product-subject'))throw new HttpError(400,'必须提供产品主体图；场景参考不能代替产品事实。');return {input,prompt:JSON.parse(input.choice.content).prompt as string};});
  const model=await profiles.prepare(body.modelSelection,body.size,body.quality,checked.input.input.materials.length);
  const descriptor={provider:model.provider,model:model.selection,prompt:checked.prompt,width:model.width,height:model.height,quality:model.quality,contractFingerprint:model.fingerprint};
  const batch=await tasks.submit(actor,{schemeId,inputRevision:body.inputRevision,requestKey:body.requestKey,jobs:Array.from({length:body.count},()=>descriptor)},{publicRequestFingerprint:requestHash,workspaceRevision:body.revision,directionChoiceId:checked.input.choice.id});
  return batchResponse(actor,schemeId,batch.id);
 }
 async function select(actor:IdentityActor,schemeId:string,value:unknown){await requireSchema();const v=objectFields(value,['revision','jobId']),jobId=assetId(v.jobId);integer(v.revision,1,Number.MAX_SAFE_INTEGER);
  await identityWrite(db,async tx=>{const ctx=await imageContext(tx,actor,assetId(schemeId),true),w=ctx.scheme.workspace;if(!w)throw new HttpError(409,'请先保存工作区。');await assertCurrentInputs(tx,ctx,w.inputRevision);
   const job=await tx.imageJob.findFirst({where:{id:jobId,batch:{schemeId}},include:{batch:true}});if(!job||job.status!=='succeeded'||!job.resultAssetVersionId||stale(job.batch,ctx))throw new HttpError(409,'只能采用当前方向下已成功的试样。');
   const version=await tx.assetVersion.findFirst({where:{id:job.resultAssetVersionId,asset:{is:executableAssetFilter({userId:ctx.user.id,tokenVersion:ctx.user.tokenVersion,isAdmin:ctx.isAdmin})}}});if(!version)throw new HttpError(409,'试样文件已不可用或权限发生变化。');
   const cursor=await tx.creationSampleCursor.findUnique({where:{schemeId},include:{choice:true}});if(cursor?.choice.jobId===jobId&&cursor.choice.inputRevision===w.inputRevision&&cursor.choice.directionChoiceId===w.selectedDirectionId)return;
   if(w.revision!==v.revision)throw new HttpError(409,'工作区已改变，请刷新后采用试样。');const choice=await tx.creationSampleChoice.create({data:{schemeId,jobId,assetVersionId:version.id,inputRevision:w.inputRevision,directionChoiceId:w.selectedDirectionId!,createdById:actor.userId}});
   await tx.creationSampleCursor.upsert({where:{schemeId},create:{schemeId,choiceId:choice.id},update:{choiceId:choice.id}});await tx.creationWorkspace.update({where:{schemeId},data:{revision:{increment:1},stage:'configuration'}});
  });return get(actor,schemeId);
 }
 async function reconcile(actor:IdentityActor,jobId:string,value:unknown){const v=objectFields(value,['confirmed','note']);if(v.confirmed!==true||typeof v.note!=='string')throw new HttpError(400,'请先在提供商核对结果，再明确确认释放未知占位。');await createImageScheduler(db).resolveUnknown(actor,assetId(jobId),v.note);return {success:true};}
 return {get,submit,byRequest,select,reconcile};
}
