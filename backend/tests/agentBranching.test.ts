import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// 内存 Prisma 事务夹具验证接口/业务不变量；不代表真实 PostgreSQL 锁、隔离级别或迁移验证。
const fixture = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  const sessions = new Map<string, Row>();
  const messages = new Map<string, Row>();
  const attachments = new Map<string, Row>();
  const state = { failCopyAt: -1, copyCount: 0, authUser: '', workspace: true };
  const sessionRecord = (row: Row) => {
    const history = [...messages.values()].filter(message => message.sessionId === row.id).sort((a, b) => b.position - a.position);
    return { ...row, _count: { messages: history.length }, messages: history.slice(0, 1) };
  };
  const matches = (row: Row, where: Row) => Object.entries(where).every(([key, value]) => {
    if (value && typeof value === 'object') {
      if ('in' in value) return value.in.includes(row[key]);
      if ('lte' in value) return row[key] <= value.lte;
    }
    return row[key] === value;
  });
  const db = {
    agentChatSession: {
      findUnique: vi.fn(async ({ where }: Row) => {
        const key = where.userId_branchRequestKey;
        return key ? [...sessions.values()].find(row => row.userId === key.userId && row.branchRequestKey === key.branchRequestKey) || null : sessions.get(where.id) || null;
      }),
      findFirst: vi.fn(async ({ where }: Row) => {
        const row = [...sessions.values()].find(row => matches(row, where));
        return row ? sessionRecord(row) : null;
      }),
      findMany: vi.fn(async ({ where }: Row) => [...sessions.values()].filter(row => matches(row, where)).map(sessionRecord)),
      create: vi.fn(async ({ data }: Row) => {
        if ([...sessions.values()].some(row => row.userId === data.userId && data.branchRequestKey && row.branchRequestKey === data.branchRequestKey)) throw Object.assign(new Error('唯一约束'), { code: 'P2002' });
        const row = { createdAt: new Date(), updatedAt: new Date(), ...data };
        sessions.set(data.id, row);
        return sessionRecord(row);
      }),
      updateMany: vi.fn(), delete: vi.fn(),
    },
    agentChatMessage: {
      findUnique: vi.fn(async ({ where }: Row) => {
        const key = where.sessionId_requestKey;
        return key ? [...messages.values()].find(row => row.sessionId === key.sessionId && row.requestKey === key.requestKey) || null : messages.get(where.id) || null;
      }),
      findFirst: vi.fn(async ({ where, orderBy }: Row) => {
        const rows = [...messages.values()].filter(row => matches(row, where));
        if (orderBy?.position === 'desc') rows.sort((a, b) => b.position - a.position);
        return rows[0] || null;
      }),
      findMany: vi.fn(async ({ where, take }: Row) => [...messages.values()].filter(row => matches(row, where)).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)).slice(0, take)),
      create: vi.fn(async ({ data }: Row) => {
        if (state.copyCount++ === state.failCopyAt) throw new Error('事务复制失败');
        const connected = data.attachments?.connect || [];
        for (const entry of connected) if (attachments.get(entry.id)?.userId !== entry.userId) throw new Error('附件复合归属不匹配');
        const row = { id: 'accepted-' + state.copyCount, requestKey: null, requestHash: null, leaseExpiresAt: null, cancelRequestedAt: null, error: '', provider: '', model: '', content: '', completedAt: null, createdAt: new Date(), updatedAt: new Date(), trace: '[]', imageCount: 0, revision: 1, textOffset: 0, ...data, attachments: connected.map((entry: Row) => attachments.get(entry.id)), images: [], _count: { images: 0 } };
        messages.set(row.id, row);
        return row;
      }),
      update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(),
    },
    chatAttachment: {
      findMany: vi.fn(async ({ where }: Row) => [...attachments.values()].filter(row => matches(row, where))),
      create: vi.fn(), delete: vi.fn(), update: vi.fn(),
    },
    agentChatImage: { create: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    generatedImage: { create: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (action: (tx: unknown) => Promise<unknown>) => {
      const beforeSessions = structuredClone(sessions);
      const beforeMessages = structuredClone(messages);
      try { return await action(db); }
      catch (error) {
        sessions.clear(); beforeSessions.forEach((value, key) => sessions.set(key, value));
        messages.clear(); beforeMessages.forEach((value, key) => messages.set(key, value));
        throw error;
      }
    }),
  };
  return { sessions, messages, attachments, state, db, reconcile: vi.fn(async () => undefined), imageSnapshots: vi.fn(async () => []), keep: vi.fn(), languageConfig: vi.fn(), provider: vi.fn(), generation: vi.fn(), imageModels: vi.fn(async () => ({ models: [] })), rateLimit: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()) };
});
vi.mock('../src/utils/prisma', () => ({ prisma: fixture.db }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../src/utils/databaseRetry', () => ({ withDatabaseRetry: async (_label: string, action: () => Promise<unknown>) => action() }));
vi.mock('../src/services/agent/runtime', () => ({ AGENT_LEASE_MS: 30_000, reconcileAgentTurns: fixture.reconcile, cancelAgentMessage: vi.fn() }));
vi.mock('../src/services/agent/image-tool', () => ({ readAgentImageSnapshots: fixture.imageSnapshots, keepAgentImages: fixture.keep }));
vi.mock('../src/services/languageModelConfig', () => ({ loadLanguageModelConfig: fixture.languageConfig, languageModelLabel: vi.fn(), resolveLanguageModel: vi.fn() }));
vi.mock('../src/services/imageModelCatalog', () => ({ loadImageToolModels: fixture.imageModels }));
vi.mock('../src/services/agent/provider-stream', () => ({ streamLanguageChat: fixture.provider }));
vi.mock('../src/services/generation', () => ({ generateImage: fixture.generation }));
vi.mock('../src/services/agent/turn-service', () => ({ prepareAgentTurn: vi.fn(), runAgentTurn: vi.fn() }));
vi.mock('../src/services/agent/session-events', () => ({ openAgentSessionEvents: vi.fn() }));
vi.mock('../src/services/maintenance', () => ({ trackMaintenanceWork: vi.fn() }));
vi.mock('../src/middleware/rateLimits', () => ({ agentChatRateLimit: fixture.rateLimit }));
vi.mock('../src/middleware/auth', () => ({
  userAuthMiddleware: (req: Record<string, unknown>, res: express.Response, next: express.NextFunction) => {
    if (!fixture.state.authUser) { res.status(401).json({ error: '请登录' }); return; }
    req.userId = fixture.state.authUser; next();
  },
  requireUserPermission: () => (_req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!fixture.state.workspace) { res.status(403).json({ error: '权限不足' }); return; }
    next();
  },
}));

import { createAgentBranch, type CreateAgentBranchInput } from '../src/services/agent/branch-service';
import { getAgentSession, listAgentSessions } from '../src/services/agent/session-service';
import { acceptAgentTurn } from '../src/services/agent/turn-repository';
import { agentRouter } from '../src/routes/agent';

const OWNER = randomUUID();
const FOREIGN = randomUUID();
const SOURCE = randomUUID();
const ids = Array.from({ length: 6 }, () => randomUUID());
const attachmentId = randomUUID();
const date = new Date('2026-10-29T01:00:00.000Z');
const attachment = { id: attachmentId, userId: OWNER, name: '参考图.png', mimeType: 'image/png', kind: 'image', size: 123, truncated: false, storageDir: '/private/files', accessToken: '绝不外泄', createdAt: date };
const app = express();
app.use(express.json());
app.use('/api/agent', agentRouter);
app.use((error: { statusCode?: number; message: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(error.statusCode || 500).json({ error: error.message }); });
function seedMessage(index: number, patch: Record<string, unknown> = {}) {
  const row = { id: ids[index] || randomUUID(), sessionId: SOURCE, position: index * 10 + 5, role: index % 2 ? 'assistant' : 'user', content: '历史内容' + index + '𠮷', status: index === 3 ? 'failed' : 'completed', error: index === 3 ? '网络失败' : '', provider: '旧渠道', model: '旧模型', imageCount: 0, trace: '[]', attachments: index === 2 ? [attachment] : [], images: [], _count: { images: 0 }, revision: index + 4, textOffset: 0, createdAt: date, completedAt: date, updatedAt: date, requestKey: '源请求' + index, requestHash: '源指纹', leaseExpiresAt: date, cancelRequestedAt: date, ...patch };
  fixture.messages.set(row.id, row);
  return row;
}
function input(mode: CreateAgentBranchInput['mode'] = 'retry', index = 3): CreateAgentBranchInput { return { mode, sourceMessageId: ids[index], requestId: randomUUID() }; }
function sourceState() { return structuredClone({ session: fixture.sessions.get(SOURCE), messages: [...fixture.messages.values()].filter(message => message.sessionId === SOURCE), attachments: [...fixture.attachments.values()] }); }
beforeEach(() => {
  vi.clearAllMocks();
  fixture.sessions.clear(); fixture.messages.clear(); fixture.attachments.clear();
  fixture.state.failCopyAt = -1; fixture.state.copyCount = 0; fixture.state.authUser = OWNER; fixture.state.workspace = true;
  fixture.sessions.set(SOURCE, { id: SOURCE, userId: OWNER, title: '原会话', provider: '已停用语言渠道', model: '旧模型', createdAt: date, updatedAt: date });
  fixture.attachments.set(attachmentId, { ...attachment });
  for (let index = 0; index < 6; index += 1) seedMessage(index);
  fixture.languageConfig.mockRejectedValue(new Error('没有任何语言模型配置'));
  fixture.imageModels.mockResolvedValue({ models: [] });
});

describe('Agent 无损分支', () => {
  it('retry 复制本轮用户之前历史，返回原用户草稿，不修改源和附件', async () => {
    const before = sourceState();
    const result = await createAgentBranch(OWNER, SOURCE, input());
    expect(result.messages.map(message => message.content)).toEqual([fixture.messages.get(ids[0])!.content, fixture.messages.get(ids[1])!.content]);
    expect(result.session.branch).toMatchObject({ sourceSessionId: SOURCE, sourceMessageId: ids[3], mode: 'retry', draft: { content: fixture.messages.get(ids[2])!.content, attachments: [{ id: attachmentId, name: attachment.name }] } });
    expect(sourceState()).toEqual(before);
    expect(result.session.provider).toBe('已停用语言渠道');
    expect(fixture.languageConfig).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toMatch(/storageDir|accessToken|绝不外泄/);
  });

  it('edit 从目标用户之前分支，不包含目标和后续回复', async () => {
    const result = await createAgentBranch(OWNER, SOURCE, input('edit', 2));
    expect(result.messages).toHaveLength(2);
    expect(result.session.branch?.draft?.content).toBe(fixture.messages.get(ids[2])!.content);
    expect(result.messages.every(message => message.id !== ids[2])).toBe(true);
  });

  it('continue 助手包含目标而不带后续', async () => {
    const result = await createAgentBranch(OWNER, SOURCE, input('continue', 1));
    expect(result.messages).toHaveLength(2);
    expect(result.session.branch?.draft).toBeUndefined();
    expect(result.messages[1].content).toBe(fixture.messages.get(ids[1])!.content);
  });

  it('continue 用户不复制该用户而返回草稿，避免双 user', async () => {
    const result = await createAgentBranch(OWNER, SOURCE, input('continue', 2));
    expect(result.messages).toHaveLength(2);
    expect(result.session.branch?.draft?.content).toBe(fixture.messages.get(ids[2])!.content);
  });

  it('从首个 user 分支可得到空历史和草稿', async () => {
    const result = await createAgentBranch(OWNER, SOURCE, input('edit', 0));
    expect(result.messages).toEqual([]);
    expect(result.session.branch?.draft?.content).toBe(fixture.messages.get(ids[0])!.content);
  });

  it('附件以同owner多对多connect复用，不窃取源关系，不创建任何媒体或请求上游', async () => {
    const result = await createAgentBranch(OWNER, SOURCE, input('continue', 3));
    const copied = [...fixture.messages.values()].find(row => row.sessionId === result.session.id && row.role === 'user' && row.content === fixture.messages.get(ids[2])!.content)!;
    expect(copied.attachments[0].id).toBe(attachmentId);
    expect(fixture.messages.get(ids[2])!.attachments[0].id).toBe(attachmentId);
    expect(fixture.db.agentChatMessage.create.mock.calls[2][0].data.attachments.connect).toEqual([{ id: attachmentId, userId: OWNER }]);
    expect(fixture.db.chatAttachment.create).not.toHaveBeenCalled();
    expect(fixture.db.agentChatImage.create).not.toHaveBeenCalled();
    expect(fixture.db.generatedImage.create).not.toHaveBeenCalled();
    expect(fixture.generation).not.toHaveBeenCalled();
    expect(fixture.provider).not.toHaveBeenCalled();
    expect(fixture.db.agentChatMessage.update).not.toHaveBeenCalled();
    expect(fixture.db.agentChatMessage.updateMany).not.toHaveBeenCalled();
    expect(fixture.db.agentChatSession.updateMany).not.toHaveBeenCalled();
  });

  it('复制新UUID/连续position/revision=1，清除运行态和图片关联，保留安全trace证据', async () => {
    seedMessage(1, { imageCount: 1, images: [{ generationId: '不应复制' }], _count: { images: 1 }, trace: JSON.stringify({ version: 1, sources: [{ id: 'source', eventId: 'event', title: '真实来源', url: 'https://example.com/reference', observedAt: date.toISOString(), type: 'provider_search' }], sourceEvents: [], publicSummaries: [], activities: [{ eventId: 'active', phase: 'thinking', label: '思考中', observedAt: date.toISOString() }], cancel: { reason: '旧取消' } }) });
    const result = await createAgentBranch(OWNER, SOURCE, input('continue', 1));
    const copied = [...fixture.messages.values()].filter(row => row.sessionId === result.session.id).sort((a, b) => a.position - b.position);
    expect(copied.map(row => row.position)).toEqual([0, 1]);
    for (const row of copied) {
      expect(ids).not.toContain(row.id);
      expect(row.revision).toBe(1); expect(row.textOffset).toBe(row.content.length);
      expect(row.imageCount).toBe(0); expect(row.images).toEqual([]);
      expect(row.requestKey).toBeNull(); expect(row.requestHash).toBeNull();
      expect(row.leaseExpiresAt).toBeNull(); expect(row.cancelRequestedAt).toBeNull();
      expect(row.createdAt).toEqual(date); expect(row.completedAt).toEqual(date);
    }
    expect(result.session.branch?.hasSourceImages).toBe(true);
    expect(result.messages[1].sources[0].title).toBe('真实来源');
    expect(result.messages[1].activities).toEqual([]); expect(result.messages[1].cancel).toBeUndefined();
  });

  it.each(['failed', 'cancelled'])('retry 接受 %s 助手，但不自动受理', async status => {
    seedMessage(3, { status });
    expect((await createAgentBranch(OWNER, SOURCE, input())).messages).toHaveLength(2);
    expect(fixture.provider).not.toHaveBeenCalled();
  });

  it.each(['completed', 'pending', 'streaming'])('retry 拒绝 %s 助手', async status => {
    seedMessage(3, { status });
    await expect(createAgentBranch(OWNER, SOURCE, input())).rejects.toMatchObject({ statusCode: 409 });
    expect(fixture.sessions.size).toBe(1);
  });

  it('retry 拒绝非紧邻user及edit助手目标', async () => {
    seedMessage(2, { role: 'assistant' });
    await expect(createAgentBranch(OWNER, SOURCE, input())).rejects.toMatchObject({ statusCode: 409 });
    await expect(createAgentBranch(OWNER, SOURCE, input('edit', 1))).rejects.toMatchObject({ statusCode: 409 });
  });

  it('目标revision不匹配返回409', async () => {
    await expect(createAgentBranch(OWNER, SOURCE, { ...input(), expectedRevision: 999 })).rejects.toMatchObject({ statusCode: 409 });
    expect(fixture.db.agentChatSession.create).not.toHaveBeenCalled();
  });

  it.each(['pending', 'streaming'])('复制prefix中有%s时拒绝409且不自动取消源', async status => {
    seedMessage(1, { status });
    await expect(createAgentBranch(OWNER, SOURCE, input())).rejects.toMatchObject({ statusCode: 409 });
    expect(fixture.db.agentChatMessage.updateMany).not.toHaveBeenCalled();
  });

  it('同key同hash返回同一分支；源删除后仍可回读', async () => {
    const body = input();
    const first = await createAgentBranch(OWNER, SOURCE, body);
    const second = await createAgentBranch(OWNER, SOURCE, body);
    expect(second.session.id).toBe(first.session.id);
    fixture.sessions.delete(SOURCE);
    for (const [id, row] of fixture.messages) if (row.sessionId === SOURCE) fixture.messages.delete(id);
    const replay = await createAgentBranch(OWNER, SOURCE, body);
    expect(replay.session.id).toBe(first.session.id);
    expect(replay.session.branch?.draft?.attachments[0].id).toBe(attachmentId);
    expect(fixture.db.agentChatSession.create).toHaveBeenCalledTimes(1);
  });

  it('锁内发现已有幂等分支时直接回读，不重新复制', async () => {
    const body = input();
    const first = await createAgentBranch(OWNER, SOURCE, body);
    fixture.db.agentChatSession.findUnique.mockResolvedValueOnce(null);
    expect((await createAgentBranch(OWNER, SOURCE, body)).session.id).toBe(first.session.id);
    expect(fixture.db.agentChatSession.create).toHaveBeenCalledTimes(1);
  });

  it('唯一索引并发冲突回读同hash赢家，事务不残留消息', async () => {
    const body = input();
    const first = await createAgentBranch(OWNER, SOURCE, body);
    fixture.db.agentChatSession.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    const count = fixture.messages.size;
    const replay = await createAgentBranch(OWNER, SOURCE, body);
    expect(replay.session.id).toBe(first.session.id);
    expect(fixture.messages.size).toBe(count);
    expect(fixture.sessions.size).toBe(2);
  });

  it('无绘图目录且语言配置失效时依然能分支', async () => {
    fixture.imageModels.mockRejectedValueOnce(new Error('生图目录未配置'));
    const result = await createAgentBranch(OWNER, SOURCE, input());
    expect(result.imageModels).toEqual([]);
    expect(result.session.branch?.draft).toBeDefined();
    expect(fixture.languageConfig).not.toHaveBeenCalled();
  });

  it.each(['mode', 'sourceMessageId', 'expectedRevision', 'sourceSessionId'])('同owner全局key变更%s返回409', async field => {
    const body = input();
    await createAgentBranch(OWNER, SOURCE, body);
    const changed = { ...body, ...(field === 'mode' ? { mode: 'edit' as const } : field === 'sourceMessageId' ? { sourceMessageId: ids[1] } : field === 'expectedRevision' ? { expectedRevision: 7 } : {}) };
    await expect(createAgentBranch(OWNER, field === 'sourceSessionId' ? randomUUID() : SOURCE, changed)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('foreign owner获取源返回404，owner幂等key不可被其它owner重放', async () => {
    const body = input();
    await createAgentBranch(OWNER, SOURCE, body);
    await expect(createAgentBranch(FOREIGN, SOURCE, body)).rejects.toMatchObject({ statusCode: 404 });
    const sourceLookups = fixture.db.agentChatSession.findFirst.mock.calls.filter(([args]) => args.where.id === SOURCE);
    expect(sourceLookups.at(-1)?.[0].where.userId).toBe(FOREIGN);
  });

  it('目标不属于该session返回404', async () => {
    fixture.messages.get(ids[3])!.sessionId = randomUUID();
    await expect(createAgentBranch(OWNER, SOURCE, input())).rejects.toMatchObject({ statusCode: 404 });
  });

  it.each([false, true])('拒绝prefix或draft跨owner附件，不创建或移动关系：draft=%s', async draft => {
    fixture.attachments.get(attachmentId)!.userId = FOREIGN;
    await expect(createAgentBranch(OWNER, SOURCE, input(draft ? 'retry' : 'continue', 3))).rejects.toMatchObject({ statusCode: 404 });
    expect(fixture.db.agentChatMessage.create).not.toHaveBeenCalled();
    expect(fixture.messages.get(ids[2])!.attachments[0].id).toBe(attachmentId);
  });

  it('复制中途失败时会话和全部新消息事务回滚，源不变', async () => {
    const before = sourceState();
    fixture.state.failCopyAt = 1;
    await expect(createAgentBranch(OWNER, SOURCE, input())).rejects.toThrow('事务复制失败');
    expect(sourceState()).toEqual(before);
    expect(fixture.sessions.size).toBe(1); expect(fixture.messages.size).toBe(6);
  });

  it('首次真实acceptAgentTurn受理后draft从详情和列表消失，原消息不变', async () => {
    const before = sourceState();
    const result = await createAgentBranch(OWNER, SOURCE, input());
    expect(result.session.branch?.draft).toBeDefined();
    await acceptAgentTurn({ userId: OWNER, sessionId: result.session.id, text: '修改后的用户需求', requestId: randomUUID(), attachmentIds: [attachmentId], resolved: { selection: '渠道', model: '模型' } });
    expect((await getAgentSession(OWNER, result.session.id)).session.branch?.draft).toBeUndefined();
    expect((await listAgentSessions(OWNER)).find(session => session.id === result.session.id)?.branch?.draft).toBeUndefined();
    expect(sourceState()).toEqual(before);
  });

  it('草稿附件变为其它owner或丢失时不返回草稿附件信息', async () => {
    const result = await createAgentBranch(OWNER, SOURCE, input());
    fixture.attachments.get(attachmentId)!.userId = FOREIGN;
    expect((await getAgentSession(OWNER, result.session.id)).session.branch?.draft).toBeUndefined();
  });

  it.each(['broken', 'owner', 'source', 'array', 'date', 'count'])('安全解析损坏metadata：%s', async kind => {
    const result = await createAgentBranch(OWNER, SOURCE, input());
    const row = fixture.sessions.get(result.session.id)!;
    const meta = JSON.parse(row.branchMeta);
    if (kind === 'broken') row.branchMeta = '{';
    if (kind === 'array') row.branchMeta = '[]';
    if (kind === 'owner') { meta.ownerId = FOREIGN; row.branchMeta = JSON.stringify(meta); }
    if (kind === 'source') { meta.sourceSessionId = randomUUID(); row.branchMeta = JSON.stringify(meta); }
    if (kind === 'date') { meta.createdAt = '不是日期'; row.branchMeta = JSON.stringify(meta); }
    if (kind === 'count') { meta.prefixCount = -1; row.branchMeta = JSON.stringify(meta); }
    expect((await getAgentSession(OWNER, result.session.id)).session.branch).toBeUndefined();
    expect((await listAgentSessions(OWNER)).find(session => session.id === result.session.id)?.branch).toBeUndefined();
  });

  it('超过500复制消息明确拒绝413，不截断不写库', async () => {
    fixture.messages.clear();
    let targetId = '';
    for (let index = 0; index < 503; index += 1) { const row = seedMessage(index, { status: 'completed' }); targetId = row.id; }
    await expect(createAgentBranch(OWNER, SOURCE, { ...input('continue'), sourceMessageId: targetId })).rejects.toMatchObject({ statusCode: 413 });
    expect(fixture.db.agentChatSession.create).not.toHaveBeenCalled();
  });

  it('恰好500条prefix可以复制，user草稿不占复制上限', async () => {
    fixture.messages.clear();
    let targetId = '';
    for (let index = 0; index <= 500; index += 1) { const row = seedMessage(index, { status: 'completed' }); targetId = row.id; }
    const result = await createAgentBranch(OWNER, SOURCE, { ...input('edit'), sourceMessageId: targetId });
    expect([...fixture.messages.values()].filter(row=>row.sessionId===result.session.id)).toHaveLength(500);
    expect(result.messages).toHaveLength(50);
    expect(result.olderCursor).not.toBeNull();
    expect(result.session.branch?.draft).toBeDefined();
    expect(fixture.db.$queryRaw.mock.calls[0][1]).toBe(SOURCE);
  });
});

describe('Agent branches HTTP边界', () => {
  it('POST返回201 detail且no-store，不要求语言配置', async () => {
    const res = await request(app).post(`/api/agent/sessions/${SOURCE}/branches`).send(input());
    expect(res.status).toBe(201); expect(res.body.session.branch.mode).toBe('retry');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(fixture.rateLimit).toHaveBeenCalledOnce();
  });
  it.each([{ requestId: 'bad' }, { requestId: [randomUUID()] }, { sourceMessageId: 'bad' }, { mode: 'overwrite' }, { mode: ['retry'] }, { expectedRevision: -1 }, { expectedRevision: 1.2 }, { expectedRevision: '7' }, { expectedRevision: null }])('拒绝非法body：%j', async patch => {
    const res = await request(app).post(`/api/agent/sessions/${SOURCE}/branches`).send({ ...input(), ...patch });
    expect(res.status).toBe(400); expect(fixture.db.$transaction).not.toHaveBeenCalled();
  });
  it('非法session UUID拒绝400', async () => {
    expect((await request(app).post('/api/agent/sessions/bad/branches').send(input())).status).toBe(400);
  });
  it('未登录401，无workspace权限403', async () => {
    fixture.state.authUser = '';
    expect((await request(app).post(`/api/agent/sessions/${SOURCE}/branches`).send(input())).status).toBe(401);
    fixture.state.authUser = OWNER; fixture.state.workspace = false;
    expect((await request(app).post(`/api/agent/sessions/${SOURCE}/branches`).send(input())).status).toBe(403);
    expect(fixture.db.$transaction).not.toHaveBeenCalled();
  });
});
