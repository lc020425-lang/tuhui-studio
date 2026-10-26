import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentPage } from '../src/pages/AgentPage';
import { useAgentStore } from '../src/store/agentStore';
import type { AgentChatMessage, AgentChatSession } from '../src/api/agent';

const initialState = useAgentStore.getState();
const session: AgentChatSession = { id: 's1', title: '商品拍摄方案', provider: 'fixture', model: 'chat', createdAt: '2026-10-25', updatedAt: '2026-10-25', messageCount: 2, lastMessagePreview: '图片已生成' };
const assistant: AgentChatMessage = { id: 'm2', role: 'assistant', content: '已经整理好图片。', status: 'completed', error: '', images: [
  { id: 'i1', position: 1, status: 'completed', prompt: '白底杯子', imageUrl: '/image.png', thumbnailUrl: '/thumb.png', error: '', generationId: 'g1' },
  { id: 'i2', position: 2, status: 'running', prompt: '场景杯子', imageUrl: null, thumbnailUrl: null, error: '', generationId: 'g2' },
], imageCount: 2, provider: 'fixture', model: 'chat', createdAt: '2026-10-25', completedAt: '2026-10-25' };
function viewport(wide = true) { vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query.includes('min-width') ? wide : true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }))); }
function mount(existing = false) { return render(<MemoryRouter initialEntries={[existing ? '/agent?session=s1' : '/agent']}><AgentPage /></MemoryRouter>); }
beforeEach(() => {
  viewport();
  useAgentStore.setState({ ...initialState, sessions: [session], sessionsLoaded: true, models: [{ value: 'fixture', label: '测试模型', provider: 'fixture', model: 'chat' }], modelsLoaded: true, selectedModel: 'fixture', defaultModel: 'fixture',
    loadModels: vi.fn().mockResolvedValue(undefined), loadSessions: vi.fn().mockResolvedValue(undefined), openSession: vi.fn().mockResolvedValue(undefined),
    observeSession: vi.fn(() => () => {}), detach: vi.fn(), renameSession: vi.fn().mockResolvedValue(undefined), removeSession: vi.fn().mockResolvedValue(undefined),
    send: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(undefined), selectModel: vi.fn().mockResolvedValue(undefined),
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); useAgentStore.setState(initialState); });

describe('assistant conversation workspace', () => {
  it('opens model controls from settings and locks them during a turn', () => {
    const chooseImage = vi.fn();
    useAgentStore.setState({ imageModels: [{ provider: 'image-channel', model: 'image-model', label: '图片模型 · 图片渠道' }], defaultImageModel: { provider: 'image-channel', model: 'image-model', label: '图片模型 · 图片渠道' }, selectedImageModel: '', selectImageModel: chooseImage });
    mount();
    expect(screen.queryByRole('combobox', { name: '语言模型' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '模型设置' }));
    const language = screen.getByRole('combobox', { name: '语言模型' });
    const image = screen.getByRole('combobox', { name: '生图模型' });
    expect(language).toHaveValue('fixture');
    expect(within(image).getByRole('option', { name: '管理员推荐 · 图片模型 · 图片渠道' })).toBeInTheDocument();
    fireEvent.change(image, { target: { value: '["image-channel","image-model"]' } });
    expect(chooseImage).toHaveBeenCalledWith('["image-channel","image-model"]');
    act(() => useAgentStore.setState({ streamingMessageId: 'turn' }));
    expect(language).toBeDisabled();
    expect(image).toBeDisabled();
  });

  it('restores administrator recommendations and dismisses settings without keeping controls in the composer', () => {
    const selectImage = vi.fn();
    useAgentStore.setState({ models: [
      { value: 'fixture', label: '推荐对话模型', provider: 'fixture', model: 'chat' },
      { value: 'alternate', label: '其他对话模型', provider: 'other', model: 'other-chat' },
    ], defaultModel: 'fixture', selectedModel: 'alternate', selectedImageModel: '["image-channel","image-model"]', selectImageModel: selectImage });
    mount();
    fireEvent.click(screen.getByRole('button', { name: '模型设置' }));
    fireEvent.click(screen.getByRole('button', { name: '恢复管理员推荐' }));
    expect(useAgentStore.getState().selectModel).toHaveBeenCalledWith('fixture');
    expect(selectImage).toHaveBeenCalledWith('');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '模型设置' })).not.toBeInTheDocument();
    expect(document.querySelector('.agent-composer select')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '模型设置' }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog', { name: '模型设置' })).not.toBeInTheDocument();
  });

  it('keeps conversations collapsed until the user opens the left drawer', async () => {
    mount();
    const trigger = screen.getByRole('button', { name: '我的对话', exact: true });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('商品拍摄方案')).not.toBeInTheDocument();
    fireEvent.click(trigger);
    const drawer = screen.getByRole('dialog', { name: '我的对话' });
    expect(within(drawer).getByRole('button', { name: /商品拍摄方案 图片已生成/ })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '我的对话' })).not.toBeInTheDocument();
  });

  it('opens generated images in a collapsible right panel without duplicating them in messages', async () => {
    useAgentStore.setState({ session, activeSessionId: session.id, messages: [assistant] });
    mount(true);
    const panel = await screen.findByRole('complementary', { name: '文件空间' });
    expect(within(panel).getByRole('link', { name: '下载第 1 张图片' })).toHaveAttribute('href', '/image.png');
    expect(within(panel).getByRole('status', { name: '生成中' })).toBeInTheDocument();
    expect(document.querySelector('.agent-thread .agent-images')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '收起文件空间' }));
    expect(screen.queryByRole('complementary', { name: '文件空间' })).not.toBeInTheDocument();
    act(() => useAgentStore.setState({ messages: [{ ...assistant, content: '新进度' }] }));
    expect(screen.getByRole('button', { name: '文件空间', exact: true })).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button', { name: '2 项内容已收进文件空间' }));
    expect(screen.getByRole('complementary', { name: '文件空间' })).toBeInTheDocument();
  });

  it('uses a right drawer on phones and preserves it when the image viewer closes', async () => {
    viewport(false);
    useAgentStore.setState({ session, activeSessionId: session.id, messages: [assistant] });
    mount(true);
    expect(screen.queryByRole('dialog', { name: '文件空间' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '文件空间', exact: true }));
    const panel = screen.getByRole('dialog', { name: '文件空间' });
    fireEvent.click(within(panel).getByRole('button', { name: '查看第 1 张图大图' }));
    expect(screen.getByRole('dialog', { name: '查看大图' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '查看大图' })).not.toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: '文件空间' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '文件空间' })).not.toBeInTheDocument();
  });

  it('opens an existing session from the drawer and clears resource panels for a new chat', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: '我的对话', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: /商品拍摄方案 图片已生成/ }));
    await waitFor(() => expect(useAgentStore.getState().openSession).toHaveBeenLastCalledWith('s1'));
    expect(screen.queryByRole('dialog', { name: '我的对话' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '文件空间', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '新对话', exact: true }));
    await waitFor(() => expect(useAgentStore.getState().openSession).toHaveBeenLastCalledWith(null));
    expect(screen.getByRole('button', { name: '文件空间', exact: true })).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps sending, example prompts and stopping connected to the existing store', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: '白底产品图' }));
    const input = screen.getByRole('textbox', { name: '给 AI 助手的消息' });
    expect(input).toHaveValue('帮我出一张白底产品图，主体是陶瓷杯');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(useAgentStore.getState().send).toHaveBeenCalledWith('帮我出一张白底产品图，主体是陶瓷杯', expect.any(Function), [], expect.any(Function)));
    act(() => useAgentStore.setState({ streamingMessageId: 'm2' }));
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    expect(useAgentStore.getState().stop).toHaveBeenCalledOnce();
  });

  it('renders file links in the file space and keeps failed generation feedback visible', async () => {
    useAgentStore.setState({ session, activeSessionId: session.id, messages: [{ ...assistant, content: '[方案文件](/files/brief.pdf)', images: [{ ...assistant.images[1], status: 'failed', error: '生成服务暂不可用' }] }] });
    mount(true);
    const panel = await screen.findByRole('complementary', { name: '文件空间' });
    expect(within(panel).getByRole('link', { name: '方案文件' })).toHaveAttribute('href', '/files/brief.pdf');
    expect(within(panel).getByText('生成服务暂不可用')).toBeInTheDocument();
  });
});
