import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentChatMessage, AgentChatSessionDetail } from '../src/api/agent';
const api = vi.hoisted(() => ({ detail: vi.fn(), branch: vi.fn(), stream: vi.fn(), models: vi.fn(), sessions: vi.fn(), create: vi.fn(), update: vi.fn(), cancel: vi.fn(), remove: vi.fn() }));
vi.mock('../src/api/agent', () => ({ getAgentSession: api.detail, createAgentBranch: api.branch, streamAgentMessage: api.stream, getAgentModels: api.models, getAgentSessions: api.sessions, createAgentSession: api.create, updateAgentSession: api.update, cancelAgentMessage: api.cancel, deleteAgentSession: api.remove }));
vi.mock('../src/store/agentTurnController', () => ({ connectAgentSession: vi.fn(() => () => {}), detachAgentMessageTransports: vi.fn(), startAgentMessageTransport: vi.fn(() => new AbortController()), finishAgentMessageTransport: vi.fn() }));
import { useAgentStore } from '../src/store/agentStore';
import { useUserStore } from '../src/store';
const initial = useAgentStore.getState();
const sourceId = '10000000-0000-4000-8000-000000000001';
const branchId = '10000000-0000-4000-8000-000000000002';
const attachment = { id: '30000000-0000-4000-8000-000000000001', name: '原参考.txt', mimeType: 'text/plain', kind: 'document' as const, size: 123, truncated: false };
const user: AgentChatMessage = { id: '20000000-0000-4000-8000-000000000001', role: 'user', content: '原请求', attachments: [attachment], status: 'completed', error: '', images: [], imageCount: 0, provider: '', model: '', revision: 1, createdAt: '2026-10-29T00:00:00Z', completedAt: null };
const failed: AgentChatMessage = { ...user, id: '20000000-0000-4000-8000-000000000002', role: 'assistant', content: '', attachments: [], status: 'failed', error: '语言连接中断，受理未知', revision: 3, images: [{ id: 'original-image', position: 1, status: 'running', prompt: '原任务', generationId: 'original-generation', imageUrl: null, thumbnailUrl: null, error: '' }], imageCount: 1 };
const source: AgentChatSessionDetail = { session: { id: sourceId, title: '原会话', provider: 'fixture', model: 'fixture', createdAt: '', updatedAt: '', messageCount: 2, lastMessagePreview: '' }, messages: [user, failed], imageModels: [] };
const branched: AgentChatSessionDetail = { session: { ...source.session, id: branchId, title: '重试分支', branch: { sourceSessionId: sourceId, sourceMessageId: failed.id, mode: 'retry', hasSourceImages: true, createdAt: '', draft: { content: user.content, attachments: [attachment] } } }, messages: [], imageModels: [] };
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function seed() { useAgentStore.setState({ session: source.session, activeSessionId: sourceId, messages: source.messages, sessions: [source.session] }); }
beforeEach(() => { vi.resetAllMocks(); useUserStore.getState().setAuth('fixture-alice', 'alice'); useAgentStore.setState(initial); seed(); api.detail.mockResolvedValue(source); api.branch.mockResolvedValue(branched); api.stream.mockResolvedValue(undefined); });
afterEach(() => { useUserStore.getState().logout(); useAgentStore.setState(initial); });

describe('直接编辑和回复分支操作', () => {
  it('只从助手回复创建分支，并带入上下文但不发送消息', async () => {
    const continuation = { ...branched, session: { ...branched.session, branch: { ...branched.session.branch!, mode: 'continue' as const, draft: undefined } }, messages: source.messages };
    api.branch.mockResolvedValue(continuation);
    const navigate = vi.fn();
    expect(await useAgentStore.getState().applyMessageAction(failed.id, 'continue', undefined, navigate)).toBe(branchId);
    expect(api.branch).toHaveBeenCalledWith(sourceId, expect.objectContaining({ mode: 'continue', sourceMessageId: failed.id }));
    expect(navigate).toHaveBeenCalledWith(branchId);
    expect(useAgentStore.getState().messages).toEqual(source.messages);
    expect(api.stream).not.toHaveBeenCalled();
  });
  it('拒绝从用户消息创建继续分支', async () => {
    await useAgentStore.getState().applyMessageAction(user.id, 'continue');
    expect(api.branch).not.toHaveBeenCalled(); expect(api.stream).not.toHaveBeenCalled();
    expect(useAgentStore.getState().activeSessionId).toBe(sourceId);
  });
  it('编辑提交一次修改后的消息和原附件，源输入草稿保持不变', async () => {
    useAgentStore.getState().setDraft(sourceId, { content: '原输入框草稿', attachments: [attachment] });
    api.detail.mockImplementation(async (id: string) => id === branchId ? branched : source);
    const pending = deferred<void>(); api.stream.mockReturnValue(pending.promise);
    const edit = { content: '编辑后的请求', attachments: [attachment] };
    expect(await useAgentStore.getState().applyMessageAction(user.id, 'edit', edit)).toBe(branchId);
    expect(api.stream).toHaveBeenCalledTimes(1);
    expect(api.stream.mock.calls[0][1]).toMatchObject({ content: edit.content, attachmentIds: [attachment.id] });
    expect(useAgentStore.getState().drafts[sourceId]).toEqual({ content: '原输入框草稿', attachments: [attachment] });
    expect(useAgentStore.getState().drafts[branchId].content).toBe(edit.content);
    api.stream.mock.calls[0][2].onStart({ messageId: 'new-assistant', userMessageId: 'new-user' });
    expect(useAgentStore.getState().drafts[branchId]).toMatchObject({ content: '', attachments: [] });
    pending.resolve(); await Promise.resolve();
  });
  it('创建失败不发送，保持可重试并复用幂等标识', async () => {
    api.branch.mockRejectedValueOnce(new Error('暂时无法创建对话'));
    const edit = { content: '新请求', attachments: [] };
    expect(await useAgentStore.getState().applyMessageAction(user.id, 'edit', edit)).toBeNull();
    expect(useAgentStore.getState().recoveryAction).toBeNull();
    expect(api.stream).not.toHaveBeenCalled();
    const firstKey = api.branch.mock.calls[0][1].requestId;
    api.detail.mockImplementation(async (id: string) => id === branchId ? branched : source);
    await useAgentStore.getState().applyMessageAction(user.id, 'edit', edit);
    expect(api.branch.mock.calls[1][1].requestId).toBe(firstKey);
    expect(api.stream).toHaveBeenCalledTimes(1);
  });
  it('成功分支后再次从原回复分支使用新标识，避免跳回旧分支', async () => {
    await useAgentStore.getState().applyMessageAction(failed.id, 'continue');
    const firstKey = api.branch.mock.calls[0][1].requestId;
    seed();
    await useAgentStore.getState().applyMessageAction(failed.id, 'continue');
    expect(api.branch.mock.calls[1][1].requestId).not.toBe(firstKey);
  });
  it('双击发送不会重复创建或提交，账号切换后不自动发送', async () => {
    const creation = deferred<AgentChatSessionDetail>(); api.branch.mockReturnValue(creation.promise);
    const edit = { content: '修改', attachments: [] };
    const operation = useAgentStore.getState().applyMessageAction(user.id, 'edit', edit);
    await vi.waitFor(() => expect(api.branch).toHaveBeenCalledTimes(1));
    await useAgentStore.getState().applyMessageAction(user.id, 'edit', edit);
    expect(api.branch).toHaveBeenCalledTimes(1);
    useUserStore.getState().setAuth('fixture-bob', 'bob');
    creation.resolve(branched); await operation;
    expect(api.stream).not.toHaveBeenCalled(); expect(useAgentStore.getState().activeSessionId).toBeNull();
  });
});

describe('Agent 无损分支状态机', () => {
  it('只读核对与取消不写入、不调用模型', async () => {
    await useAgentStore.getState().prepareRecovery(failed.id, 'retry');
    expect(api.detail).toHaveBeenCalledWith(sourceId);
    expect(useAgentStore.getState().recoveryAction).toMatchObject({ phase: 'confirm', expectedRevision: 3 });
    useAgentStore.getState().closeRecovery();
    expect(useAgentStore.getState().recoveryAction).toBeNull();
    expect(api.branch).not.toHaveBeenCalled(); expect(api.stream).not.toHaveBeenCalled(); expect(api.cancel).not.toHaveBeenCalled(); expect(api.remove).not.toHaveBeenCalled();
  });
  it.each(['active', 'completed', 'missing', 'offline'])('核对发现 %s 时不创建分支', async kind => {
    if (kind === 'offline') api.detail.mockRejectedValue(new Error('读取失败'));
    else api.detail.mockResolvedValue({ ...source, messages: kind === 'missing' ? [user] : [user, { ...failed, revision: 4, status: kind === 'active' ? 'streaming' : 'completed' }] });
    await useAgentStore.getState().prepareRecovery(failed.id, 'retry');
    expect(useAgentStore.getState().recoveryAction).toBeNull(); expect(useAgentStore.getState().error).not.toBe('');
    await useAgentStore.getState().confirmRecovery(); expect(api.branch).not.toHaveBeenCalled();
    if (kind === 'completed') expect(useAgentStore.getState().messages.find(message => message.id === failed.id)?.status).toBe('completed');
  });
  it('创建成功切换新会话，保留原列表与附件草稿，不复制图片任务或自动生成', async () => {
    await useAgentStore.getState().prepareRecovery(failed.id, 'retry');
    const requestId = useAgentStore.getState().recoveryAction!.requestId;
    expect(await useAgentStore.getState().confirmRecovery()).toBe(branchId);
    expect(api.branch).toHaveBeenCalledWith(sourceId, { sourceMessageId: failed.id, mode: 'retry', expectedRevision: 3, requestId });
    expect(api.stream).not.toHaveBeenCalled();
    expect(useAgentStore.getState()).toMatchObject({ activeSessionId: branchId, messages: [], drafts: { [branchId]: { content: '原请求', attachments: [attachment], retry: true } } });
    expect(useAgentStore.getState().sessions.map(item => item.id)).toEqual([branchId, sourceId]);
    await useAgentStore.getState().openSession(sourceId);
    expect(useAgentStore.getState().messages).toHaveLength(source.messages.length); expect(useAgentStore.getState().messages).toMatchObject(source.messages);
    expect(api.remove).not.toHaveBeenCalled(); expect(api.cancel).not.toHaveBeenCalled();
  });
  it('预检与创建的快速连点只发起一次对应请求', async () => {
    const detail = deferred<AgentChatSessionDetail>(); api.detail.mockReturnValue(detail.promise);
    const first = useAgentStore.getState().prepareRecovery(failed.id, 'retry');
    await useAgentStore.getState().prepareRecovery(failed.id, 'retry'); expect(api.detail).toHaveBeenCalledTimes(1);
    detail.resolve(source); await first;
    const result = deferred<AgentChatSessionDetail>(); api.branch.mockReturnValue(result.promise);
    const creating = useAgentStore.getState().confirmRecovery();
    expect(await useAgentStore.getState().confirmRecovery()).toBeNull(); expect(api.branch).toHaveBeenCalledTimes(1);
    result.resolve(branched); await creating;
  });
  it('网络失败及关闭后同操作重开复用 requestId，版本变化才更换', async () => {
    api.branch.mockRejectedValue(new Error('连接中断，创建结果未知'));
    await useAgentStore.getState().prepareRecovery(failed.id, 'retry');
    await useAgentStore.getState().confirmRecovery(); await useAgentStore.getState().confirmRecovery();
    const key = api.branch.mock.calls[0][1].requestId;
    expect(api.branch.mock.calls[1][1].requestId).toBe(key);
    useAgentStore.getState().closeRecovery(); await useAgentStore.getState().prepareRecovery(failed.id, 'retry');
    expect(useAgentStore.getState().recoveryAction?.requestId).toBe(key);
    useAgentStore.getState().closeRecovery(); api.detail.mockResolvedValue({ ...source, messages: [user, { ...failed, revision: 4 }] });
    await useAgentStore.getState().prepareRecovery(failed.id, 'retry'); expect(useAgentStore.getState().recoveryAction?.requestId).not.toBe(key);
  });
  it('409 保持对话框并要求重新只读核对，不盲目重建', async () => {
    await useAgentStore.getState().prepareRecovery(failed.id, 'retry');
    api.branch.mockRejectedValue({ response: { status: 409 } });
    await useAgentStore.getState().confirmRecovery();
    expect(useAgentStore.getState().recoveryAction).toMatchObject({ phase: 'confirm', needsRecheck: true });
    await useAgentStore.getState().confirmRecovery(); expect(api.branch).toHaveBeenCalledTimes(1);
    api.detail.mockResolvedValue({ ...source, messages: [user, { ...failed, status: 'completed', revision: 4 }] });
    await useAgentStore.getState().prepareRecovery(failed.id, 'retry'); expect(useAgentStore.getState().recoveryAction).toBeNull();
  });
  it('刷新未发送分支恢复草稿，用户编辑与移除附件不被后续快照覆写', async () => {
    api.detail.mockResolvedValue(branched); await useAgentStore.getState().openSession(branchId);
    expect(useAgentStore.getState().drafts[branchId].attachments).toEqual([attachment]);
    useAgentStore.getState().setDraft(branchId, { content: '已编辑', attachments: [] });
    await useAgentStore.getState().openSession(branchId);
    expect(useAgentStore.getState().drafts[branchId]).toEqual({ content: '已编辑', attachments: [] });
  });
  it('用户明确发送才提交一次新请求，原附件元数据保持且首次 accepted 才消费', async () => {
    await useAgentStore.getState().prepareRecovery(failed.id, 'retry'); const branchKey = useAgentStore.getState().recoveryAction!.requestId;
    await useAgentStore.getState().confirmRecovery();
    const stream = deferred<void>(); api.stream.mockReturnValue(stream.promise); api.detail.mockResolvedValue(branched);
    const accepted = vi.fn(); const send = useAgentStore.getState().send('编辑后的请求', undefined, [attachment], accepted);
    expect(api.stream).toHaveBeenCalledTimes(1); expect(accepted).not.toHaveBeenCalled();
    const [, payload, handlers] = api.stream.mock.calls[0];
    expect(payload).toMatchObject({ content: '编辑后的请求', attachmentIds: [attachment.id] }); expect(payload.requestId).not.toBe(branchKey);
    handlers.onStart({ messageId: 'new-assistant', userMessageId: 'new-user' }); handlers.onStart({ messageId: 'new-assistant', userMessageId: 'new-user' });
    expect(accepted).toHaveBeenCalledTimes(1); stream.resolve(); await send;
  });
  it.each(['checking', 'creating'])('账户切换同步清空恢复状态并丢弃 %s 的迟到结果', async phase => {
    const response = deferred<AgentChatSessionDetail>();
    if (phase === 'checking') api.detail.mockReturnValue(response.promise);
    else { await useAgentStore.getState().prepareRecovery(failed.id, 'retry'); api.branch.mockReturnValue(response.promise); }
    const operation = phase === 'checking' ? useAgentStore.getState().prepareRecovery(failed.id, 'retry') : useAgentStore.getState().confirmRecovery();
    useUserStore.getState().setAuth('fixture-bob', 'bob');
    expect(useAgentStore.getState()).toMatchObject({ recoveryAction: null, drafts: {}, branchRequests: {}, messages: [] });
    response.resolve(phase === 'checking' ? source : branched); await operation;
    expect(useAgentStore.getState().activeSessionId).toBeNull(); expect(useAgentStore.getState().drafts).toEqual({});
  });
  it('确认前推送已完成或修订推进时必须重新核对，不提交旧错误重试', async () => {
    await useAgentStore.getState().prepareRecovery(failed.id, 'retry');
    useAgentStore.setState({ messages: [user, { ...failed, status: 'completed', revision: 4 }] });
    await useAgentStore.getState().confirmRecovery();
    expect(api.branch).not.toHaveBeenCalled(); expect(useAgentStore.getState().recoveryAction?.needsRecheck).toBe(true);
  });
  it('预检旧快照不能覆盖期间推送的完成结果或允许旧错误重试', async () => {
    const response = deferred<AgentChatSessionDetail>(); api.detail.mockReturnValue(response.promise);
    const checking = useAgentStore.getState().prepareRecovery(failed.id, 'retry');
    useAgentStore.setState({ messages: [user, { ...failed, status: 'completed', content: '新的完成结果', revision: 4 }] });
    response.resolve(source); await checking;
    expect(useAgentStore.getState().recoveryAction).toBeNull(); expect(api.branch).not.toHaveBeenCalled();
    expect(useAgentStore.getState().messages.find(message => message.id === failed.id)?.content).toBe('新的完成结果');
  });
  it('创建回应迟到时不会抢走用户随后打开的其它会话', async () => {
    await useAgentStore.getState().prepareRecovery(failed.id, 'retry');
    const response = deferred<AgentChatSessionDetail>(); api.branch.mockReturnValue(response.promise);
    const operation = useAgentStore.getState().confirmRecovery();
    api.detail.mockResolvedValue({ ...source, session: { ...source.session, id: 'other' } }); await useAgentStore.getState().openSession('other');
    response.resolve(branched); expect(await operation).toBeNull(); expect(useAgentStore.getState().activeSessionId).toBe('other');
  });
});
