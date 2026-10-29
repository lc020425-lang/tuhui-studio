import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 取消语义回归测试。
 *
 * 取消只停文本：已提交到主站队列的图片任务仍会跑完。历史上这里只写死
 * `error='已取消'`，用户以为图也没了，转头重发一遍。这里钉住两件事：
 * 1. 文案要带未终态图片张数；
 * 2. 返回值带可选 `cancel` 摘要，且已终态的消息不编造摘要。
 */

// ─── 内存版 Prisma ────────────────────────────────────────────────────────────

interface MessageRow {
  id: string;
  sessionId: string;
  position: number;
  role: string;
  content: string;
  status: string;
  error: string;
  imageCount: number;
  provider: string;
  model: string;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
  cancelRequestedAt: Date | null;
  attachments: [];
  images: [];
  revision: number;
  textOffset: number;
  trace: string;
  leaseExpiresAt: Date | null;
}

const messages = new Map<string, MessageRow>();
/** 每条消息下仍未终态的图片数，用例自行设置。 */
let pendingImages = 0;

function seed(extra: Partial<MessageRow> = {}): MessageRow {
  const row: MessageRow = {
    id: 'message-1',
    sessionId: 'session-1',
    position: 1,
    role: 'assistant',
    content: '',
    status: 'streaming',
    error: '',
    imageCount: 0,
    provider: 'test',
    model: 'model',
    createdAt: new Date('2026-10-25T00:00:00Z'),
    updatedAt: new Date('2026-10-25T00:00:00Z'),
    completedAt: null,
    cancelRequestedAt: null,
    attachments: [],
    images: [],
    revision: 1, textOffset: 0, trace: '[]', leaseExpiresAt: null,
    ...extra,
  };
  messages.set(row.id, row);
  return row;
}

const prismaMock = {
  agentChatMessage: {
    findFirst: vi.fn(async ({ where }: { where: { id: string } }) => messages.get(where.id) ?? null),
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => messages.get(where.id) ?? null),
    update: vi.fn(async ({ where, data }: { where: { id: string; revision: number; status: string; cancelRequestedAt: Date | null }; data: Partial<Omit<MessageRow, 'revision'>> & { revision?: { increment: number } } }) => {
      const row = messages.get(where.id);
      if (!row || row.revision !== where.revision || row.status !== where.status || row.cancelRequestedAt !== where.cancelRequestedAt) throw Object.assign(new Error('CAS conflict'), { code: 'P2025' });
      const { revision, ...patch } = data;
      const saved = { ...row, ...patch, revision: row.revision + (revision?.increment ?? 0), updatedAt: new Date() };
      messages.set(where.id, saved);
      return saved;
    }),
    updateMany: vi.fn(async ({ where, data }: { where: { id: string; status?: { in: string[] } }; data: Partial<MessageRow> }) => {
      const row = messages.get(where.id);
      if (!row) return { count: 0 };
      if (where.status?.in && !where.status.in.includes(row.status)) return { count: 0 };
      messages.set(where.id, { ...row, ...data, updatedAt: new Date() });
      return { count: 1 };
    }),
  },
  agentChatImage: {
    count: vi.fn(async () => pendingImages),
    findMany: vi.fn(async () => []),
  },
  generatedImage: { findMany: vi.fn(async () => []) },
  agentChatSession: { updateMany: vi.fn(async () => ({ count: 1 })) },
};

vi.mock('../src/utils/prisma', () => ({ prisma: prismaMock }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../src/utils/databaseRetry', () => ({
  withDatabaseRetry: async (_label: string, action: () => Promise<unknown>) => action(),
  isTransientDatabaseError: () => false,
  withSerializedDatabaseWrite: async (_label: string, action: () => Promise<unknown>) => action(),
}));
vi.mock('../src/services/agent/events', () => ({ publishAgentEvent: vi.fn(async () => undefined), onAgentEvent: vi.fn(() => () => undefined) }));

const { cancelAgentMessage, runAgentTurn } = await import('../src/services/agentChat');

/** 够 createAgentSse 用的假 Response。 */
function fakeResponse() {
  const chunks: string[] = [];
  return {
    chunks,
    status: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: string) => { chunks.push(chunk); return true; }),
    end: vi.fn(),
    once: vi.fn(),
    writableEnded: false,
    destroyed: false,
  };
}

/** 只关心取消分支的最小 plan。 */
const plan = {
  sessionId: 'session-1',
  userId: 'user-1',
  ipAddress: '127.0.0.1',
  text: '帮我出两张图',
  resolved: {
    selection: 'test::model',
    provider: 'test',
    model: 'model',
    apiKey: 'k',
    baseUrl: 'http://127.0.0.1:1',
    apiProtocol: 'openai-messages' as const,
  },
  imageProvider: 'test-image',
  imageModel: 'img-model',
  imageModelError: '',
  history: [],
  sessionTitle: null,
  nextUserPosition: 0,
};

beforeEach(() => {
  messages.clear();
  pendingImages = 0;
  prismaMock.agentChatMessage.findFirst.mockClear();
  prismaMock.agentChatMessage.findUnique.mockClear();
  prismaMock.agentChatMessage.updateMany.mockClear();
  prismaMock.agentChatMessage.update.mockClear();
  prismaMock.agentChatImage.count.mockReset();
  prismaMock.agentChatImage.count.mockImplementation(async () => pendingImages);
});

describe('cancelAgentMessage 取消语义', () => {
  it('有 2 张未终态图片时，文案说明图片会继续完成并返回摘要', async () => {
    seed({ status: 'streaming', content: '正在写' });
    pendingImages = 2;

    const view = await cancelAgentMessage('user-1', 'session-1', 'message-1');

    expect(view.status).toBe('cancelled');
    expect(view.error).toBe('已停止文本生成；已提交的 2 张图片会继续完成');
    expect(view.cancel).toEqual({ textStopped: true, unsubmittedStopped: true, acceptedImagesContinue: true, reason: 'accepted_images_continue', pendingImages: 2 });
    expect(messages.get('message-1')?.error).toBe('已停止文本生成；已提交的 2 张图片会继续完成');
    // 只统计 pending / running，已终态的图不算
    expect(prismaMock.agentChatImage.count).toHaveBeenCalledWith({ where: { messageId: 'message-1', status: { in: ['pending', 'running'] } } });
  });

  it('没有未终态图片时，文案是「已停止生成」', async () => {
    seed({ status: 'streaming' });
    pendingImages = 0;

    const view = await cancelAgentMessage('user-1', 'session-1', 'message-1');

    expect(view.error).toBe('已停止生成');
    expect(view.cancel).toEqual({ textStopped: true, unsubmittedStopped: true, acceptedImagesContinue: false, reason: 'text_cancelled', pendingImages: 0 });
  });

  it('已终态的消息提前返回，不改库也不带 cancel 摘要', async () => {
    seed({ status: 'completed', content: '已经写完了', completedAt: new Date('2026-10-25T00:00:09Z') });
    pendingImages = 3;

    const view = await cancelAgentMessage('user-1', 'session-1', 'message-1');

    expect(view.status).toBe('completed');
    expect(view.content).toBe('已经写完了');
    expect(view.cancel).toBeUndefined();
    expect(prismaMock.agentChatMessage.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.agentChatImage.count).not.toHaveBeenCalled();
    expect(messages.get('message-1')?.error).toBe('');
  });

  it('消息不存在时 404，不会误报取消成功', async () => {
    await expect(cancelAgentMessage('user-1', 'session-1', 'missing')).rejects.toMatchObject({ statusCode: 404 });
  });

  /**
   * 覆盖顺序回归：`finalizeMessage` 对 cancelled 的 where 显式包含 'cancelled'，
   * 所以执行端收尾一定会在取消接口之后重写一次 error。它必须现查库，
   * 否则要么抹成「已停止生成」，要么按冻结的内存快照多报张数。
   */
  it('执行端收尾不得覆盖取消接口写下的准确文案', async () => {
    seed({ status: 'streaming', content: '正在写' });
    pendingImages = 2;

    const cancelled = await cancelAgentMessage('user-1', 'session-1', 'message-1');
    expect(cancelled.error).toBe('已停止文本生成；已提交的 2 张图片会继续完成');

    // 模拟执行端收尾：controller 已 abort，runAgentTurn 走 cancelled 分支再写一次。
    const controller = new AbortController();
    controller.abort();
    await runAgentTurn(
      { ...plan, accepted: { assistantMessageId: 'message-1', userMessageId: 'user-message-1', replay: false } },
      fakeResponse() as never,
      controller,
    );

    const row = messages.get('message-1');
    expect(row?.status).toBe('cancelled');
    expect(row?.error).toBe('已停止文本生成；已提交的 2 张图片会继续完成');
    expect(row?.error).not.toBe('已停止生成');
    // 张数以库为准：接口与收尾两次计数口径一致
    expect(prismaMock.agentChatImage.count).toHaveBeenCalledTimes(2);
  });

  /**
   * 收尾处的计数查询本身可能失败（catch 块内尤其危险）：
   * 一旦它抛出，整个 catch 会再抛一次，消息就停在 streaming 等租约回收。
   * 因此必须明示图片数量未知，但轮次仍要落到 cancelled。
   */
  it('收尾时图片计数查询失败也照常收尾，只降级文案', async () => {
    seed({ status: 'streaming', content: '正在写' });
    prismaMock.agentChatImage.count.mockRejectedValue(new Error('database is down'));

    const controller = new AbortController();
    controller.abort();
    await runAgentTurn(
      { ...plan, accepted: { assistantMessageId: 'message-1', userMessageId: 'user-message-1', replay: false } },
      fakeResponse() as never,
      controller,
    );

    const row = messages.get('message-1');
    expect(row?.status).toBe('cancelled');
    expect(row?.error).toContain('图片');
    expect(row?.error).not.toBe('已停止生成');
    expect(JSON.parse(row!.trace).cancel).toMatchObject({ pendingImages: null, acceptedImagesContinue: 'unknown' });
    expect(row?.completedAt).not.toBeNull();
  });
});
