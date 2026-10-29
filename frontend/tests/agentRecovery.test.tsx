import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useNavigate, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AgentChatMessage, AgentChatSessionDetail } from '../src/api/agent';
const api = vi.hoisted(() => ({ detail: vi.fn(), branch: vi.fn(), stream: vi.fn(), models: vi.fn(), sessions: vi.fn(), create: vi.fn(), update: vi.fn(), cancel: vi.fn(), remove: vi.fn() }));
vi.mock('../src/api/agent', async original => ({ ...await original<typeof import('../src/api/agent')>(), getAgentSession: api.detail, createAgentBranch: api.branch, streamAgentMessage: api.stream, getAgentModels: api.models, getAgentSessions: api.sessions, createAgentSession: api.create, updateAgentSession: api.update, cancelAgentMessage: api.cancel, deleteAgentSession: api.remove }));
vi.mock('../src/store/agentTurnController', () => ({ connectAgentSession: vi.fn(() => () => {}), detachAgentMessageTransports: vi.fn(), startAgentMessageTransport: vi.fn(() => new AbortController()), finishAgentMessageTransport: vi.fn() }));
import { AgentPage } from '../src/pages/AgentPage';
import { AgentMessageList } from '../src/components/agent/AgentMessageList';
import { AgentComposer } from '../src/components/agent/AgentComposer';
import { AttachmentQueue } from '../src/services/chatAttachments';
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
function Navigation() { const navigate = useNavigate(); const location = useLocation(); return <><button onClick={() => navigate(-1)}>测试后退</button><button onClick={() => navigate(1)}>测试前进</button><output aria-label="当前路径">{location.search}</output></>; }
function mount(id = sourceId) { return render(<MemoryRouter initialEntries={['/agent?session=' + id]}><Navigation /><AgentPage /></MemoryRouter>); }
async function openRetry() { fireEvent.click(await screen.findByRole('button', { name: '重试', exact: true })); return screen.findByRole('dialog', { name: '保留原记录并创建重试分支' }); }
beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('测试禁止真实网络')));
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query.includes('min-width') ? false : true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })));
  useUserStore.getState().setAuth('fixture-alice', 'alice'); useAgentStore.setState(initial);
  useAgentStore.setState({ session: source.session, activeSessionId: sourceId, messages: source.messages, sessions: [source.session], sessionsLoaded: true, modelsLoaded: true, models: [{ value: 'fixture', provider: 'fixture', model: 'fixture', label: '测试模型' }], selectedModel: 'fixture', loadModels: vi.fn().mockResolvedValue(undefined), loadSessions: vi.fn().mockResolvedValue(undefined) });
  api.detail.mockImplementation(async (id: string) => id === branchId ? branched : source); api.branch.mockResolvedValue(branched); api.stream.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); useUserStore.getState().logout(); useAgentStore.setState(initial); vi.unstubAllGlobals(); });

describe('Agent 消息恢复入口与确认', () => {
  it('空失败回复仍常显重试/分支，用户常显编辑；已完成不显示重试', () => {
    const recover = vi.fn(); const view = render(<AgentMessageList messages={[user, failed]} loading={false} modelsMissing={false} onOpenFiles={vi.fn()} onRecover={recover} />);
    expect(screen.getByText('（没有文字回复）')).toBeInTheDocument();
    expect(screen.getByText(failed.error)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '编辑消息' })); expect(recover).toHaveBeenLastCalledWith(user.id, 'edit');
    fireEvent.click(screen.getByRole('button', { name: '重试', exact: true })); expect(recover).toHaveBeenLastCalledWith(failed.id, 'retry');
    expect(screen.getAllByRole('button', { name: '从此处分支' })).toHaveLength(1);
    expect(within(screen.getByLabelText('用户消息操作')).queryByRole('button', { name: '从此处分支' })).not.toBeInTheDocument();
    view.rerender(<AgentMessageList messages={[{ ...failed, status: 'completed' }]} loading={false} modelsMissing={false} onOpenFiles={vi.fn()} onRecover={recover} />);
    expect(screen.queryByRole('button', { name: '重试', exact: true })).not.toBeInTheDocument(); expect(screen.getByRole('button', { name: '从此处分支' })).toBeEnabled();
  });
  it.each(['streaming', 'pending'] as const)('%s 本轮无恢复按钮，历史消息按钮禁用', status => {
    render(<AgentMessageList messages={[user, { ...failed, status }]} loading={false} modelsMissing={false} onOpenFiles={vi.fn()} onRecover={vi.fn()} />);
    expect(screen.queryByRole('button', { name: '重试', exact: true })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑消息' })).toBeDisabled(); expect(screen.queryByRole('button', { name: '从此处分支' })).not.toBeInTheDocument();
  });
  it('预检结束才弹确认，未知受理/计费/原图片警示清楚，取消零写入', async () => {
    mount(); await waitFor(() => expect(api.detail).toHaveBeenCalledTimes(1));
    const checking = deferred<AgentChatSessionDetail>(); api.detail.mockReturnValueOnce(checking.promise);
    fireEvent.click(screen.getByRole('button', { name: '重试', exact: true }));
    expect(screen.queryByRole('dialog', { name: /创建重试分支/ })).not.toBeInTheDocument();
    expect(screen.getByText('正在核对原会话状态，尚未创建分支…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑消息' })).toBeDisabled();
    await act(async () => checking.resolve(source));
    const dialog = await screen.findByRole('dialog', { name: '保留原记录并创建重试分支' });
    expect(within(dialog).getByText(/原请求可能已经受理，重新发送可能重复调用\/计费；已提交的图片继续在原会话完成/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(api.branch).not.toHaveBeenCalled(); expect(api.stream).not.toHaveBeenCalled(); expect(api.remove).not.toHaveBeenCalled();
  });
  it('原位置编辑，取消零写入，不弹创建分支确认框', async () => {
    mount(); const composer = screen.getByRole('textbox', { name: '给 AI 助手的消息' });
    fireEvent.change(composer, { target: { value: '另一个未发送草稿' } });
    fireEvent.click(await screen.findByRole('button', { name: '编辑消息' }));
    const editor = screen.getByRole('form', { name: '编辑消息' });
    expect(within(editor).getByRole('textbox', { name: '编辑消息内容' })).toHaveValue(user.content);
    expect(screen.queryByRole('dialog', { name: /分支/ })).not.toBeInTheDocument();
    fireEvent.change(within(editor).getByRole('textbox'), { target: { value: '修改但未发送' } });
    fireEvent.click(within(editor).getByRole('button', { name: '取消编辑' }));
    expect(screen.queryByRole('form', { name: '编辑消息' })).not.toBeInTheDocument();
    expect(composer).toHaveValue('另一个未发送草稿');
    expect(api.branch).not.toHaveBeenCalled(); expect(api.stream).not.toHaveBeenCalled();
  });
  it('行内发送修改后的文字和保留附件，不需要第二次点击发送', async () => {
    mount(); fireEvent.click(await screen.findByRole('button', { name: '编辑消息' }));
    const editor = screen.getByRole('form', { name: '编辑消息' });
    fireEvent.change(within(editor).getByRole('textbox'), { target: { value: '新的问题' } });
    fireEvent.click(within(editor).getByRole('button', { name: '发送修改', exact: true }));
    await waitFor(() => expect(api.stream).toHaveBeenCalledTimes(1));
    expect(api.branch).toHaveBeenCalledWith(sourceId, expect.objectContaining({ mode: 'edit', sourceMessageId: user.id }));
    expect(api.stream.mock.calls[0][1]).toMatchObject({ content: '新的问题', attachmentIds: [attachment.id] });
    expect(screen.queryByRole('dialog', { name: /分支/ })).not.toBeInTheDocument();
    expect(api.remove).not.toHaveBeenCalled(); expect(api.cancel).not.toHaveBeenCalled();
  });
  it('行内编辑可移除旧附件并阻止空提交', async () => {
    mount(); fireEvent.click(await screen.findByRole('button', { name: '编辑消息' }));
    const editor = screen.getByRole('form', { name: '编辑消息' });
    fireEvent.click(within(editor).getByRole('button', { name: '移除附件 原参考.txt' }));
    fireEvent.change(within(editor).getByRole('textbox'), { target: { value: '   ' } });
    expect(within(editor).getByRole('button', { name: '发送修改', exact: true })).toBeDisabled();
    fireEvent.change(within(editor).getByRole('textbox'), { target: { value: '不用参考文件' } });
    fireEvent.click(within(editor).getByRole('button', { name: '发送修改', exact: true }));
    await waitFor(() => expect(api.stream).toHaveBeenCalledTimes(1));
    expect(api.stream.mock.calls[0][1].attachmentIds).toBeUndefined();
  });
  it('从助手回复直接分支，不弹确认、不自动调用模型', async () => {
    const continuation = { ...branched, session: { ...branched.session, branch: { ...branched.session.branch!, mode: 'continue' as const, draft: undefined } }, messages: source.messages };
    api.branch.mockResolvedValue(continuation);
    api.detail.mockImplementation(async (id: string) => id === branchId ? continuation : source);
    mount(); fireEvent.click(await screen.findByRole('button', { name: '从此处分支' }));
    await waitFor(() => expect(screen.getByLabelText('当前路径')).toHaveTextContent(branchId));
    expect(api.branch).toHaveBeenCalledWith(sourceId, expect.objectContaining({ sourceMessageId: failed.id, mode: 'continue' }));
    expect(api.stream).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: /分支/ })).not.toBeInTheDocument();
  });
  it('创建失败保留行内改稿，错误提示可读且不发送', async () => {
    api.branch.mockRejectedValue(new Error('创建对话失败，请重试'));
    mount(); fireEvent.click(await screen.findByRole('button', { name: '编辑消息' }));
    const editor = screen.getByRole('form', { name: '编辑消息' });
    fireEvent.change(within(editor).getByRole('textbox'), { target: { value: '失败也要保留的改稿' } });
    fireEvent.click(within(editor).getByRole('button', { name: '发送修改', exact: true }));
    await waitFor(() => expect(within(editor).getByRole('alert')).toHaveTextContent('创建对话失败，请重试'));
    expect(within(editor).getByRole('textbox')).toHaveValue('失败也要保留的改稿');
    expect(api.stream).not.toHaveBeenCalled();
  });
  it('新分支带入原附件无需上传，保留未发送原草稿，返回/前进不丢用户改稿', async () => {
    mount(); const input = screen.getByRole('textbox', { name: '给 AI 助手的消息' });
    fireEvent.change(input, { target: { value: '原会话未发送内容' } });
    const dialog = await openRetry(); expect(within(dialog).getByText(/当前输入框有未发送的文字或附件/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '创建重试分支' }));
    await waitFor(() => expect(screen.getByLabelText('当前路径')).toHaveTextContent(branchId));
    expect(input).toHaveValue('原请求'); expect(screen.getByText('已上传 · 不会重复上传')).toBeInTheDocument();
    expect(screen.getByText('历史图片保留在原会话，未重新提交图片任务。')).toBeInTheDocument(); expect(screen.getByText(/点击发送重试/)).toBeInTheDocument();
    expect(api.stream).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '分支已修改内容' } });
    fireEvent.click(screen.getByRole('button', { name: '返回原会话' }));
    await waitFor(() => expect(screen.getByText(failed.error)).toBeInTheDocument()); expect(input).toHaveValue('原会话未发送内容');
    expect(useAgentStore.getState().messages).toHaveLength(source.messages.length); expect(useAgentStore.getState().messages).toMatchObject(source.messages);
    fireEvent.click(screen.getByRole('button', { name: '测试后退' }));
    await waitFor(() => expect(screen.getByLabelText('当前路径')).toHaveTextContent(branchId)); expect(input).toHaveValue('分支已修改内容');
    expect(api.remove).not.toHaveBeenCalled(); expect(api.cancel).not.toHaveBeenCalled();
  });
  it('请求未接受时保留文字/附件，明确 accepted 后才消费且一次提交', async () => {
    mount(); const dialog = await openRetry(); fireEvent.click(within(dialog).getByRole('button', { name: '创建重试分支' }));
    await waitFor(() => expect(screen.getByLabelText('当前路径')).toHaveTextContent(branchId));
    const input = screen.getByRole('textbox', { name: '给 AI 助手的消息' });
    const stream = deferred<void>(); api.stream.mockReturnValue(stream.promise);
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
    expect(api.stream).toHaveBeenCalledTimes(1); expect(input).toHaveValue('原请求'); expect(screen.getByRole('button', { name: '移除保留附件 原参考.txt' })).toBeInTheDocument();
    const [, payload, handlers] = api.stream.mock.calls[0]; expect(payload.attachmentIds).toEqual([attachment.id]);
    await act(async () => { handlers.onStart({ messageId: 'new-a', userMessageId: 'new-u' }); });
    expect(input).toHaveValue(''); expect(screen.queryByRole('button', { name: '移除保留附件 原参考.txt' })).not.toBeInTheDocument();
    await act(async () => { stream.resolve(); }); expect(fetch).not.toHaveBeenCalled();
  });
  it('网络拒绝未接受时不会清掉恢复草稿或附件', async () => {
    mount(branchId); await waitFor(() => expect(screen.getByRole('textbox', { name: '给 AI 助手的消息' })).toHaveValue('原请求'));
    api.stream.mockRejectedValue(new Error('连接中断，受理未知'));
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
    await waitFor(() => expect(api.stream).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('textbox', { name: '给 AI 助手的消息' })).toHaveValue('原请求'); expect(screen.getByRole('button', { name: '移除保留附件 原参考.txt' })).toBeInTheDocument();
  });
  it('创建失败保留确认框，同动作再次确认使用同 key，连点不会重复创建', async () => {
    mount(); const dialog = await openRetry(); const response = deferred<AgentChatSessionDetail>(); api.branch.mockReturnValueOnce(response.promise);
    const button = within(dialog).getByRole('button', { name: '创建重试分支' }); fireEvent.click(button); fireEvent.click(button);
    expect(api.branch).toHaveBeenCalledTimes(1); expect(within(dialog).getByRole('button', { name: '正在创建…' })).toBeDisabled();
    await act(async () => response.reject(new Error('分支创建连接中断')));
    expect(within(dialog).getByText('分支创建连接中断')).toBeInTheDocument();
    const key = api.branch.mock.calls[0][1].requestId; fireEvent.click(within(dialog).getByRole('button', { name: '创建重试分支' }));
    await waitFor(() => expect(api.branch).toHaveBeenCalledTimes(2)); expect(api.branch.mock.calls[1][1].requestId).toBe(key);
  });
  it('刷新已存分支恢复草稿，账户切换即刻清空恢复草稿和确认框', async () => {
    mount(branchId); await waitFor(() => expect(screen.getByRole('textbox', { name: '给 AI 助手的消息' })).toHaveValue('原请求'));
    act(() => useUserStore.getState().setAuth('fixture-bob', 'bob'));
    expect(screen.getByRole('textbox', { name: '给 AI 助手的消息' })).toHaveValue(''); expect(useAgentStore.getState().drafts).toEqual({}); expect(screen.queryByText('原参考.txt')).not.toBeInTheDocument();
  });
  it('原附件与新上传队列合计四个时禁用添加，并允许移除原附件', () => {
    const request = vi.fn(); const queue = new AttachmentQueue(request, vi.fn()); const remove = vi.fn();
    render(<AgentComposer attachments={queue} recoveryAttachments={[1, 2, 3, 4].map(index => ({ ...attachment, id: String(index), name: `附件${index}` }))} onRemoveRecoveryAttachment={remove} text="" onTextChange={vi.fn()} modelsLoading={false} streaming={false} disabled={false} onSend={vi.fn()} onStop={vi.fn()} />);
    expect(screen.getByRole('button', { name: '添加图片或附件' })).toBeDisabled(); expect(screen.getByRole('button', { name: '发送消息' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '移除保留附件 附件1' })); expect(remove).toHaveBeenCalledWith('1'); expect(request).not.toHaveBeenCalled();
  });
  it('保留四附件时粘贴不会上传第五个并显示限制错误', () => {
    const request = vi.fn(); const queue = new AttachmentQueue(request, vi.fn());
    render(<AgentComposer attachments={queue} recoveryAttachments={[1, 2, 3, 4].map(index => ({ ...attachment, id: String(index) }))} text="" onTextChange={vi.fn()} modelsLoading={false} streaming={false} disabled={false} onSend={vi.fn()} onStop={vi.fn()} />);
    fireEvent.paste(screen.getByRole('textbox', { name: '给 AI 助手的消息' }), { clipboardData: { files: [new File(['原文'], '第五个.txt', { type: 'text/plain' })] } });
    expect(request).not.toHaveBeenCalled(); expect(queue.items).toHaveLength(0); expect(screen.getByRole('alert')).toHaveTextContent('每条消息最多 4 个附件');
  });
  it('重复附件ID不影响可发送判断，移除恢复附件不被快照还原', async () => {
    const send = vi.fn().mockResolvedValue(undefined); const queue = new AttachmentQueue(vi.fn(), vi.fn());
    queue.items = [{ key: 'existing-upload', file: new File(['原文'], '原参考.txt'), status: 'ready', attachment }];
    const view = render(<AgentComposer attachments={queue} recoveryAttachments={[attachment]} text="" onTextChange={vi.fn()} modelsLoading={false} streaming={false} disabled={false} onSend={send} onStop={vi.fn()} />);
    expect(screen.getByRole('button', { name: '发送消息' })).toBeEnabled(); fireEvent.click(screen.getByRole('button', { name: '发送消息' })); expect(send).toHaveBeenCalledTimes(1);
    view.unmount();
    mount(branchId); await waitFor(() => expect(screen.getByRole('textbox', { name: '给 AI 助手的消息' })).toHaveValue('原请求'));
    fireEvent.click(screen.getByRole('button', { name: '移除保留附件 原参考.txt' })); expect(useAgentStore.getState().drafts[branchId].attachments).toEqual([]);
    await act(async () => { await useAgentStore.getState().openSession(branchId); }); expect(screen.queryByRole('button', { name: '移除保留附件 原参考.txt' })).not.toBeInTheDocument();
  });
  it('320px 恢复布局使用换行和零最小宽，不依赖 hover 展示操作', () => {
    const css = readFileSync('src/styles/pages.css', 'utf8');
    expect(css).toMatch(/\.agent-message-actions \{[^}]*min-width: 0;[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.agent-branch-banner \{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.agent-recovery-dialog-actions \{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.agent-message-actions button:focus-visible/);
    expect(css).not.toMatch(/\.agent-message-actions[^{}]*\{[^}]*opacity: 0/);
  });
});
