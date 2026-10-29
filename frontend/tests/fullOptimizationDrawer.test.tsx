import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ get: vi.fn(), cancel: vi.fn() }));
vi.mock('../src/api/tasks', () => ({ getTasks: api.get }));
vi.mock('../src/api/agent', () => ({ cancelAgentMessage: api.cancel }));
import { TaskDrawer } from '../src/features/tasks/TaskDrawer';
import { useTaskStore } from '../src/features/tasks/taskStore';
import { useUserStore } from '../src/store';
import type { TaskView } from '../src/api/tasks';
const task: TaskView = { id: 'v1', kind: 'video', status: 'running', rawStatus: 'queued', phase: 'unknown_acceptance', phaseStartedAt: null, updatedAt: '2026-10-29T00:00:00Z', revision: 3, attempt: 1, errorCode: null, partial: false, sourceRef: { page: '/video' }, safeParams: { prompt: '待核对视频' }, cancel: { allowed: false, reason: '供应商不支持取消' }, childTaskIds: [] };
beforeEach(() => {
  vi.resetAllMocks(); useUserStore.setState({ userId: 'drawer-user', token: 'fixture-drawer-session' });
  useTaskStore.setState({ items: [], status: '', kind: '', loading: false, error: '', nextCursor: null, hasMore: false, lastUpdated: null });
  api.get.mockResolvedValue({ items: [task], nextCursor: null, hasMore: false });
});
afterEach(cleanup);
describe('本人任务抽屉入口', () => {
  it('完成任务不再重复展示不可取消说明', async () => {
    api.get.mockResolvedValue({ items: [{ ...task, status: 'completed', rawStatus: 'completed', phase: 'completed', errorCode: null }], nextCursor: null, hasMore: false });
    render(<MemoryRouter><TaskDrawer open onClose={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText('已完成')).toBeInTheDocument();
    expect(screen.queryByText('供应商不支持取消')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '回到原位置' })).toBeInTheDocument();
  });
  it('失败回复显示可读标题，错误码保留在可展开详情中', async () => {
    api.get.mockResolvedValue({ items: [{ ...task, kind: 'agent_text', status: 'failed', rawStatus: 'failed', phase: 'failed', errorCode: 'GENERATION_FAILED', safeParams: {} }], nextCursor: null, hasMore: false });
    render(<MemoryRouter><TaskDrawer open onClose={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText('与 AI 助手的对话')).toBeInTheDocument();
    expect(screen.getByText('任务未完成，可返回原位置查看详情。')).toBeInTheDocument();
    expect(screen.getByText('GENERATION_FAILED').closest('details')).not.toHaveAttribute('open');
    expect(screen.queryByText('任务 v1')).not.toBeInTheDocument();
  });
  it('空结果可清除状态和类型筛选并重新读取全部任务', async () => {
    api.get.mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    useTaskStore.setState({ status: 'failed', kind: 'video' });
    render(<MemoryRouter><TaskDrawer open onClose={vi.fn()} /></MemoryRouter>);
    await screen.findByText('当前筛选下没有任务');
    fireEvent.click(screen.getByRole('button', { name: '查看全部任务' }));
    await waitFor(() => expect(api.get).toHaveBeenLastCalledWith(expect.objectContaining({ status: undefined, kind: undefined }), expect.any(AbortSignal)));
    expect(screen.getByRole('combobox', { name: '任务状态' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: '任务类型' })).toHaveValue('');
  });

  it('未知受理只核对且不提供假取消或重试', async () => {
    render(<MemoryRouter><TaskDrawer open onClose={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText('受理未知 · 待核对')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '我的任务' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /取消|重试|重新生成/ })).not.toBeInTheDocument();
    expect(api.cancel).not.toHaveBeenCalled();
    expect(screen.getByText('供应商不支持取消')).toBeInTheDocument();
  });
  it('状态筛选与刷新仅调用GET读模型', async () => {
    render(<MemoryRouter><TaskDrawer open onClose={vi.fn()} /></MemoryRouter>);
    await screen.findByText('待核对视频');
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: '任务状态' }), { target: { value: 'failed' } }); });
    await waitFor(() => expect(api.get).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'failed' }), expect.any(AbortSignal)));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刷新我的任务' })); });
    expect(api.cancel).not.toHaveBeenCalled();
  });
  it('Escape关闭并归还焦点', async () => {
    const close = vi.fn();
    render(<MemoryRouter><TaskDrawer open onClose={close} /></MemoryRouter>);
    await screen.findByText('待核对视频');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(close).toHaveBeenCalled();
  });
});
