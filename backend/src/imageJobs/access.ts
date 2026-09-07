import type {Prisma,ImageJobBatch} from '@prisma/client';
import type {IdentityActor} from '../identity/types';
import {requireCurrentAccount} from '../identity/transaction';
import {assertSchemeAccess} from '../services/projectAccess';
import {inspectInputs} from '../creation/references';
import type {StoredInputs} from '../creation/types';
import {HttpError} from '../utils/httpError';
export async function imageContext(tx:Prisma.TransactionClient,actor:IdentityActor,schemeId:string,write=false){
 const user=await requireCurrentAccount(tx,actor);const isAdmin=user.roles.some(row=>row.role==='admin');
 if(!isAdmin&&!user.canUseWorkspace)throw new HttpError(403,'Workspace access is disabled');
 const scheme=await tx.creationScheme.findUnique({where:{id:schemeId},include:{project:true,platform:true,workspace:true}});
 assertSchemeAccess({userId:user.id,...(isAdmin?{adminId:user.id}:{})},scheme,write);
 return {user,isAdmin,scheme:scheme!};
}
export async function assertCurrentInputs(tx:Prisma.TransactionClient,context:Awaited<ReturnType<typeof imageContext>>,inputRevision:number,choiceId?:string){
 const {scheme,user,isAdmin}=context,workspace=scheme.workspace;
 if(!workspace||workspace.inputRevision!==inputRevision||!workspace.selectedDirectionId||(choiceId&&workspace.selectedDirectionId!==choiceId))throw new HttpError(409,'Image task inputs or selected direction changed');
 if(!scheme.platform.isActive)throw new HttpError(409,'Platform is disabled');
 const stamp=JSON.parse(workspace.dependencyStamp);
 if(stamp.projectRevision!==scheme.project.revision||stamp.platformId!==scheme.platformId||stamp.platformRulesVersion!==scheme.platform.rulesVersion)throw new HttpError(409,'Platform or product rules changed');
 const choice=await tx.creationDirectionChoice.findFirst({where:{id:workspace.selectedDirectionId,schemeId:scheme.id,inputRevision}});
 if(!choice)throw new HttpError(409,'A current verified direction is required');
 const input=JSON.parse(workspace.input) as StoredInputs;
 if((await inspectInputs(tx,{id:user.id,isAdmin},input)).warnings.length)throw new HttpError(409,'Image task source permissions changed');
 return {workspace,choice,input};
}
export async function assertBatchExecutable(tx:Prisma.TransactionClient,batch:ImageJobBatch){
 const ctx=await imageContext(tx,{userId:batch.createdById,tokenVersion:batch.sessionVersion},batch.schemeId,true);
 await assertCurrentInputs(tx,ctx,batch.inputRevision,batch.directionChoiceId);
}
