import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ChatAttachments from '../src/services/chatAttachments';

/**
 * Agent 轮次状态机回归测试。
 *
 * 盯的是最容易回归的一类问题：**消息永远停在 `streaming`**。
 * 一旦发生，用户看到的是永久转圈，而且 `GET /sessions/:id` 要等 10 分钟
 * 惰性修正才会把它变成 failed。所以每个失败分支都必须断言终态。
 *
 * 策略：mock 掉 Prisma（内存表）、语言模型、生图提交，
 * 只验证 `runAgentTurn` 的状态流转与写库内容。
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
  completedAt: Date | null;
  cancelRequestedAt: Date | null;
  leaseExpiresAt: Date | null;
  revision: number;
  textOffset: number;
  trace: string;
}

const messages = new Map<string, MessageRow>();
let messageSeq = 0;

function nextId(prefix: string): string {
  messageSeq += 1;
  return `${prefix}-${messageSeq}`;
}

const prismaMock = {
  agentChatMessage: {
    create: vi.fn(async ({ data }: { data: Partial<MessageRow> }) => {
      const id = nextId('msg');
      messages.set(id, {
        id,
        sessionId: data.sessionId ?? '',
        position: data.position ?? 0,
        role: data.role ?? 'assistant',
        content: data.content ?? '',
        status: data.status ?? 'pending',
        error: data.error ?? '',
        imageCount: data.imageCount ?? 0,
        provider: data.provider ?? '',
        model: data.model ?? '',
        createdAt: new Date(),
        completedAt: data.completedAt ?? null,
        cancelRequestedAt: null, leaseExpiresAt: null,
        revision: data.revision ?? 1, textOffset: data.textOffset ?? 0, trace: data.trace ?? '[]',
      });
      return { id };
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string; revision: number; status: string; cancelRequestedAt: Date | null }; data: Partial<Omit<MessageRow, 'revision'>> & { revision?: { increment: number } } }) => {
      const row = messages.get(where.id);
      if (!row || row.revision !== where.revision || row.status !== where.status || row.cancelRequestedAt !== where.cancelRequestedAt) throw Object.assign(new Error('CAS conflict'), { code: 'P2025' });
      const { revision, ...patch } = data;
      const saved = { ...row, ...patch, revision: row.revision + (revision?.increment ?? 0) };
      messages.set(where.id, saved);
      return saved;
    }),
    updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MessageRow> }) => {
      const row = messages.get(where.id);
      if (!row) return { count: 0 };
      messages.set(where.id, { ...row, ...data });
      return { count: 1 };
    }),
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => messages.get(where.id) ?? null),
    findFirst: vi.fn(async ({ where }: { where: { id?: string } }) => where.id ? messages.get(where.id) ?? null : null),
    findMany: vi.fn(async () => []),
  },
  agentChatSession: {
    updateMany: vi.fn(async () => ({ count: 1 })),
    findFirst: vi.fn(async () => null),
  },
  agentChatImage: {
    create: vi.fn(async () => ({ id: nextId('img'), generationId: null, position: 1, prompt: '', status: 'pending' })),
    update: vi.fn(async () => ({ id: 'img', generationId: null, position: 1, prompt: '', status: 'pending' })),
    updateMany: vi.fn(async () => ({ count: 0 })),
    // 取消收尾会现查未终态图片数（文案里要带张数），默认没有在跑的任务。
    count: vi.fn(async () => 0),
  },
  $transaction: vi.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops)),
};

vi.mock('../src/utils/prisma', () => ({ prisma: prismaMock }));
vi.mock('../src/utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../src/utils/databaseRetry', () => ({
  withDatabaseRetry: async (_label: string, action: () => Promise<unknown>) => action(),
  isTransientDatabaseError: () => false,
  withSerializedDatabaseWrite: async (_label: string, action: () => Promise<unknown>) => action(),
}));

// 语言模型：默认走「必失败」，各用例可覆盖
const streamLanguageChat = vi.fn();
vi.mock('../src/services/agent/provider-stream', async () => {
  const actual = await vi.importActual<typeof import('../src/services/agent/provider-stream')>('../src/services/agent/provider-stream');
  return { ...actual, streamLanguageChat: (...args: unknown[]) => streamLanguageChat(...args) };
});

const researchWebForAgent = vi.fn();
vi.mock('../src/services/agent/web-research', () => ({ researchWebForAgent: (...args: unknown[]) => researchWebForAgent(...args) }));
const resolveAgentImageModel = vi.fn();
const submitAgentImage = vi.fn();
const keepAgentImages = vi.fn(async () => undefined);
vi.mock('../src/services/agent/image-tool', async () => {
  const actual = await vi.importActual<typeof import('../src/services/agent/image-tool')>('../src/services/agent/image-tool');
  return {
    ...actual,
    resolveAgentImageModel: (...args: unknown[]) => resolveAgentImageModel(...args),
    submitAgentImage: (...args: unknown[]) => submitAgentImage(...args),
    keepAgentImages: (...args: unknown[]) => keepAgentImages(...args),
  };
});

// Allocation is tested separately against PostgreSQL; these tests exercise the orchestrator after acceptance.
vi.mock('../src/services/agent/turn-repository', () => ({ acceptAgentTurn: async (plan: { sessionId: string; text: string }) => {
  const [user, assistant] = await prismaMock.$transaction([
    prismaMock.agentChatMessage.create({ data: { sessionId: plan.sessionId, role: 'user', content: plan.text, status: 'completed' } }),
    prismaMock.agentChatMessage.create({ data: { sessionId: plan.sessionId, role: 'assistant', status: 'streaming' } }),
  ]) as Array<{ id: string }>;
  return { userMessageId: user.id, assistantMessageId: assistant.id, replay: false };
} }));
vi.mock('../src/services/agent/events', () => ({ publishAgentEvent: vi.fn(async () => undefined), onAgentEvent: vi.fn(() => () => undefined) }));

// ─── 假 Response（够 createAgentSse 用） ──────────────────────────────────────

function fakeResponse() {
  const chunks: string[] = [];
  return {
    chunks,
    status: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: string) => { chunks.push(chunk); return true; }),
    end: vi.fn(),
    writableEnded: false,
  };
}

// 必须在 mock 之后 import
const { runAgentTurn } = await import('../src/services/agentChat');
vi.mock('../src/services/chatAttachments', async original => ({
  ...await original<typeof ChatAttachments>(),
  hydrateAttachmentMessages: async (_owner: string, input: Array<{ role: string; content: string; attachmentIds?: string[] }>) => input.map(message => message.attachmentIds?.length
    ? { ...message, content: [{ type: 'text', text: message.content }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }
    : message),
}));

const plan = {
  sessionId: 'session-1',
  userId: 'user-1',
  ipAddress: '127.0.0.1',
  text: '帮我出一张白底陶瓷杯',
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
  history: [],
  sessionTitle: null,
  nextUserPosition: 0,
};

/** 取最后一次 assistant 消息的落库状态。 */
function assistantRow(): MessageRow {
  const rows = [...messages.values()].filter(row => row.role === 'assistant');
  return rows[rows.length - 1];
}

beforeEach(() => {
  messages.clear();
  messageSeq = 0;
  streamLanguageChat.mockReset();
  researchWebForAgent.mockReset();
  submitAgentImage.mockReset();
  resolveAgentImageModel.mockReset();
  keepAgentImages.mockClear();
  prismaMock.agentChatImage.create.mockClear();
});

describe('runAgentTurn 状态机', () => {
  it('reads an uploaded image without enabling native search on a search-capable Responses route', async () => {
    streamLanguageChat.mockResolvedValue({ ok: true, status: 200, content: '这是一个针织包。', degraded: false });
    await runAgentTurn({ ...plan, text: '分析这个商品图', attachmentIds: ['fixture-image'], imageProvider: null, imageModel: null,
      resolved: { ...plan.resolved, apiProtocol: 'openai-responses', multimodal: true, capabilities: { nativeWebSearch: true, maxToolCalls: 3 }, capabilityVerification: { status: 'verified', verifiedAt: '2026-11-03T00:00:00Z', checkedActions: ['web_search'], protocol: 'openai-responses', errorCode: null } },
    }, fakeResponse() as never, new AbortController());
    expect(streamLanguageChat).toHaveBeenCalledOnce();
    expect(streamLanguageChat.mock.calls[0][0].webSearch).toBe('off');
    expect(JSON.stringify(streamLanguageChat.mock.calls[0][0].messages)).toContain('data:image/png;base64,AA==');
    expect(researchWebForAgent).not.toHaveBeenCalled();
    expect(assistantRow().status).toBe('completed');
  });
  it('plans first, performs one text-only native search, then answers with the original image', async () => {
    const marker = '<<<WEB_SEARCH {"query":"针织包最新设计"} >>>';
    streamLanguageChat.mockImplementationOnce(async input => { input.onDelta(marker); return { ok: true, status: 200, content: marker }; });
    streamLanguageChat.mockImplementationOnce(async input => {
      expect(input.webSearch).toBe('required');
      expect(input.resolved.capabilities.maxToolCalls).toBe(1);
      expect(JSON.stringify(input.messages)).not.toContain('data:image');
      input.onActivity?.({ phase: 'searching', label: '正在联网搜索' });
      input.onSource?.({ title: '设计参考', url: 'https://example.com/design', type: 'provider_search' });
      return { ok: true, status: 200, content: '最新设计参考资料。' };
    });
    streamLanguageChat.mockImplementationOnce(async input => {
      expect(input.webSearch).toBe('off');
      expect(JSON.stringify(input.messages)).toContain('data:image/png;base64,AA==');
      expect(JSON.stringify(input.messages)).toContain('https://example.com/design');
      return { ok: true, status: 200, content: '保留图片中的包型。' + marker };
    });
    await runAgentTurn({ ...plan, text: '联网查这种包的最新设计并结合图片分析', attachmentIds: ['fixture-image'], imageProvider: null, imageModel: null,
      resolved: { ...plan.resolved, apiProtocol: 'openai-responses', multimodal: true, capabilities: { nativeWebSearch: true, maxToolCalls: 3 }, capabilityVerification: { status: 'verified', verifiedAt: '2026-11-03T00:00:00Z', checkedActions: ['web_search'], protocol: 'openai-responses', errorCode: null } },
    }, fakeResponse() as never, new AbortController());
    expect(streamLanguageChat).toHaveBeenCalledTimes(3);
    expect(streamLanguageChat.mock.calls[0][0].webSearch).toBe('off');
    expect(researchWebForAgent).not.toHaveBeenCalled();
    expect(assistantRow().status).toBe('completed');
    expect(assistantRow().content).toContain('保留图片中的包型。');
    expect(assistantRow().content).toContain('https://example.com/design');
    expect(assistantRow().content).not.toContain('WEB_SEARCH');
  });
  it('ends a failed search with an actionable reply instead of leaving an empty busy turn', async () => {
    streamLanguageChat.mockResolvedValue({ ok: true, status: 200, content: '<<<WEB_SEARCH {"query":"设计资料"} >>>', degraded: false });
    researchWebForAgent.mockRejectedValue(new Error('search offline'));
    const response = fakeResponse();
    await runAgentTurn({ ...plan, text: '联网查询设计资料', imageProvider: null, imageModel: null }, response as never, new AbortController());
    expect(researchWebForAgent).toHaveBeenCalledOnce();
    expect(assistantRow().status).toBe('completed');
    expect(assistantRow().content).toContain('已停止搜索');
    expect(assistantRow().completedAt).not.toBeNull();
    expect(response.chunks.join('')).toContain('event: done');
  });
  it('已收到原生搜索证据时不重复调用应用搜索，也不显示联网标记', async () => {
    streamLanguageChat.mockImplementation(async input => {
      input.onSource?.({ title: 'W3C', url: 'https://www.w3.org/about/', type: 'provider_search' });
      return { ok: true, status: 200, content: 'W3C说明。\n<<<WEB_SEARCH {"query":"W3C"} >>>', degraded: false };
    });
    const res = fakeResponse();
    await runAgentTurn(plan, res as never, new AbortController());
    expect(researchWebForAgent).not.toHaveBeenCalled();
    expect(assistantRow().content).not.toContain('<<<WEB_SEARCH');
    expect(res.chunks.join('')).not.toContain('web_search_unavailable');
  });
  it('关闭联网时不执行模型输出的联网标记', async () => {
    streamLanguageChat.mockResolvedValue({ ok: true, status: 200, content: '说明。<<<WEB_SEARCH {"query":"W3C"} >>>', degraded: false });
    await runAgentTurn({ ...plan, webSearch: 'off' }, fakeResponse() as never, new AbortController());
    expect(researchWebForAgent).not.toHaveBeenCalled();
    expect(assistantRow().content).not.toContain('<<<WEB_SEARCH');
  });

  it('上游调用直接抛错时落到 failed，绝不停在 streaming', async () => {
    streamLanguageChat.mockRejectedValue(new Error('上游连接被重置'));

    await runAgentTurn(plan, fakeResponse() as never, new AbortController());

    const row = assistantRow();
    expect(row.status).toBe('failed');
    expect(row.error).toContain('上游连接被重置');
    expect(row.completedAt).not.toBeNull();
  });

  it('上游返回 ok:false 时落到 failed 并带可读原因', async () => {
    streamLanguageChat.mockResolvedValue({ ok: false, status: 500, content: '', degraded: false });

    await runAgentTurn(plan, fakeResponse() as never, new AbortController());

    const row = assistantRow();
    expect(row.status).toBe('failed');
    // 没有 content 时用状态码兜底生成提示，不能是空错误
    expect(row.error).toMatch(/500/);
    expect(row.completedAt).not.toBeNull();
  });

  it('正常纯文本回复（无出图）落到 completed', async () => {
    streamLanguageChat.mockResolvedValue({
      ok: true, status: 200, content: '这个问题我可以解释一下。', degraded: false,
    });

    await runAgentTurn(plan, fakeResponse() as never, new AbortController());

    const row = assistantRow();
    expect(row.status).toBe('completed');
    expect(row.content).toContain('这个问题我可以解释一下。');
    expect(row.imageCount).toBe(0);
  });

  it('出图但全部提交失败时，消息仍落到 completed 并推 image_failed', async () => {
    streamLanguageChat.mockResolvedValue({
      ok: true,
      status: 200,
      content: '好的，我来出图。\n<<<IMAGE_GEN\n{"prompt":"a white mug","count":1}\n>>>',
      degraded: false,
    });
    submitAgentImage.mockRejectedValue(new Error('渠道不可用'));
    // 占位创建也不算成功：让 create 成功但 submit 抛错，模拟提交链路失败
    prismaMock.agentChatImage.create.mockResolvedValue({ id: 'img-x', generationId: null, position: 1, prompt: 'a white mug', status: 'failed' });

    const res = fakeResponse();
    await runAgentTurn(plan, res as never, new AbortController());

    const row = assistantRow();
    // 语言模型这一轮是成功的，不能因为图失败就把整条消息标 failed
    expect(row.status).toBe('completed');
    const payloads = res.chunks.join('');
    expect(payloads).toContain('image_failed');
  });

  it('显式取消（signal aborted）时落到 cancelled', async () => {
    const controller = new AbortController();
    streamLanguageChat.mockImplementation(async (input: { signal?: AbortSignal }) => {
      controller.abort();
      // 模拟上游因 abort 报错
      expect(input.signal?.aborted).toBe(true);
      throw Object.assign(new Error('请求已取消'), { statusCode: 499 });
    });

    await runAgentTurn(plan, fakeResponse() as never, controller);

    const row = assistantRow();
    expect(row.status).toBe('cancelled');
    expect(row.completedAt).not.toBeNull();
  });

  it('客户端断开（res 已 close）不阻止轮次跑到 completed —— 方案 B', async () => {
    streamLanguageChat.mockResolvedValue({
      ok: true, status: 200, content: '断开也应该写完。', degraded: false,
    });

    const res = fakeResponse();
    // 模拟客户端断开：write 抛错，sse 内部把 closed 置真
    res.write.mockImplementation(() => { throw new Error('socket closed'); });

    await runAgentTurn(plan, res as never, new AbortController());

    const row = assistantRow();
    // 关键断言：断连后库里必须仍有终态，而不是永远 streaming
    expect(row.status).toBe('completed');
    expect(row.content).toContain('断开也应该写完。');
    expect(row.completedAt).not.toBeNull();
  });

  it('没有绘图模型时纯文字对话照常 completed', async () => {
    streamLanguageChat.mockResolvedValue({
      ok: true, status: 200, content: '我可以帮你写提示词，也能做些文字咨询。', degraded: false,
    });

    await runAgentTurn(
      { ...plan, imageProvider: null, imageModel: null, imageModelError: '管理员还没有配置可用的绘图模型' },
      fakeResponse() as never,
      new AbortController(),
    );

    const row = assistantRow();
    expect(row.status).toBe('completed');
    expect(row.imageCount).toBe(0);
    // 没有出图意图，不该报错
    expect(row.error).toBe('');
  });

  it('没有绘图模型但模型要求出图时，正文附提示语并推 error', async () => {
    streamLanguageChat.mockResolvedValue({
      ok: true,
      status: 200,
      content: '好的，我来出图。\n<<<IMAGE_GEN\n{"prompt":"a mug","count":1}\n>>>',
      degraded: false,
    });

    const res = fakeResponse();
    await runAgentTurn(
      { ...plan, imageProvider: null, imageModel: null, imageModelError: '管理员还没有配置可用的绘图模型' },
      res as never,
      new AbortController(),
    );

    const row = assistantRow();
    // 文字部分成功：不能因为没图就把整轮判失败
    expect(row.status).toBe('completed');
    expect(row.imageCount).toBe(0);
    // 提示必须落到正文，用户能看到原因
    expect(row.content).toContain('管理员还没有配置可用的绘图模型');
    expect(res.chunks.join('')).toContain('model_unavailable');
  });
});


describe('explicit image model execution', () => {
  it('sends every requested image to the user-selected supplier and model', async () => {
    resolveAgentImageModel.mockResolvedValue({ provider: 'chosen-provider', model: 'chosen-image' });
    streamLanguageChat.mockResolvedValue({ ok: true, status: 200, content: '<<<IMAGE_GEN\n{"prompt":"a mug","count":2}\n>>>', degraded: false });
    submitAgentImage.mockImplementation(async (input: { position: number; prompt: string }) => ({ id: 'image-' + input.position, generationId: 'gen-' + input.position, ...input, status: 'pending' }));
    await runAgentTurn({ ...plan, imageProvider: null, imageModel: null, imageModelError: '', requestedImageModel: { provider: 'chosen-provider', model: 'chosen-image' } }, fakeResponse() as never, new AbortController());
    expect(resolveAgentImageModel).toHaveBeenCalledWith({ provider: 'chosen-provider', model: 'chosen-image' }, false);
    expect(submitAgentImage).toHaveBeenCalledTimes(2);
    for (const [input] of submitAgentImage.mock.calls) expect(input).toMatchObject({ provider: 'chosen-provider', model: 'chosen-image' });
  });
  it('never resolves or submits an image for a text-only turn, even with an explicit choice', async () => {
    streamLanguageChat.mockResolvedValue({ ok: true, status: 200, content: '构图建议', degraded: false });
    await runAgentTurn({ ...plan, imageProvider: null, imageModel: null, imageModelError: '', requestedImageModel: { provider: 'chosen-provider', model: 'chosen-image' } }, fakeResponse() as never, new AbortController());
    expect(resolveAgentImageModel).not.toHaveBeenCalled();
    expect(submitAgentImage).not.toHaveBeenCalled();
    expect(assistantRow().status).toBe('completed');
  });
});
