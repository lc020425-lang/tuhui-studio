import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { HttpError } from '../utils/httpError';
const MAX_BYTES = 5 * 1024 * 1024;
const TTL = 24 * 3600_000;

export async function stageReference(userId: string, data: unknown) {
  if (typeof data !== 'string' || data.length > Math.ceil(MAX_BYTES / 3) * 4 + 32)
    throw new HttpError(400, '参考图不能超过 5 MiB');
  const comma = data.indexOf(',');
  const type = /^data:image\/(png|jpeg|webp);base64$/i.exec(data.slice(0, comma));
  if (!type || comma < 0) throw new HttpError(400, '参考图格式不支持');
  const bytes = Buffer.from(data.slice(comma + 1), 'base64');
  if (!bytes.length || bytes.length > MAX_BYTES) throw new HttpError(400, '参考图大小无效');
  const metadata = await sharp(bytes, { limitInputPixels: 25_000_000 })
    .metadata()
    .catch(() => null);
  if (!metadata?.width || metadata.format !== type[1].toLowerCase())
    throw new HttpError(400, '无法读取参考图');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const expiresAt = new Date(Date.now() + TTL);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'workspace-ref:' + userId}, 0))::text`;
    const key = { userId_digest: { userId, digest } };
    const existing = await tx.workspaceReference.findUnique({ where: key, select: { id: true } });
    if (existing)
      return tx.workspaceReference.update({ where: key, data: { expiresAt }, select: { id: true } });
    const used = await tx.workspaceReference.aggregate({ where: { userId }, _sum: { size: true } });
    if ((used._sum.size || 0) + bytes.length > 250 * 1024 * 1024)
      throw new HttpError(429, '参考图暂存空间已满');
    return tx.workspaceReference.create({
      data: { userId, digest, bytes, size: bytes.length, mime: 'image/' + metadata.format, expiresAt },
      select: { id: true },
    });
  });
}
export async function attachReferences(
  tx: Prisma.TransactionClient,
  generationId: string,
  userId: string,
  ids: string[],
) {
  const unique = [...new Set(ids)];
  const touched = await tx.workspaceReference.updateMany({
    where: { id: { in: unique }, userId, expiresAt: { gt: new Date() } },
    data: { expiresAt: new Date(Date.now() + TTL) },
  });
  if (touched.count !== unique.length) throw new HttpError(404, '参考图已过期或不可用，请重新上传');
  await tx.generationInputReference.createMany({
    data: unique.map((referenceId) => ({ generationId, referenceId })),
  });
}
export async function loadTaskReferences(generationId: string, userId: string | null, ids: string[]) {
  if (!userId) throw new HttpError(404, '参考图已不可用');
  const rows = await prisma.workspaceReference.findMany({
    where: { userId, id: { in: ids }, tasks: { some: { generationId } } },
    select: { id: true, mime: true, bytes: true },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => {
    const row = byId.get(id);
    if (!row) throw new HttpError(404, '参考图已不可用');
    return 'data:' + row.mime + ';base64,' + row.bytes.toString('base64');
  });
}
export function pruneStagedReferences(now = new Date()) {
  return prisma.workspaceReference.deleteMany({
    where: {
      expiresAt: { lte: now },
      tasks: { none: { generation: { status: { in: ['pending', 'running'] } } } },
    },
  });
}
