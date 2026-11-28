import type { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import type { TaskKind, TaskStatus } from './task.dto';

export interface TaskCursor { createdAt: string; kind: TaskKind; id: string }
export interface TaskQuery { kind?: TaskKind; status?: TaskStatus; cursor?: TaskCursor; limit: number; workspace: boolean; suite: boolean }

export function taskCursorWhere(kind: TaskKind, cursor?: TaskCursor) {
  if (!cursor) return {};
  const createdAt = new Date(cursor.createdAt);
  return { OR: [
    { createdAt: { lt: createdAt } },
    ...(kind > cursor.kind ? [{ createdAt }] : kind === cursor.kind ? [{ createdAt, id: { lt: cursor.id } }] : []),
  ] };
}

export function imageKindWhere(kind: TaskKind): Prisma.GeneratedImageWhereInput {
  return { action: kind === 'agent_image' ? 'agent' : kind === 'mask' ? 'mask' : { in: ['workspace', 'product-suite', 'model-design', 'gemini-studio'] } };
}

function imageStatusWhere(status?: TaskStatus): Prisma.GeneratedImageWhereInput {
  if (!status) return {};
  if (status === 'saving') return { status: 'running', phase: 'download' };
  if (status === 'running') return { status: 'running', OR: [{phase:null},{phase:{not:'download'}}] };
  return { status: status === 'queued' ? 'pending' : status };
}

export function listImages(userId: string, kind: TaskKind, query: TaskQuery, id?: string) {
  return prisma.generatedImage.findMany({
    where: { userId, ...(id ? { id } : {}), AND: [imageKindWhere(kind), imageStatusWhere(query.status), taskCursorWhere(kind, query.cursor),
      ...(!query.workspace ? [{ action: 'product-suite' }] : []),
      ...(!query.suite ? [{ NOT: { action: 'product-suite' } }] : [])] },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: query.limit + 1,
    select: { id: true, action: true, createdAt: true, completedAt: true, status: true, prompt: true, model: true, mode: true, width: true, height: true, attempts: true, diagnostics: true, phase:true, agentMessageId:true,
      imageChatTurn: { select: { id: true, sessionId: true } },
      agentChatImages: { where: { message: { session: { userId } } }, take: 1, select: { messageId: true, message: { select: { sessionId: true } } } } },
  });
}

export function listVideos(userId: string, query: TaskQuery, id?: string) {
  const raw = query.status === 'running' ? ['in_progress'] : query.status === 'queued' ? ['queued'] : query.status ? [query.status] : undefined;
  return prisma.generatedVideo.findMany({
    where: { userId, ...(id ? { id } : {}), ...(raw ? { status: { in: raw } } : {}), ...taskCursorWhere('video', query.cursor) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: query.limit + 1,
    select: { id: true, createdAt: true, updatedAt: true, status: true, acceptanceState: true, prompt: true, model: true, mode: true, width: true, height: true },
  });
}

export function findAgentSources(userId: string, ids: string[]) {
  return prisma.agentChatMessage.findMany({ where: { id: { in: ids }, session: { userId }, role: 'assistant' }, select: { id: true, sessionId: true } });
}

export function listAgentMessages(userId: string, query: TaskQuery, id?: string) {
  const raw = query.status === 'running' ? ['streaming'] : query.status === 'queued' ? ['pending'] : query.status ? [query.status] : undefined;
  return prisma.agentChatMessage.findMany({
    where: { session: { userId }, role: 'assistant', ...(id ? { id } : {}), ...(raw ? { status: { in: raw } } : {}), ...taskCursorWhere('agent_text', query.cursor) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: query.limit + 1,
    select: { id: true, sessionId: true, createdAt: true, updatedAt: true, status: true, content: true, error: true, model: true, revision: true, cancelRequestedAt: true,
      images: { where: { generation: { userId } }, select: { generationId: true } } },
  });
}
