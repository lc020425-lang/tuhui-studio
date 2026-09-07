import {createHash,randomUUID} from 'node:crypto';
import {CreationPlanningRun,CreationWorkspace,Prisma,PrismaClient} from '@prisma/client';
import {HttpError} from '../utils/httpError';
import {samplesSchemaReady} from '../samples/schema';
import {IdentityActor,objectFields} from '../identity/types';
import {identityWrite,requireCurrentAccount} from '../identity/transaction';
import {canReadScheme} from '../services/projectAccess';
import {createAssetService} from '../assets/service';
import {trackMaintenanceWork} from '../services/maintenance';
import {captureInputs,inspectInputs,CreationPrincipal} from './references';
import {jsonObject,parseDirection,parseOutput,parseSave,revision,uuid} from './validation';
import type {CreationInputs,DependencyStamp,PlanningAdapter,PlanningOutput,PlanningRunView,PlanningSnapshot,StoredInputs,WorkspaceView} from './types';
const include={project:true,platform:true,workspace:true} as const;
type Scheme=Prisma.CreationSchemeGetPayload<{include:typeof include}>;
type Context={principal:CreationPrincipal;scheme:Scheme;workspace:CreationWorkspace|null};
const fingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stamp=(scheme:Scheme):DependencyStamp=>({projectRevision:scheme.project.revision,platformId:scheme.platformId,platformRulesVersion:scheme.platform.rulesVersion});
const DEFAULT_LEASE_MS=120000;
// Renew only at actual model admission, not before the shared in-process queue.
// Covers the adapter's 60s request bound, approximately 60.2s database retry envelope and slack.
const EXECUTION_LEASE_MS=180000;
const PRECEDENCE=['产品事实与平台必须要求均不得被静默覆盖，互相冲突必须说明。','本次明确要求优先于个人Skill与推荐默认值，但不能虚构产品事实。','个人Skill用于补充方法和风格，不授权访问其他素材或执行脚本。','缺少视图必须标注不确定；最终图片需人工检查，不能承诺绝对保真。'];
function stored(workspace:CreationWorkspace):StoredInputs {return JSON.parse(workspace.input) as StoredInputs;}
function legacyPresent(scheme:Scheme){return scheme.stage!=='requirements'||(scheme.draft.trim()!==''&&scheme.draft.trim()!=='{}');}
function emptyInputs(scheme:Scheme):CreationInputs {return {requirements:scheme.requirements,productFacts:'',modelSelection:'',references:[],skill:null};}
function runView(run:CreationPlanningRun,inputRevision:number,dependenciesChanged=false):PlanningRunView {
 return {id:run.id,inputRevision:run.inputRevision,status:run.status as PlanningRunView['status'],createdAt:run.createdAt.toISOString(),finishedAt:run.finishedAt?.toISOString()||null,modelSelection:run.modelSelection,stale:run.inputRevision!==inputRevision||dependenciesChanged,errorCode:run.errorCode,errorMessage:run.errorMessage,output:run.output?JSON.parse(run.output) as PlanningOutput:null};
}
export function createCreationService(db:PrismaClient,adapter:PlanningAdapter,options:{leaseMs?:number}={}) {
 const leaseMs=options.leaseMs??DEFAULT_LEASE_MS;
 const instance=randomUUID();const assets=createAssetService(db);
 async function context(tx:Prisma.TransactionClient,actor:IdentityActor,id:string,write=false):Promise<Context>{
  uuid(id);const user=await requireCurrentAccount(tx,actor);const isAdmin=user.roles.some(role=>role.role==='admin');
  if(!isAdmin&&!user.canUseWorkspace)throw new HttpError(403,'Creation permission required');
  const scheme=await tx.creationScheme.findUnique({where:{id},include});
  if(!scheme||!canReadScheme({userId:user.id,...(isAdmin?{adminId:user.id}:{})},scheme))throw new HttpError(404,'Scheme not found');
  if(!isAdmin&&scheme.ownerId!==user.id)throw new HttpError(403,'Only the scheme owner or an administrator may access the full creation workspace');
  if(write&&(scheme.archivedAt||scheme.project.archivedAt))throw new HttpError(409,'Restore the project and scheme before editing');
  return {principal:{id:user.id,isAdmin},scheme,workspace:scheme.workspace};
 }
 async function inspect(tx:Prisma.TransactionClient,ctx:Context){
  const values=ctx.workspace?stored(ctx.workspace):null;
  const checked=values?await inspectInputs(tx,ctx.principal,values):{warnings:[],materials:[],skill:null};
  const warnings=[...checked.warnings];
  if(ctx.scheme.archivedAt||ctx.scheme.project.archivedAt)warnings.push('The project or scheme is archived');
  if(!ctx.scheme.platform.isActive)warnings.push('The platform is disabled');
  if(ctx.workspace&&fingerprint(JSON.parse(ctx.workspace.dependencyStamp))!==fingerprint(stamp(ctx.scheme)))warnings.push('Project facts or platform rules changed; review and save the requirements again');
  return {...checked,warnings,values};
 }
 async function view(tx:Prisma.TransactionClient,ctx:Context):Promise<WorkspaceView>{
  const checked=await inspect(tx,ctx);const {scheme,workspace}=ctx;
  const rows=workspace?await tx.creationPlanningRun.findMany({where:{schemeId:scheme.id},orderBy:[{createdAt:'desc'},{id:'desc'}],take:6}):[];
  const choice=workspace?.selectedDirectionId?await tx.creationDirectionChoice.findFirst({where:{id:workspace.selectedDirectionId,schemeId:scheme.id,inputRevision:workspace.inputRevision}}):null;
  return {scheme:{id:scheme.id,name:scheme.name,projectId:scheme.projectId,platformId:scheme.platformId,visibility:scheme.visibility as WorkspaceView['scheme']['visibility'],ownerId:scheme.ownerId,createdById:scheme.createdById},managed:Boolean(workspace),legacyDraftPresent:legacyPresent(scheme),revision:workspace?.revision||0,inputRevision:workspace?.inputRevision||0,stage:checked.warnings.length?'requirements':workspace?.stage as WorkspaceView['stage']||'requirements',inputs:checked.values?.values||emptyInputs(scheme),references:checked.materials,skill:checked.skill,dependencyWarnings:checked.warnings,selectedDirection:choice&&!checked.warnings.length?{id:choice.id,runId:choice.runId,directionId:choice.directionId,inputRevision:choice.inputRevision,content:JSON.parse(choice.content)}:null,runs:rows.slice(0,5).map(run=>runView(run,workspace?.inputRevision||0,checked.warnings.length>0)),runsHasMore:rows.length>5,nextPhaseAvailable:await samplesSchemaReady(tx)};
 }
 async function recoverExpired(){
  const now=new Date();if(!await db.creationPlanningRun.findFirst({where:{status:'running',leaseExpiresAt:{lte:now}},select:{id:true}}))return 0;
  return identityWrite(db,async tx=>(await tx.creationPlanningRun.updateMany({where:{status:'running',leaseExpiresAt:{lte:now}},data:{status:'interrupted',errorCode:'OUTCOME_UNKNOWN',errorMessage:'规划运行已过期或服务中断；可能已请求上游，请先检查历史，不会自动重复调用。',finishedAt:now}})).count);
 }
 async function get(actor:IdentityActor,id:string){await recoverExpired();return db.$transaction(async tx=>view(tx,await context(tx,actor,id)));}
 async function save(actor:IdentityActor,id:string,value:unknown){
  const input=parseSave(value);
  return identityWrite(db,async tx=>{
   const ctx=await context(tx,actor,id,true);const current=ctx.workspace;
   if(input.revision!==(current?.revision||0))throw new HttpError(409,'Workspace changed; reload before saving');
   if(!current&&legacyPresent(ctx.scheme)&&!input.adoptLegacy)throw new HttpError(409,'Explicitly adopt the legacy requirements; the original draft will be preserved');
   const platform=await tx.commercePlatform.findUnique({where:{id:input.platformId}});if(!platform?.isActive)throw new HttpError(400,'Select an active platform');
   const nextStamp:DependencyStamp={projectRevision:ctx.scheme.project.revision,platformId:platform.id,platformRulesVersion:platform.rulesVersion};
   const changed=!current||fingerprint(stored(current).values)!==fingerprint(input.inputs)||fingerprint(JSON.parse(current.dependencyStamp))!==fingerprint(nextStamp);
   const nextInput=changed?await captureInputs(tx,ctx.principal,id,input.inputs):stored(current!);
   const inspection=await inspectInputs(tx,ctx.principal,nextInput);if(inspection.warnings.length)throw new HttpError(409,'Selected materials or personal Skill are no longer available');
   await tx.creationScheme.update({where:{id},data:{name:input.name,visibility:input.visibility,platformId:platform.id,requirements:input.inputs.requirements,revision:{increment:1}}});
   if(current)await tx.creationWorkspace.update({where:{schemeId:id},data:{revision:{increment:1},inputRevision:changed?{increment:1}:undefined,input:JSON.stringify(nextInput),dependencyStamp:JSON.stringify(nextStamp),...(changed?{selectedDirectionId:null,stage:'requirements'}:{})}});
   else await tx.creationWorkspace.create({data:{schemeId:id,input:JSON.stringify(nextInput),dependencyStamp:JSON.stringify(nextStamp)}});
   return view(tx,await context(tx,actor,id));
  });
 }
 async function assertPlanInputs(tx:Prisma.TransactionClient,ctx:Context){
  if(!ctx.workspace)throw new HttpError(400,'Save the requirements before planning');
  const check=await inspect(tx,ctx);if(check.warnings.length)throw new HttpError(409,'Inputs are outdated or inaccessible; review and save again before planning');
  const input=check.values!;
  if(!input.values.requirements.trim()||!input.values.modelSelection||!input.materials.some(material=>material.role==='product-subject'))throw new HttpError(400,'Saved requirements, a planning model and a product-subject image are required');
  if(input.materials.reduce((sum,m)=>sum+m.bytes,0)>20*1024*1024)throw new HttpError(400,'Planning originals exceed 20 MiB; choose fewer references. Files will not be silently reduced');
  return input;
 }
 async function plan(actor:IdentityActor,id:string,value:unknown):Promise<PlanningRunView>{
  uuid(id);const body=objectFields(value,['revision','requestKey']);const expected=revision(body.revision),requestKey=uuid(body.requestKey);const requestFingerprint=fingerprint({schemeId:id,revision:expected});
  await recoverExpired();
  const initial=await db.$transaction(async tx=>{
   const ctx=await context(tx,actor,id,true);const previous=await tx.creationPlanningRun.findUnique({where:{schemeId_createdById_requestKey:{schemeId:id,createdById:actor.userId,requestKey}}});
   if(previous){if(previous.requestFingerprint!==requestFingerprint)throw new HttpError(409,'This request key belongs to a different submission');const check=await inspect(tx,ctx);return {existing:runView(previous,ctx.workspace?.inputRevision||0,check.warnings.length>0),selection:''};}
   if(ctx.workspace?.revision!==expected)throw new HttpError(409,'Workspace changed; reload before planning');
   const input=await assertPlanInputs(tx,ctx);return {existing:null,selection:input.values.modelSelection};
  });
  if(initial.existing)return initial.existing;
  const prepared=await adapter.prepare(initial.selection);
  if(prepared.selection!==initial.selection)throw new HttpError(400,'The planning adapter may not silently switch the selected model');
  const reserved=await identityWrite(db,async tx=>{
   const ctx=await context(tx,actor,id,true);const previous=await tx.creationPlanningRun.findUnique({where:{schemeId_createdById_requestKey:{schemeId:id,createdById:actor.userId,requestKey}}});
   if(previous){if(previous.requestFingerprint!==requestFingerprint)throw new HttpError(409,'This request key belongs to a different submission');return {run:previous,execute:false};}
   if(ctx.workspace?.revision!==expected)throw new HttpError(409,'Workspace changed; reload before planning');
   const input=await assertPlanInputs(tx,ctx);const now=new Date();
   const active={status:'running',leaseExpiresAt:{gt:now}};
   if(await tx.creationPlanningRun.count({where:active})>=2||await tx.creationPlanningRun.count({where:{...active,createdById:actor.userId}})>=1||await tx.creationPlanningRun.count({where:{...active,schemeId:id}})>=1)throw new HttpError(429,'规划容量已满，请稍后再试；当前请求没有发送给模型。');
   const snapshot:PlanningSnapshot={schemaVersion:1,schemeId:id,inputRevision:ctx.workspace!.inputRevision,project:{id:ctx.scheme.project.id,sku:ctx.scheme.project.sku,name:ctx.scheme.project.name,revision:ctx.scheme.project.revision,productRules:jsonObject(ctx.scheme.project.productRules)},platform:{id:ctx.scheme.platformId,name:ctx.scheme.platform.name,rulesVersion:ctx.scheme.platform.rulesVersion,rules:jsonObject(ctx.scheme.platform.rules)},inputs:input.values,materials:input.materials,skill:input.skill,precedence:PRECEDENCE,model:{selection:prepared.selection,provider:prepared.provider,model:prepared.model}};
   const run=await tx.creationPlanningRun.create({data:{schemeId:id,inputRevision:snapshot.inputRevision,requestKey,requestFingerprint,inputSnapshot:JSON.stringify(snapshot),modelSelection:prepared.selection,provider:prepared.provider,createdById:actor.userId,sessionVersion:actor.tokenVersion,leaseOwner:instance,leaseExpiresAt:new Date(now.getTime()+leaseMs)}});
   await tx.creationWorkspace.update({where:{schemeId:id},data:{revision:{increment:1},stage:'requirements',selectedDirectionId:null,lastRunId:run.id}});
   return {run,execute:true};
  });
  if(!reserved.execute){const current=await get(actor,id);return runView(reserved.run,current.inputRevision,current.dependencyWarnings.length>0);}
  const run=reserved.run;const snapshot=JSON.parse(run.inputSnapshot) as PlanningSnapshot;
  await trackMaintenanceWork(async()=>{
   let result:PlanningOutput|null=null,errorCode:string|null=null,errorMessage:string|null=null,called=false;
   try {
    const images=[];
    for(const reference of snapshot.materials){const original=await assets.content({userId:actor.userId,tokenVersion:actor.tokenVersion},reference.assetId,reference.assetVersionId);images.push({mime:original.mime,bytes:original.bytes});}
    // File reads and model configuration resolution are not held under SQLite's
    // writer. Recheck all authority and dependencies immediately before the fee.
    let admitted=false;
    const recheck=(admit=false)=>identityWrite(db,async tx=>{
     const ctx=await context(tx,actor,id,true);await assertPlanInputs(tx,ctx);
     const current=await tx.creationPlanningRun.findUniqueOrThrow({where:{id:run.id}});
     if(current.status!=='running'||current.leaseExpiresAt<=new Date()||ctx.workspace?.inputRevision!==run.inputRevision||ctx.workspace.lastRunId!==run.id)throw new HttpError(409,'Inputs or planning attempt changed before the model request');
     if(admit){
      if(admitted)throw new HttpError(409,'This planning attempt already admitted a model request');
      await tx.creationPlanningRun.update({where:{id:run.id},data:{leaseExpiresAt:new Date(Date.now()+EXECUTION_LEASE_MS)}});
     }
    });
    await recheck();
    called=true;const raw=await prepared.execute(snapshot,images,async()=>{await recheck(true);admitted=true;});result=parseOutput(raw);
   } catch {
    errorCode=called?'PLANNING_FAILED':'INPUTS_UNAVAILABLE';
    errorMessage=called?'规划未完成或返回内容不符合约定；不会自动重试，也没有请求生图。请检查模型配置并查看运行记录。':'素材、权限或输入已经变化，规划没有发送给上游；请重新检查并保存需求。';
   }
   try {
    await identityWrite(db,async tx=>{
     const updated=await tx.creationPlanningRun.updateMany({where:{id:run.id,status:'running',leaseOwner:instance},data:{status:result?'succeeded':'failed',output:result?JSON.stringify(result):null,errorCode,errorMessage,finishedAt:new Date()}});
     if(updated.count!==1)return; // An interrupted/terminal attempt is never revived.
     if(result){
      try {const ctx=await context(tx,actor,id,true);const check=await inspect(tx,ctx);if(!check.warnings.length)await tx.creationWorkspace.updateMany({where:{schemeId:id,inputRevision:run.inputRevision,lastRunId:run.id,selectedDirectionId:null},data:{stage:'directions',revision:{increment:1}}});}
      catch(error){if(!(error instanceof HttpError))throw error; /* Preserve paid output even if actor lost authority while awaiting it. */}
     }
    });
   } catch {throw new HttpError(503,'规划调用已结束但结果保存状态不确定；不要直接重复请求，请先查看运行记录。');}
  });
  return (await runDetail(actor,id,run.id)).run;
 }
 async function runDetail(actor:IdentityActor,id:string,runId:string){
  uuid(runId);await recoverExpired();return db.$transaction(async tx=>{
   const ctx=await context(tx,actor,id);const row=await tx.creationPlanningRun.findFirst({where:{id:runId,schemeId:id}});if(!row)throw new HttpError(404,'Planning run not found');
   const snapshot=JSON.parse(row.inputSnapshot) as PlanningSnapshot;
   const checked=await inspect(tx,ctx);const readable=await inspectInputs(tx,ctx.principal,{values:snapshot.inputs,materials:snapshot.materials,skill:snapshot.skill});
   return {run:runView(row,ctx.workspace?.inputRevision||0,checked.warnings.length>0),snapshot:{...snapshot,materials:readable.materials,skill:readable.skill}};
  });
 }
 async function runs(actor:IdentityActor,id:string,page=1,pageSize=10){
  if(!Number.isSafeInteger(page)||page<1||page>100000||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>25)throw new HttpError(400,'Invalid planning history pagination');
  await recoverExpired();return db.$transaction(async tx=>{const ctx=await context(tx,actor,id),checked=await inspect(tx,ctx);const rows=await tx.creationPlanningRun.findMany({where:{schemeId:id},orderBy:[{createdAt:'desc'},{id:'desc'}],skip:(page-1)*pageSize,take:pageSize+1});return {items:rows.slice(0,pageSize).map(row=>runView(row,ctx.workspace?.inputRevision||0,checked.warnings.length>0)),page,pageSize,hasMore:rows.length>pageSize};});
 }
 async function select(actor:IdentityActor,id:string,value:unknown){
  const body=objectFields(value,['revision','runId','directionId','edited']);const expected=revision(body.revision),runId=uuid(body.runId),directionId=uuid(body.directionId);const edited=body.edited===undefined?undefined:parseDirection(body.edited);
  return identityWrite(db,async tx=>{
   const ctx=await context(tx,actor,id,true);if(ctx.workspace?.revision!==expected)throw new HttpError(409,'Workspace changed; reload before selecting');await assertPlanInputs(tx,ctx);
   const run=await tx.creationPlanningRun.findFirst({where:{id:runId,schemeId:id,status:'succeeded',inputRevision:ctx.workspace.inputRevision}});if(!run?.output)throw new HttpError(409,'Select a successful proposal for the current inputs');
   const output=JSON.parse(run.output) as PlanningOutput;if(output.conflicts.length)throw new HttpError(409,'Resolve the rule conflicts in the requirements and plan again before selecting');
   const direction=output.directions.find(d=>d.id===directionId);if(!direction)throw new HttpError(400,'Direction does not belong to the submitted proposal');const {id:_id,...content}=direction;
   const choice=await tx.creationDirectionChoice.create({data:{schemeId:id,runId,directionId,inputRevision:ctx.workspace.inputRevision,content:JSON.stringify(edited||content),createdById:actor.userId}});
   await tx.creationWorkspace.update({where:{schemeId:id},data:{selectedDirectionId:choice.id,stage:'samples',revision:{increment:1}}});return view(tx,await context(tx,actor,id));
  });
 }
 async function catalog(actor:IdentityActor){await db.$transaction(async tx=>{const user=await requireCurrentAccount(tx,actor);if(!user.canUseWorkspace&&!user.roles.some(role=>role.role==='admin'))throw new HttpError(403,'Creation permission required');});const models=await adapter.catalog();return {models,configured:models.length>0,message:models.length?'仅列出后台明确声明支持看图的规划模型；将发送已授权原始素材，未对真实上游发起能力探测。':'尚未配置支持看图的规划模型；可以先保存资料、上传素材和选择个人Skill。'};}
 return {get,save,plan,runs,runDetail,select,catalog,recoverExpired};
}
export type CreationService=ReturnType<typeof createCreationService>;
