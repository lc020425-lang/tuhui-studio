import { describe, expect, it, vi } from 'vitest';
import { TASK_KINDS } from '../src/modules/tasks/task.dto';

type TaskFixtureRow = {
  id: string;
  kind: string;
  userId: string;
  status: string;
  createdAt: Date;
  [key: string]: unknown;
};
type TaskQueryFixture = {
  status?: string;
  cursor?: { createdAt: string; kind: string; id: string };
  limit: number;
};

const rows = vi.hoisted(() => ({ images: [] as TaskFixtureRow[], videos: [] as TaskFixtureRow[], messages: [] as TaskFixtureRow[] }));
function page(items: TaskFixtureRow[], kind: string, query: TaskQueryFixture, id?: string) {
  return items.filter(row => row.kind === kind && (!id || row.id === id) && (!query.status || query.status === (row.status === 'pending' ? 'queued' : row.status)))
    .filter(row => !query.cursor || row.createdAt.toISOString() < query.cursor.createdAt
      || row.createdAt.toISOString() === query.cursor.createdAt && (kind > query.cursor.kind || kind === query.cursor.kind && row.id < query.cursor.id))
    .slice(0, query.limit + 1);
}
vi.mock('../src/modules/tasks/task.repository', () => ({
  listImages: async (userId: string, kind: string, query: TaskQueryFixture, id?: string) => page(rows.images.filter(row => row.userId === userId), kind, query, id),
  listVideos: async (userId: string, query: TaskQueryFixture, id?: string) => page(rows.videos.filter(row => row.userId === userId), 'video', query, id),
  listAgentMessages: async (userId: string, query: TaskQueryFixture, id?: string) => page(rows.messages.filter(row => row.userId === userId), 'agent_text', query, id),
  findAgentSources: async () => [],
}));
import { decodeTaskCursor, getTask, listTasks } from '../src/modules/tasks/task.service';
const at = new Date('2026-10-29T00:00:00.000Z');
function fixture(id: string, kind: string) {
  return { id, kind, userId: 'owner', status: 'pending', createdAt: at, updatedAt: new Date(at.getTime() + 60_000), completedAt: null,
    prompt: '商品 https://private.invalid/media?access_token=fixture-token', model: 'fixture-model', mode: 'img2img', width: 1024, height: 1024,
    attempts: 1, diagnostics: '{}', jobPayload: '{}', agentChatImages: [], content: '', error: '', images: [], sessionId: 'session-id', revision: 7,
    cancelRequestedAt: null, acceptanceState: 'unknown_acceptance' };
}

describe('本人跨领域任务读模型', () => {
  it('相同时间按kind再id稳定翻页且全种类不丢不重', async () => {
    const ids = TASK_KINDS.map((_kind, index) => `${index + 1}1111111-1111-4111-8111-111111111111`);
    rows.images = [fixture(ids[0], 'image'), fixture(ids[3], 'agent_image'), fixture(ids[4], 'mask')];
    rows.videos = [fixture(ids[1], 'video')]; rows.messages = [fixture(ids[2], 'agent_text')];
    const seen: string[] = [];
    let cursor: ReturnType<typeof decodeTaskCursor>;
    do {
      const response = await listTasks('owner', { workspace: true, suite: true, limit: 2, cursor });
      expect(response.items.every(item => item.createdAt === at.toISOString())).toBe(true);
      seen.push(...response.items.map(item => item.id));
      cursor = decodeTaskCursor(response.nextCursor || undefined);
    } while (cursor);
    expect(seen).toHaveLength(5); expect(new Set(seen).size).toBe(5);
    expect(seen).toEqual([ids[3], ids[2], ids[0], ids[4], ids[1]]);
  });
  it('unknown受理不是failed，安全参数不含链接或媒体token，仅文本支持取消', async () => {
    const image = fixture('11111111-1111-4111-8111-111111111111', 'agent_image');
    image.agentChatImages = [{ messageId: 'message-id', message: { sessionId: 'session-id' } }];
    rows.images = [image]; rows.videos = [{ ...fixture('21111111-1111-4111-8111-111111111111', 'video'), status: 'queued' }];
    rows.messages = [{ ...fixture('31111111-1111-4111-8111-111111111111', 'agent_text'), status: 'streaming' }];
    const result = await listTasks('owner', { workspace: true, suite: true, limit: 10 });
    const video = result.items.find(item => item.kind === 'video')!;
    expect(video).toMatchObject({ status: 'queued', rawStatus: 'queued', phase: 'unknown_acceptance', cancel: { allowed: false } });
    expect(result.items.find(item => item.kind === 'agent_text')).toMatchObject({ revision: 7, cancel: { allowed: true } });
    expect(result.items.find(item => item.kind === 'agent_image')?.sourceRef).toEqual({ page: '/agent', sessionId: 'session-id', messageId: 'message-id' });
    expect(JSON.stringify(result)).not.toMatch(/access_token|fixture-token|private\.invalid/);
    await expect(getTask('other', 'video', video.id, { workspace: true, suite: true, limit: 1 })).rejects.toMatchObject({ statusCode: 404 });
  });
  it('保存阶段只改变规范status，保留running rawStatus', async () => {
    const row = fixture('41111111-1111-4111-8111-111111111111', 'mask');
    row.status = 'running'; row.diagnostics = JSON.stringify({ phase: 'download', phaseStartedAt: at.getTime() }); rows.images = [row]; rows.videos = []; rows.messages = [];
    expect((await getTask('owner', 'mask', row.id, { workspace: true, suite: false, limit: 1 }))).toMatchObject({ status: 'saving', rawStatus: 'running', phase: 'download', sourceRef: { page: '/mask-edit' } });
  });
  it('Gemini 创意工坊生图任务精准携带会话与轮次深度回跳引用', async () => {
    const geminiRow = {
      ...fixture('51111111-1111-4111-8111-111111111111', 'image'),
      action: 'gemini-studio',
      imageChatTurn: { id: 'turn-uuid-1', sessionId: 'gs-session-uuid-1' },
    };
    rows.images = [geminiRow];
    rows.videos = [];
    rows.messages = [];
    const task = await getTask('owner', 'image', geminiRow.id, { workspace: true, suite: false, limit: 1 });
    expect(task.sourceRef).toEqual({
      page: '/gemini-studio',
      sessionId: 'gs-session-uuid-1',
      messageId: 'turn-uuid-1',
    });
  });
});
