import { readFileSync } from 'node:fs';
import { prisma } from '../utils/prisma';
import { ChannelSnapshotVault, type ChannelSnapshot } from './channelSnapshot';
import { PostgresSnapshotStore } from './channelSnapshotStore';
import { PostgresDispatchStore } from './paidDispatchStore';
import { canAutomaticallyRefund } from './paidDispatch';

export function paidImageProtectionEnabled(): boolean { return process.env.PAID_IMAGE_PROTECTION === 'true'; }
export function imageDispatchStore() { return new PostgresDispatchStore(prisma); }
let vault: ChannelSnapshotVault | undefined;
export function imageChannelVault(): ChannelSnapshotVault {
  if (!vault) {
    const file=process.env.CHANNEL_SNAPSHOT_KEY_FILE;
    if(!file)throw new Error('Channel snapshot key file required');
    const text=readFileSync(file,'utf8').trim();
    if(!/^[a-f0-9]{64}$/i.test(text))throw new Error('Invalid channel snapshot key');
    vault=new ChannelSnapshotVault(new Map([['v1',Buffer.from(text,'hex')]]),'v1',new PostgresSnapshotStore(prisma));
  }
  return vault;
}
/** Fail closed at process startup: a half-configured deploy must not accept a
 * paid request and only then discover a missing key or journal table. */
export async function assertPaidProtectionReady(): Promise<void> {
  if (!paidImageProtectionEnabled()) return;
  imageChannelVault();
  await prisma.$queryRaw`SELECT d."taskId",d."requestHash",d."channelRevision",d."requestId",d.state,d.version,d."safeToRetry",
      r.decision,r.evidence,s."keyId",s.ciphertext,s."revokedAt"
    FROM "PaidImageDispatch" d
    JOIN "PaidImageReview" r ON false
    JOIN "GenerationChannelSnapshot" s ON false LIMIT 0`;
}
export async function captureImageChannel(channel: ChannelSnapshot): Promise<string | undefined> {
  return paidImageProtectionEnabled() ? imageChannelVault().capture(channel) : undefined;
}
/** No refund, no payload deletion, no automatic requeue. A human must reconcile
 * outcome using the stable upstream requestId before any further action. */
export async function holdImageForReview(id: string, attempts: number): Promise<void> {
  await prisma.generatedImage.updateMany({where:{id,attempts,status:{in:['pending','running']}},
    data:{status:'needs_review',error:'生成受理或结果待核对，已停止自动重发；额度暂不退还，请联系管理员'}});
}
export async function dispatchNeedsReview(id: string, attempts: number): Promise<boolean> {
  if(!paidImageProtectionEnabled())return false;
  const record=await imageDispatchStore().read(id);
  return !canAutomaticallyRefund(record,attempts);
}
