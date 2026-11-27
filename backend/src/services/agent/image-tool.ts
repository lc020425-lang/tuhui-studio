import { mutateAgentMessage } from './message-state';
import { publishAgentEvent } from './events';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { logger } from '../../utils/logger';
import { withDatabaseRetry } from '../../utils/databaseRetry';
import { imageUrlForAccess, thumbnailUrlForAccess } from '../imageAccess';
import { generateImage } from '../generation';
import { loadImageToolModels } from '../imageModelCatalog';
import { isLogicalProvider } from '../logicalProvider';
import { IMAGE_LIFECYCLE } from '../imageLifecycle';
import type { AgentImageStatus } from './tool-parser';
export type { AgentImageStatus } from './tool-parser';
export interface AgentImageModelChoice {
  provider: string;
  model: string;
}

/** Uploaded references require an image-to-image capable model. */
export async function resolveAgentImageModel(requested?: AgentImageModelChoice, hasReference = false): Promise<AgentImageModelChoice> {
  const { models, defaultModel } = await loadImageToolModels();
  if (models.length === 0) {
    throw new HttpError(400, '管理员还没有配置可用的绘图模型，请先在「API 配置 → 绘图模型」中添加供应商和模型');
  }
  // `generateImage` 对逻辑路由直接抛 400「模型路由已移除」，必须挑真实供应商。
  // `loadImageToolModels` 来自 apiConfig 表，正常情况下不会出现 'logical'，这里兜一层。
  const usable = models.filter(model => (hasReference ? model.imageToImage : model.textToImage) && !isLogicalProvider(model.provider));
  if (usable.length === 0) {
    throw new HttpError(400, hasReference ? '已上传参考图，但没有可用的图生图模型，请联系管理员配置' : '已配置的绘图模型都不支持文生图，AI 助手出图需要一个文生图模型');
  }
  if (requested) {
    const selected = usable.find(model => model.provider === requested.provider && model.model === requested.model);
    if (!selected) throw new HttpError(400, hasReference ? '所选生图模型不支持参考图，请选择支持图生图的模型' : '所选生图模型已停用或不支持文生图，请重新选择');
    return { provider: selected.provider, model: selected.model };
  }
  const preferred = usable.find(model => model.id === defaultModel);
  const chosen = preferred ?? usable[0];
  return { provider: chosen.provider, model: chosen.model };
}

// ─── 生图提交 ────────────────────────────────────────────────────────────────

export interface SubmitAgentImageInput {
  sourceImage?: string;
  sourceImages?: string[];
  messageId: string;
  generationId?: string | null;
  position: number;
  prompt: string;
  provider: string;
  model: string;
  ipAddress: string;
  userId: string;
}

export interface SubmittedAgentImage {
  id: string;
  generationId: string | null;
  position: number;
  prompt: string;
  status: AgentImageStatus;
}

/**
 * 提交一张图：先占位（保证前端立刻能拿到卡片），再调用现有 `generateImage()` 入队。
 *
 * `idempotencyKey` 用 `${messageId}:${position}`，重试同一轮不会重复扣额度、重复出图。
 * 生成失败后的额度退还是 worker 的 `failGeneration()` 负责，这里不写补偿逻辑。
 */
export async function submitAgentImage(input: SubmitAgentImageInput): Promise<SubmittedAgentImage> {
  const owner = await prisma.agentChatMessage.findFirst({ where: { id: input.messageId, session: { userId: input.userId } }, select: { id: true } });
  if (!owner) throw new HttpError(404, '消息不存在');
  const placeholder = await withDatabaseRetry('Create agent chat image', () => prisma.agentChatImage.upsert({
    where: { messageId_position: { messageId: input.messageId, position: input.position } },
    update: {},
    create: {
      messageId: input.messageId,
      position: input.position,
      prompt: input.prompt,
      status: 'pending',
    },
    select: { id: true, generationId: true, position: true, prompt: true, status: true },
  }));

  const view = (record: typeof placeholder): SubmittedAgentImage => ({
    id: record.id,
    generationId: record.generationId,
    position: record.position,
    prompt: record.prompt,
    status: record.status as AgentImageStatus,
  });

  if (placeholder.generationId) return view(placeholder);
  const imageCount = await prisma.agentChatImage.count({ where: { messageId: input.messageId } });
  await mutateAgentMessage(input.messageId, current => current.imageCount === imageCount ? null : { imageCount });
  try {
    const primarySource = input.sourceImage || input.sourceImages?.[0];
    const generation = await generateImage({
      prompt: input.prompt,
      negPrompt: '',
      ...(primarySource ? { sourceImage: primarySource } : {}),
      ...(input.sourceImages?.length ? { sourceImages: input.sourceImages } : {}),
      provider: input.provider,
      model: input.model,
      style: 'default',
      idempotencyKey: `${input.messageId}:${input.position}`,
      // 标记来源为 Agent 会话，worker 据此把结果置为 kept，
      // 否则会被「废图清扫」当成一次性资源回收掉。
      agentTurnId: input.messageId,
    }, input.ipAddress, input.userId, { action: 'agent' });

    const linked = await withDatabaseRetry('Link agent chat image', () => prisma.agentChatImage.update({
      where: { id: placeholder.id },
      // generateImage 是非阻塞的：返回即代表已入队，因此按响应判断初始状态。
      // 幂等重放若命中终态，需区分 completed 与 failed，避免把失败任务误标为已完成。
      data: {
        generationId: generation.id,
        status: generation.status === 'failed' ? 'failed' : generation.pending === false ? 'completed' : 'pending',
      },
      select: { id: true, generationId: true, position: true, prompt: true, status: true },
    }));
    await mutateAgentMessage(input.messageId, () => ({ imageCount: { increment: 0 } }));
    await publishAgentEvent({ type: 'generation', messageId: input.messageId, generationId: generation.id, status: linked.status });
    return view(linked);
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message.slice(0, 500) : '提交生图任务失败';
    await prisma.agentChatImage.updateMany({
      where: { id: placeholder.id },
      data: { status: 'failed', error: message },
    }).catch(() => undefined);
    await mutateAgentMessage(input.messageId, () => ({ imageCount: { increment: 0 } })).catch(() => undefined);
    logger.warn('agent_image_submit_failed', { traceId: input.messageId, kind: 'agent_image', phase: 'submit', messageId: input.messageId, position: input.position, errorCode: error instanceof HttpError ? error.statusCode : 'internal' });
    throw error;
  }
}

// ─── 状态轮询 ────────────────────────────────────────────────────────────────

export interface AgentImageSnapshot {
  id: string;
  generationId: string | null;
  position: number;
  prompt: string;
  status: AgentImageStatus;
  imageUrl?: string | null;
  thumbnailUrl?: string | null;
  error?: string;
}

const GENERATION_STATUS_SELECT = {
  id: true,
  status: true,
  error: true,
  imageUrl: true,
  thumbnailUrl: true,
  isPublic: true,
  accessToken: true,
  lifecycle: true,
} as const;

function normalizeImageStatus(value: string): AgentImageStatus {
  return value === 'running' || value === 'completed' || value === 'failed' ? value : 'pending';
}

/**
 * 读取一组图片的最新状态。以 `GeneratedImage` 为唯一真相，`AgentChatImage.status` 只是缓存，
 * 每次读到终态就回写缓存，保证刷新页面也能复原。
 *
 * 一次 `findMany` 取回整批生成任务：会话详情一次调用，轮询循环一轮一次调用，
 * 避免「每张图一次查询」（4 张图 × 5 分钟原本是 600 次）。
 */
export async function readAgentImageSnapshots(
  records: Array<{ id: string; position: number; prompt: string; status: string; generationId: string | null }>,
  /**
   * 归属校验，必填。
   *
   * AgentChatImage 与 GeneratedImage 是两条独立链路，`GENERATION_STATUS_SELECT`
   * 又包含 `imageUrl` / `accessToken`，返回的 URL 直接渲染给前端。正常路径下
   * `generationId` 一定属于本人，但历史数据/迁移脚本污染时，缺了这道过滤就会
   * 把别人的私有图和 accessToken 交给当前用户。与 `routes/generate.ts` 的既有
   * 写法保持一致：`where: { id, userId }`。
   */
  ownerUserId: string,
): Promise<AgentImageSnapshot[]> {
  if (records.length === 0) return [];

  // Recover the enqueue/link crash window using the existing durable idempotency key.
  const unlinked = records.filter(r => !r.generationId);
  if (unlinked.length) {
    const images = await prisma.agentChatImage.findMany({ where: { id: { in: unlinked.map(r=>r.id) }, message: { session: { userId: ownerUserId } } }, select: { id: true, messageId: true, position: true } });
    const keyToImage = new Map(images.map(i=>[i.messageId+':'+i.position,i]));
    const accepted = await prisma.generatedImage.findMany({ where: { userId: ownerUserId, idempotencyKey: { in: [...keyToImage.keys()] } }, select: { id: true, idempotencyKey: true, status: true } });
    for (const generation of accepted) {
      const image = keyToImage.get(generation.idempotencyKey!);
      if (!image) continue;
      const linked = await prisma.agentChatImage.updateMany({ where: { id: image.id, generationId: null }, data: { generationId: generation.id, status: generation.status } });
      if (linked.count) await mutateAgentMessage(image.messageId, () => ({ imageCount: { increment: 0 } }));
      const record = records.find(r=>r.id===image.id);
      if (record) { record.generationId=generation.id; record.status=generation.status; }
    }
  }
  const generationIds = [...new Set(records.flatMap(record => (record.generationId ? [record.generationId] : [])))];
  const generations = generationIds.length === 0 ? [] : await withDatabaseRetry('Read agent chat generations', () => (
    prisma.generatedImage.findMany({
      where: { id: { in: generationIds }, userId: ownerUserId },
      select: GENERATION_STATUS_SELECT,
    })
  ));
  const byId = new Map(generations.map(generation => [generation.id, generation]));

  const snapshots: AgentImageSnapshot[] = [];
  const cacheWrites: Array<{ id: string; status: AgentImageStatus; error: string }> = [];

  for (const record of records) {
    const generation = record.generationId ? byId.get(record.generationId) : undefined;
    if (!generation) {
      snapshots.push({
        id: record.id,
        generationId: record.generationId,
        position: record.position,
        prompt: record.prompt,
        status: normalizeImageStatus(record.status),
        ...(record.status === 'failed' ? { error: '提交失败' } : {}),
      });
      continue;
    }

    const status = normalizeImageStatus(generation.status);
    if (status !== record.status) {
      cacheWrites.push({ id: record.id, status, error: status === 'failed' ? generation.error || '生成失败' : '' });
    }
    if (status === 'completed') {
      snapshots.push({
        id: record.id,
        generationId: record.generationId,
        position: record.position,
        prompt: record.prompt,
        status,
        imageUrl: imageUrlForAccess(generation),
        thumbnailUrl: thumbnailUrlForAccess(generation) || null,
        error: '',
      });
    } else {
      snapshots.push({
        id: record.id,
        generationId: record.generationId,
        position: record.position,
        prompt: record.prompt,
        status,
        ...(status === 'failed' ? { error: generation.error || '生成失败' } : {}),
      });
    }
  }

  // 缓存回写只影响下次读取的展示，失败不影响本次结果。
  for (const write of cacheWrites) {
    await prisma.$transaction(async tx => {
      const image = await tx.agentChatImage.findUnique({ where: { id: write.id }, select: { messageId: true } });
      const changed = await tx.agentChatImage.updateMany({ where: { id: write.id, status: { not: write.status } }, data: { status: write.status, error: write.error } });
      if (image && changed.count) await mutateAgentMessage(image.messageId, () => ({ imageCount: { increment: 0 } }), tx);
    }).catch(() => undefined);
  }

  return snapshots;
}

const TERMINAL_IMAGE_STATUSES: readonly AgentImageStatus[] = ['completed', 'failed'];

export function isTerminalImageStatus(status: AgentImageStatus): boolean {
  return TERMINAL_IMAGE_STATUSES.includes(status);
}

// ─── 图片保活 ────────────────────────────────────────────────────────────────

/**
 * Agent 的图没有 `chatTurnId`，默认 `lifecycle='active'` 会被垃圾清理扫走。
 * 生成完成后必须显式保活。用 updateMany 而不是 `setImagesKept()`：后者遇到
 * 非 completed 或已丢弃的图会抛错，在轮询循环里不合适。
 */
export async function keepAgentImages(userId: string, generationIds: string[]): Promise<void> {
  const uniqueIds = [...new Set(generationIds.filter(Boolean))];
  if (uniqueIds.length === 0) return;
  await prisma.generatedImage.updateMany({
    where: { id: { in: uniqueIds }, userId, status: 'completed', lifecycle: IMAGE_LIFECYCLE.active },
    data: { lifecycle: IMAGE_LIFECYCLE.kept, keptAt: new Date() },
  }).catch(() => {
    logger.warn('[agent] 图片保活暂不可用，将在下次详情读取时重试');
  });
}

