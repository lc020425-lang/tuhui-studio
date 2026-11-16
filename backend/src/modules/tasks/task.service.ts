import { HttpError } from '../../utils/httpError';
import { videoMediaState, videoNeedsReview } from '../../services/videoArchivePolicy';
import { TASK_KINDS, type TaskKind, type TaskListResponse, type TaskStatus, type TaskView } from './task.dto';
import * as repository from './task.repository';
import type { TaskCursor, TaskQuery } from './task.repository';

interface TaskEntry { createdAt: string; view: TaskView }
export function decodeTaskCursor(value?: string): TaskCursor | undefined {
  if (!value) return undefined;
  try {
    const cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as TaskCursor;
    if (!TASK_KINDS.includes(cursor.kind) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor.id) || !cursor.createdAt || new Date(cursor.createdAt).toISOString() !== cursor.createdAt) throw new Error();
    return cursor;
  } catch { throw new HttpError(400, '无效任务游标'); }
}

export function normalizeTaskStatus(raw: string): TaskStatus {
  if (raw === 'needs_review') return 'failed'; // Non-running UI category; rawStatus retains manual-review semantics.
  if (raw === 'pending') return 'queued';
  if (['streaming', 'in_progress'].includes(raw)) return 'running';
  return ['queued', 'running', 'saving', 'completed', 'failed', 'cancelled'].includes(raw) ? raw as TaskStatus : 'queued';
}

function safePrompt(value: string): string { return value.replace(/https?:\/\/\S+/gi, '[链接已省略]'); }
function base(id: string, kind: TaskKind, rawStatus: string, createdAt: Date, updatedAt: Date): TaskView {
  const status = normalizeTaskStatus(rawStatus);
  return { id, kind, status, rawStatus, phase: status, phaseStartedAt: null, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString(), revision: 0, attempt: 0,
    errorCode: status === 'failed' ? 'GENERATION_FAILED' : null, partial: false, sourceRef: null, safeParams: {},
    cancel: { allowed: false, reason: '已受理任务不可撤销' }, childTaskIds: [] };
}

async function readKind(userId: string, kind: TaskKind, query: TaskQuery, id?: string): Promise<TaskEntry[]> {
  if (kind === 'video') {
    if (!query.workspace) return [];
    return (await repository.listVideos(userId, query, id)).map(row => {
      const view = base(row.id, kind, row.status, row.createdAt, row.updatedAt);
      view.phase = ['unknown_acceptance', 'submitting'].includes(row.acceptanceState) ? row.acceptanceState : view.phase;
      view.sourceRef = { page: '/video' };
      view.safeParams = { prompt: safePrompt(row.prompt), model: row.model, mode: row.mode, width: row.width, height: row.height };
      if (view.phase === 'unknown_acceptance') view.cancel.reason = '供应商受理待核对，禁止重提或退款';
      if (row.status === 'completed' && videoMediaState(row) !== 'available') {
        view.phase = videoNeedsReview(row) ? 'archive_review' : 'archive_pending';
        view.errorCode = videoNeedsReview(row) ? 'VIDEO_ARCHIVE_REVIEW' : null;
        view.cancel.reason = '原文件尚未归档，不重新生成或自动退款';
      } else if (videoNeedsReview(row)) {
        view.phase = 'unknown_acceptance'; view.cancel.reason = '任务待核对，不重新生成或自动退款';
      }
      return { createdAt: row.createdAt.toISOString(), view };
    });
  }
  if (kind === 'agent_text') {
    if (!query.workspace) return [];
    return (await repository.listAgentMessages(userId, query, id)).map(row => {
      const view = base(row.id, kind, row.status, row.createdAt, row.updatedAt);
      view.revision = row.revision;
      view.partial = Boolean(row.content && ['failed', 'cancelled'].includes(row.status));
      view.sourceRef = { page: '/agent', sessionId: row.sessionId, messageId: row.id };
      view.safeParams = { model: row.model };
      view.childTaskIds = row.images.flatMap(image => image.generationId ? [image.generationId] : []);
      view.cancel = { allowed: ['pending', 'streaming'].includes(row.status) && !row.cancelRequestedAt, reason: row.cancelRequestedAt ? '正在停止文本，已受理图片继续执行' : undefined };
      return { createdAt: row.createdAt.toISOString(), view };
    });
  }
  if (!query.workspace && (kind !== 'image' || !query.suite)) return [];
  const imageRows = await repository.listImages(userId, kind, query, id);
  const sourceIds = imageRows.filter(row => kind === 'agent_image' && !row.agentChatImages.length).flatMap(row => {
    try { const source = JSON.parse(row.jobPayload).agentTurnId; return typeof source === 'string' ? [source] : []; } catch { return []; }
  });
  const sources = sourceIds.length ? await repository.findAgentSources(userId, sourceIds) : [];
  return imageRows.map(row => {
    let diagnostics: Record<string, unknown> = {};
    try { const parsed: unknown = JSON.parse(row.diagnostics); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) diagnostics = parsed as Record<string, unknown>; } catch { /* 历史诊断为空。 */ }
    const view = base(row.id, kind, row.status, row.createdAt, row.completedAt || row.createdAt);
    if (row.status === 'running' && diagnostics.phase === 'download') view.status = 'saving';
    view.phase = ['queued', 'running', 'saving'].includes(view.status) && typeof diagnostics.phase === 'string' && ['request', 'generate', 'download'].includes(diagnostics.phase) ? diagnostics.phase : view.status;
    const phaseTime = typeof diagnostics.phaseStartedAt === 'number' ? new Date(diagnostics.phaseStartedAt) : null;
    view.phaseStartedAt = phaseTime && Number.isFinite(phaseTime.getTime()) ? phaseTime.toISOString() : null;
    if (!row.completedAt && view.phaseStartedAt) view.updatedAt = view.phaseStartedAt;
    if(row.status==='needs_review') { view.phase='unknown_acceptance';view.errorCode='PAID_RESULT_REVIEW';view.cancel={allowed:false,reason:'上游结果待核对，禁止自动重发或退款'}; }
    view.attempt = row.attempts;
    const source = row.agentChatImages[0];
    let payloadSource: { id: string; sessionId: string } | undefined;
    try { payloadSource = sources.find(source => source.id === JSON.parse(row.jobPayload).agentTurnId); } catch { /* 历史payload无关联。 */ }
    view.sourceRef = source ? { page: '/agent', sessionId: source.message.sessionId, messageId: source.messageId }
      : payloadSource ? { page: '/agent', sessionId: payloadSource.sessionId, messageId: payloadSource.id }
        : { page: kind === 'agent_image' ? '/agent' : kind === 'mask' ? '/mask-edit' : '/workspace' };
    view.safeParams = { prompt: safePrompt(row.prompt), model: row.model, mode: row.mode, width: row.width, height: row.height };
    return { createdAt: row.createdAt.toISOString(), view };
  });
}

export async function listTasks(userId: string, query: TaskQuery): Promise<TaskListResponse> {
  const groups = await Promise.all((query.kind ? [query.kind] : [...TASK_KINDS]).map(kind => readKind(userId, kind, query)));
  const unique = new Map<string, TaskEntry>();
  for (const entry of groups.flat()) {
    const key = ['image', 'mask', 'agent_image'].includes(entry.view.kind) ? `generation:${entry.view.id}` : `${entry.view.kind}:${entry.view.id}`;
    const previous = unique.get(key);
    if (!previous || entry.view.kind === 'agent_image' || (entry.view.kind === 'mask' && previous.view.kind === 'image')) unique.set(key, entry);
  }
  const entries = [...unique.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (a.view.kind < b.view.kind ? -1 : a.view.kind > b.view.kind ? 1 : 0) || b.view.id.localeCompare(a.view.id));
  const hasMore = entries.length > query.limit;
  const page = entries.slice(0, query.limit);
  const last = page[page.length - 1];
  return { items: page.map(entry => entry.view), hasMore,
    nextCursor: hasMore && last ? Buffer.from(JSON.stringify({ createdAt: last.createdAt, kind: last.view.kind, id: last.view.id })).toString('base64url') : null };
}

export async function getTask(userId: string, kind: string, id: string, query: TaskQuery): Promise<TaskView> {
  if (!TASK_KINDS.includes(kind as TaskKind) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new HttpError(404, 'Not found');
  const items = await readKind(userId, kind as TaskKind, { ...query, status: undefined, cursor: undefined }, id);
  if (!items[0]) throw new HttpError(404, 'Not found');
  return items[0].view;
}
