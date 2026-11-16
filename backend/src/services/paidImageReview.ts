import type { PrismaClient, Prisma } from '@prisma/client';
import { HttpError } from '../utils/httpError';
import { releaseGenerationSlot } from './generationQuota';

export type ReviewDecision = 'confirmed_no_charge' | 'confirmed_charged_unrecoverable';
/** Manual reconciliation never triggers another generation. User must create a
 * new deliberate request if desired. Evidence is retained separately from task
 * diagnostics; no automatically inferred refunds for transport/status errors. */
export async function resolvePaidImageReview(db: PrismaClient, input: {
  taskId:string;adminId:string;decision:ReviewDecision;evidence:string;
}):Promise<{resolved:boolean}> {
  if(!['confirmed_no_charge','confirmed_charged_unrecoverable'].includes(input.decision)
    ||input.evidence.trim().length<12||input.evidence.length>1000)throw new HttpError(400,'请提供上游账单或查单核对依据（12至1000字），不得填写密钥');
  return db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "GeneratedImage" WHERE id=${input.taskId} FOR UPDATE`;
    const row=await tx.generatedImage.findUnique({where:{id:input.taskId},select:{id:true,status:true,userId:true,createdAt:true}});
    if(!row)throw new HttpError(404,'任务不存在');
    if(row.status!=='needs_review')throw new HttpError(409,'任务已处理或不在待核对状态');
    await tx.$executeRaw`INSERT INTO "PaidImageReview" ("taskId","adminId",decision,evidence)
      VALUES (${input.taskId},${input.adminId},${input.decision},${input.evidence.trim()})`;
    await tx.generatedImage.update({where:{id:row.id},data:{status:'failed',completedAt:new Date(),
      error:input.decision==='confirmed_no_charge'?'管理员核对上游未收费，平台额度已释放；未重新生成':'管理员核对已收费但结果无法恢复，平台额度未退还；未重新生成'}});
    if(input.decision==='confirmed_no_charge')await releaseGenerationSlot(tx as Prisma.TransactionClient,row.userId,row.createdAt);
    return {resolved:true};
  },{timeout:10000});
}
