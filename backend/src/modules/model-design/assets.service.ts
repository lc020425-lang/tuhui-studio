import { promises as fs } from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import sharp from 'sharp';
import type { ModelDesignAsset, Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { isPersonalEdition } from '../../config/applicationEdition';
import { getUploadDirectory, resolveImageStorageDirectory } from '../../services/imageStorage';
import { signModelAssetUrl, type ModelAssetVariant } from './mediaSign';

export const MODEL_ASSET_KINDS = ['portrait', 'costume', 'pose', 'product'] as const;
export type ModelAssetKind = (typeof MODEL_ASSET_KINDS)[number];
export const MODEL_ASSET_SCOPES = ['team', 'private'] as const;
export type ModelAssetScope = (typeof MODEL_ASSET_SCOPES)[number];

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const THUMB_MAX_EDGE = 480;

export function resolveModelAssetRoot(configuredDir?: string | null): string {
  if (configuredDir && configuredDir.trim()) {
    return path.resolve(configuredDir.trim());
  }
  const uploadDir = path.resolve(getUploadDirectory());
  return path.resolve(uploadDir, '..', 'model-assets');
}

function safeFilePath(root: string, filename: string): string {
  if (!filename || !/^[a-zA-Z0-9._-]+$/.test(filename) || filename.includes('..')) {
    throw new HttpError(404, '素材文件不存在');
  }
  const resolvedRoot = path.resolve(root);
  const full = path.resolve(resolvedRoot, filename);
  if (!full.startsWith(resolvedRoot + path.sep)) {
    throw new HttpError(404, '素材文件不存在');
  }
  return full;
}

function decodeBase64Image(dataUri: string, label: string): Buffer {
  if (typeof dataUri !== 'string' || !dataUri.trim()) {
    throw new HttpError(400, `${label}不能为空`);
  }
  const normalized = dataUri.trim().replace(/^data:image\/jpg;/i, 'data:image/jpeg;');
  const comma = normalized.indexOf(',');
  if (comma < 0 || !/^data:image\/(png|jpeg|webp);base64$/i.test(normalized.slice(0, comma))) {
    throw new HttpError(400, `${label}仅支持 PNG、JPEG 或 WebP 格式`);
  }
  const base64 = normalized.slice(comma + 1);
  if (base64.length > Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 64) {
    throw new HttpError(400, `${label}不能超过 15 MiB`);
  }
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) {
    throw new HttpError(400, `${label}大小无效或超出 15 MiB 限制`);
  }
  return bytes;
}

function normalizeTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().slice(0, 32);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 16) break;
  }
  return out;
}

function parseTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export interface ModelAssetView {
  id: string;
  userId: string;
  ownerName: string;
  isMine: boolean;
  kind: ModelAssetKind;
  name: string;
  category: string;
  subCategory: string;
  tags: string[];
  promptHint: string;
  thumbUrl: string;
  imageUrl: string;
  depthUrl: string;
  hasDepth: boolean;
  width: number;
  height: number;
  sizeBytes: number;
  scope: ModelAssetScope;
  isNsfw: boolean;
  createdAt: string;
  updatedAt: string;
}

export function serializeModelAsset(
  row: ModelDesignAsset & { user?: { username: string; displayName: string | null } | null },
  viewerUserId: string,
): ModelAssetView {
  return {
    id: row.id,
    userId: row.userId,
    ownerName: row.user?.displayName?.trim() || row.user?.username || '',
    isMine: row.userId === viewerUserId,
    kind: (MODEL_ASSET_KINDS.includes(row.kind as ModelAssetKind) ? row.kind : 'product') as ModelAssetKind,
    name: row.name,
    category: row.category,
    subCategory: row.subCategory,
    tags: parseTags(row.tags),
    promptHint: row.promptHint,
    thumbUrl: row.thumbFile ? signModelAssetUrl(row.id, 'thumb') : signModelAssetUrl(row.id, 'original'),
    imageUrl: signModelAssetUrl(row.id, 'original'),
    depthUrl: row.depthFile ? signModelAssetUrl(row.id, 'depth') : '',
    hasDepth: Boolean(row.depthFile),
    width: row.width,
    height: row.height,
    sizeBytes: row.sizeBytes,
    scope: row.scope === 'private' ? 'private' : 'team',
    isNsfw: row.isNsfw,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function visibleAssetWhere(userId: string): Prisma.ModelDesignAssetWhereInput {
  if (isPersonalEdition()) {
    return { userId };
  }
  return {
    OR: [
      { userId },
      { scope: 'team' },
    ],
  };
}

export async function listModelAssets(
  userId: string,
  filters: {
    kind?: ModelAssetKind;
    q?: string;
    category?: string;
    scope?: 'all' | 'mine' | 'team';
    sfw?: boolean;
    limit?: number;
  } = {},
): Promise<ModelAssetView[]> {
  const and: Prisma.ModelDesignAssetWhereInput[] = [visibleAssetWhere(userId)];
  if (filters.kind) and.push({ kind: filters.kind });
  if (filters.category?.trim()) and.push({ category: filters.category.trim() });
  if (filters.sfw !== false) and.push({ isNsfw: false });
  if (filters.scope === 'mine') {
    and.push({ userId });
  } else if (filters.scope === 'team' && !isPersonalEdition()) {
    and.push({ scope: 'team' });
  }
  const keyword = filters.q?.trim();
  if (keyword) {
    and.push({
      OR: [
        { name: { contains: keyword, mode: 'insensitive' } },
        { category: { contains: keyword, mode: 'insensitive' } },
        { subCategory: { contains: keyword, mode: 'insensitive' } },
        { tags: { contains: keyword, mode: 'insensitive' } },
        { promptHint: { contains: keyword, mode: 'insensitive' } },
      ],
    });
  }

  const rows = await prisma.modelDesignAsset.findMany({
    where: { AND: and },
    include: { user: { select: { username: true, displayName: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: Math.min(Math.max(filters.limit || 200, 1), 500),
  });
  return rows.map(row => serializeModelAsset(row, userId));
}

export async function countVisibleModelAssets(userId: string): Promise<Record<ModelAssetKind, number>> {
  const grouped = await prisma.modelDesignAsset.groupBy({
    by: ['kind'],
    where: visibleAssetWhere(userId),
    _count: { _all: true },
  });
  const counts: Record<ModelAssetKind, number> = { portrait: 0, costume: 0, pose: 0, product: 0 };
  for (const row of grouped) {
    if (row.kind in counts) counts[row.kind as ModelAssetKind] = row._count._all;
  }
  return counts;
}

async function processAndWriteImage(
  rawBytes: Buffer,
  root: string,
  baseName: string,
  withThumb: boolean,
): Promise<{ imageFile: string; thumbFile: string; mimeType: string; width: number; height: number; sizeBytes: number }> {
  const meta = await sharp(rawBytes, { limitInputPixels: 25_000_000 })
    .metadata()
    .catch(() => null);
  if (!meta?.width || !meta.height || !['png', 'jpeg', 'webp'].includes(meta.format || '')) {
    throw new HttpError(400, '无法解析上传的图片，请确认文件未损坏');
  }
  const ext = meta.format === 'jpeg' ? 'jpg' : meta.format!;
  const mimeType = meta.format === 'jpeg' ? 'image/jpeg' : `image/${meta.format}`;
  const imageFile = `${baseName}.${ext}`;
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(safeFilePath(root, imageFile), rawBytes);

  let thumbFile = '';
  if (withThumb) {
    thumbFile = `${baseName}.thumb.webp`;
    const thumbBytes = await sharp(rawBytes, { limitInputPixels: 25_000_000 })
      .rotate()
      .resize({ width: THUMB_MAX_EDGE, height: THUMB_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    await fs.writeFile(safeFilePath(root, thumbFile), thumbBytes);
  }
  return {
    imageFile,
    thumbFile,
    mimeType,
    width: meta.width,
    height: meta.height,
    sizeBytes: rawBytes.length,
  };
}

export interface CreateModelAssetInput {
  kind: ModelAssetKind;
  name: string;
  category?: string;
  subCategory?: string;
  tags?: string[];
  promptHint?: string;
  image?: string;
  depthImage?: string;
  fromGenerationId?: string;
  scope?: ModelAssetScope;
  isNsfw?: boolean;
}

export async function createModelAsset(userId: string, input: CreateModelAssetInput): Promise<ModelAssetView> {
  if (!MODEL_ASSET_KINDS.includes(input.kind)) {
    throw new HttpError(400, '不支持的素材类型');
  }
  const name = (input.name || '').trim().slice(0, 80);
  if (!name) throw new HttpError(400, '请填写素材名称');

  let rawImageBytes: Buffer;
  if (input.fromGenerationId) {
    const gen = await prisma.generatedImage.findUnique({
      where: { id: input.fromGenerationId },
      select: { id: true, userId: true, imageUrl: true, storageDir: true, status: true, lifecycle: true },
    });
    if (!gen || gen.userId !== userId || gen.status !== 'completed' || gen.lifecycle === 'discarded' || !gen.imageUrl.startsWith('/uploads/')) {
      throw new HttpError(404, '找不到可收录的生成图片');
    }
    const rel = gen.imageUrl.slice('/uploads/'.length).replace(/^\/+/, '');
    if (!rel || rel.includes('..') || path.isAbsolute(rel)) {
      throw new HttpError(404, '原图路径无效');
    }
    const sourceRoot = await resolveImageStorageDirectory(gen.storageDir, [gen.imageUrl]);
    const sourcePath = path.resolve(sourceRoot, rel);
    if (!sourcePath.startsWith(path.resolve(sourceRoot) + path.sep)) {
      throw new HttpError(404, '原图路径无效');
    }
    try {
      rawImageBytes = await fs.readFile(sourcePath);
    } catch {
      throw new HttpError(404, '原图文件不可用，无法收录');
    }
  } else {
    rawImageBytes = decodeBase64Image(input.image || '', '素材主图');
  }

  const root = resolveModelAssetRoot();
  const assetId = uuidv4();
  const writtenFiles: string[] = [];
  try {
    const primary = await processAndWriteImage(rawImageBytes, root, assetId, true);
    writtenFiles.push(primary.imageFile);
    if (primary.thumbFile) writtenFiles.push(primary.thumbFile);

    let depthFile = '';
    if (input.kind === 'pose' && input.depthImage?.trim()) {
      const depthBytes = decodeBase64Image(input.depthImage, '深度图');
      const writtenDepth = await processAndWriteImage(depthBytes, root, `${assetId}.depth`, false);
      depthFile = writtenDepth.imageFile;
      writtenFiles.push(depthFile);
    }

    const scope: ModelAssetScope = isPersonalEdition()
      ? 'private'
      : input.scope === 'private' ? 'private' : 'team';

    const row = await prisma.modelDesignAsset.create({
      data: {
        id: assetId,
        userId,
        kind: input.kind,
        name,
        category: (input.category || '').trim().slice(0, 48),
        subCategory: (input.subCategory || '').trim().slice(0, 48),
        tags: JSON.stringify(normalizeTags(input.tags)),
        promptHint: (input.promptHint || '').trim().slice(0, 800),
        imageFile: primary.imageFile,
        thumbFile: primary.thumbFile,
        depthFile,
        mimeType: primary.mimeType,
        width: primary.width,
        height: primary.height,
        sizeBytes: primary.sizeBytes,
        storageDir: root,
        scope,
        isNsfw: Boolean(input.isNsfw),
      },
      include: { user: { select: { username: true, displayName: true } } },
    });
    return serializeModelAsset(row, userId);
  } catch (error) {
    await Promise.all(writtenFiles.map(file => fs.unlink(safeFilePath(root, file)).catch(() => undefined)));
    throw error;
  }
}

export async function updateModelAsset(
  assetId: string,
  actorUserId: string,
  isAdmin: boolean,
  patch: {
    name?: string;
    category?: string;
    subCategory?: string;
    tags?: string[];
    promptHint?: string;
    scope?: ModelAssetScope;
    isNsfw?: boolean;
  },
): Promise<ModelAssetView> {
  const existing = await prisma.modelDesignAsset.findUnique({ where: { id: assetId } });
  if (!existing) throw new HttpError(404, '素材不存在');
  if (existing.userId !== actorUserId && !isAdmin) {
    throw new HttpError(403, '仅创建者或管理员可编辑此素材');
  }
  const data: Prisma.ModelDesignAssetUpdateInput = {};
  if (patch.name !== undefined) {
    const clean = patch.name.trim().slice(0, 80);
    if (!clean) throw new HttpError(400, '素材名称不能为空');
    data.name = clean;
  }
  if (patch.category !== undefined) data.category = patch.category.trim().slice(0, 48);
  if (patch.subCategory !== undefined) data.subCategory = patch.subCategory.trim().slice(0, 48);
  if (patch.tags !== undefined) data.tags = JSON.stringify(normalizeTags(patch.tags));
  if (patch.promptHint !== undefined) data.promptHint = patch.promptHint.trim().slice(0, 800);
  if (patch.scope !== undefined && !isPersonalEdition()) {
    data.scope = patch.scope === 'private' ? 'private' : 'team';
  }
  if (patch.isNsfw !== undefined) data.isNsfw = Boolean(patch.isNsfw);

  const updated = await prisma.modelDesignAsset.update({
    where: { id: assetId },
    data,
    include: { user: { select: { username: true, displayName: true } } },
  });
  return serializeModelAsset(updated, actorUserId);
}

export async function deleteModelAsset(assetId: string, actorUserId: string, isAdmin: boolean): Promise<void> {
  const existing = await prisma.modelDesignAsset.findUnique({ where: { id: assetId } });
  if (!existing) throw new HttpError(404, '素材不存在');
  if (existing.userId !== actorUserId && !isAdmin) {
    throw new HttpError(403, '仅创建者或管理员可删除此素材');
  }
  await prisma.modelDesignAsset.delete({ where: { id: assetId } });
  const root = resolveModelAssetRoot(existing.storageDir);
  const files = [existing.imageFile, existing.thumbFile, existing.depthFile].filter(Boolean);
  await Promise.all(files.map(file => fs.unlink(safeFilePath(root, file)).catch(() => undefined)));
}

export async function resolveModelAssetFile(
  assetId: string,
  variant: ModelAssetVariant,
  viewerUserId?: string,
): Promise<{ filePath: string; mimeType: string }> {
  const row = await prisma.modelDesignAsset.findUnique({ where: { id: assetId } });
  if (!row) throw new HttpError(404, '素材不存在');
  if (viewerUserId) {
    const allowed = row.userId === viewerUserId || (!isPersonalEdition() && row.scope === 'team');
    if (!allowed) throw new HttpError(403, '无权访问该素材');
  }
  const filename = variant === 'depth'
    ? row.depthFile
    : variant === 'thumb'
      ? (row.thumbFile || row.imageFile)
      : row.imageFile;
  if (!filename) throw new HttpError(404, '该素材无此版本文件');
  const root = resolveModelAssetRoot(row.storageDir);
  const filePath = safeFilePath(root, filename);
  const ext = path.extname(filename).toLowerCase();
  const mimeType = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/webp';
  return { filePath, mimeType };
}

export async function readModelAssetBytes(
  assetId: string,
  variant: ModelAssetVariant,
  viewerUserId: string,
): Promise<Buffer> {
  const { filePath } = await resolveModelAssetFile(assetId, variant, viewerUserId);
  try {
    return await fs.readFile(filePath);
  } catch {
    throw new HttpError(404, '素材文件已丢失，请重新上传');
  }
}
