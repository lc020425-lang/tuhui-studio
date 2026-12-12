import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { HttpError } from '../utils/httpError';
const MAX_BYTES = 5 * 1024 * 1024;
const TTL = 24 * 3600_000;

async function persistReferenceBytes(userId: string, bytes: Buffer, mime: string) {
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
      data: { userId, digest, bytes, size: bytes.length, mime, expiresAt },
      select: { id: true },
    });
  });
}

export async function stageReferenceBuffer(userId: string, rawBytes: Buffer) {
  if (!Buffer.isBuffer(rawBytes) || !rawBytes.length) {
    throw new HttpError(400, '参考图内容为空');
  }
  const metadata = await sharp(rawBytes, { limitInputPixels: 25_000_000 })
    .metadata()
    .catch(() => null);
  if (!metadata?.width || !metadata.height) {
    throw new HttpError(400, '无法读取参考图');
  }
  let bytes = rawBytes;
  let format = metadata.format;
  const supported = format === 'png' || format === 'jpeg' || format === 'webp' || format === 'gif';
  if (!supported || bytes.length > MAX_BYTES) {
    bytes = await sharp(rawBytes, { limitInputPixels: 25_000_000, animated: false })
      .rotate()
      .resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer();
    format = 'jpeg';
  }
  if (bytes.length > MAX_BYTES) {
    bytes = await sharp(bytes, { limitInputPixels: 25_000_000 })
      .resize({ width: 1536, height: 1536, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    format = 'jpeg';
  }
  if (!bytes.length || bytes.length > MAX_BYTES) {
    throw new HttpError(400, '参考图压缩后仍超过 5 MiB');
  }
  return persistReferenceBytes(userId, bytes, 'image/' + format);
}

export async function stageReference(userId: string, data: unknown) {
  return stageReferenceWithLimit(userId, data, MAX_BYTES, '参考图不能超过 5 MiB');
}

const STUDIO_MAX_BYTES = 10 * 1024 * 1024;

export async function stageStudioReference(userId: string, data: unknown) {
  return stageReferenceWithLimit(userId, data, STUDIO_MAX_BYTES, '参考图不能超过 10 MiB');
}

async function stageReferenceWithLimit(userId: string, data: unknown, maxBytes: number, limitMessage: string) {
  if (typeof data !== 'string' || data.length > Math.ceil(maxBytes / 3) * 4 + 64)
    throw new HttpError(400, limitMessage);
  const comma = data.indexOf(',');
  const type = /^data:image\/(png|jpeg|jpg|webp|gif);base64$/i.exec(data.slice(0, comma));
  if (!type || comma < 0) throw new HttpError(400, '参考图格式不支持');
  const bytes = Buffer.from(data.slice(comma + 1), 'base64');
  if (!bytes.length || bytes.length > maxBytes) throw new HttpError(400, '参考图大小无效');
  const metadata = await sharp(bytes, { limitInputPixels: 40_000_000, animated: false })
    .metadata()
    .catch(() => null);
  const declared = type[1].toLowerCase() === 'jpg' ? 'jpeg' : type[1].toLowerCase();
  if (!metadata?.width || metadata.format !== declared)
    throw new HttpError(400, '无法读取参考图');
  return persistReferenceBytes(userId, bytes, 'image/' + metadata.format);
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
export async function loadStagedReferenceBuffers(userId: string, ids: string[]) {
  if (!ids.length) return [];
  const unique = [...new Set(ids)];
  const rows = await prisma.workspaceReference.findMany({
    where: { userId, id: { in: unique }, expiresAt: { gt: new Date() } },
    select: { id: true, mime: true, bytes: true },
  });
  const byId = new Map(rows.map(row => [row.id, row]));
  return ids.map(id => {
    const row = byId.get(id);
    if (!row) throw new HttpError(404, '参考图已过期或不可用，请重新上传');
    return { id: row.id, mime: row.mime, bytes: Buffer.from(row.bytes) };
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
