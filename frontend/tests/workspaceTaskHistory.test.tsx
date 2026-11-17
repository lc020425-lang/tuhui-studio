import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspacePage } from '../src/pages/WorkspacePage';
import { getUserScopedStorageKey, useGenerateStore, useUserStore } from '../src/store';
vi.mock('../src/pages/ConversationImagePage', () => ({ ConversationImagePage: () => <div>对话创作区</div> }));
vi.mock('../src/pages/ProductImagePage', () => ({ ProductImagePage: () => <div>商品创作区</div> }));
beforeEach(() => {
  localStorage.clear();
  useUserStore.getState().setAuth('workspace-history-test', 'designer');
  useUserStore.getState().applyProfile('workspace-history-test', { id: 'history-user', username: 'designer', permissions: { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true } });
  useGenerateStore.getState().createTask('春季杯子');
  useGenerateStore.getState().createTask('夏季水壶');
});
afterEach(() => { cleanup(); useUserStore.getState().logout(); localStorage.clear(); vi.restoreAllMocks(); });

describe('workspace-owned recent tasks', () => {
  it('opens recent tasks inside the module and restores the selected task', async () => {
    const first = useGenerateStore.getState().tasks.find(task => task.name === '春季杯子')!;
    render(<WorkspacePage />);
    expect(screen.getByText('商品创作区')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '最近任务' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '最近任务', exact: true }));
    expect(screen.getByRole('dialog', { name: '最近任务' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /春季杯子 草稿/ }));
    expect(useGenerateStore.getState().activeTaskId).toBe(first.id);
    expect(screen.queryByRole('dialog', { name: '最近任务' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '对话生图', exact: true }));
    await screen.findByText('对话创作区');
    fireEvent.click(screen.getByRole('button', { name: '最近任务', exact: true }));
    expect(screen.getByRole('button', { name: /春季杯子 草稿/ })).toHaveAttribute('aria-current', 'page');
  });
  it('retains task creation and deletion, guarding active generation', async () => {
    const first = useGenerateStore.getState().tasks.find(task => task.name === '春季杯子')!;
    useGenerateStore.getState().setTaskStatus(first.id, 'generating');
    render(<WorkspacePage />);
    const count = useGenerateStore.getState().tasks.length;
    fireEvent.click(screen.getByRole('button', { name: '新建商品出图任务' }));
    expect(useGenerateStore.getState().tasks).toHaveLength(count + 1);
    fireEvent.click(screen.getByRole('button', { name: '最近任务', exact: true }));
    expect(screen.getByRole('button', { name: '删除 春季杯子' })).toBeDisabled();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: '删除 夏季水壶' }));
    await waitFor(() => expect(useGenerateStore.getState().tasks.some(task => task.name === '夏季水壶')).toBe(false));
  });
  it('leaves conversations unchanged when clearing is cancelled', () => {
    render(<WorkspacePage />);
    fireEvent.click(screen.getByRole('button', { name: '最近任务', exact: true }));
    const before = useGenerateStore.getState();
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: '清空对话', exact: true }));
    expect(useGenerateStore.getState().tasks).toBe(before.tasks);
    expect(useGenerateStore.getState().activeTaskId).toBe(before.activeTaskId);
    expect(screen.getByRole('dialog', { name: '最近任务' })).toBeInTheDocument();
  });
  it('clears confirmed conversations and results while keeping model settings for a fresh draft', () => {
    const store = useGenerateStore.getState();
    store.setParams({ prompt: '之前的商品描述', provider: 'fixture', model: 'image-fixture', count: 4, sourceImage: 'data:image/png;base64,AA==' });
    store.setTaskResults(store.activeTaskId, [{ id: 'saved-image', status: 'completed', imageUrl: '/uploads/saved.png', kept: true }]);
    const oldIds = useGenerateStore.getState().tasks.map(task => task.id);
    render(<WorkspacePage />);
    fireEvent.click(screen.getByRole('button', { name: '最近任务', exact: true }));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: '清空对话', exact: true }));
    const after = useGenerateStore.getState();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('已保存作品和图片文件不会删除'));
    expect(after.tasks).toHaveLength(1);
    expect(oldIds).not.toContain(after.activeTaskId);
    expect(after.tasks[0]).toMatchObject({ id: after.activeTaskId, status: 'draft', results: [], mode: 'txt2img' });
    expect(after.params).toMatchObject({ prompt: '', provider: 'fixture', model: 'image-fixture', count: 4 });
    expect(after.params.sourceImage).toBeUndefined();
    expect(after.results).toEqual([]);
    expect(after.isGenerating).toBe(false);
    expect(screen.queryByRole('dialog', { name: '最近任务' })).not.toBeInTheDocument();
  });
  it('keeps running tasks and selects one when the previously active conversation is cleared', () => {
    const task = useGenerateStore.getState().tasks.find(task => task.name === '春季杯子')!;
    useGenerateStore.getState().setTaskResults(task.id, [{ id: 'existing-server-task', status: 'pending', imageUrl: '', idempotencyKey: 'existing-request-key' }]);
    const running = useGenerateStore.getState().tasks.find(item => item.id === task.id)!;
    render(<WorkspacePage />);
    fireEvent.click(screen.getByRole('button', { name: '最近任务', exact: true }));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: '清空对话', exact: true }));
    const after = useGenerateStore.getState();
    expect(after.tasks).toEqual([running]);
    expect(after.activeTaskId).toBe(running.id);
    expect(after.results).toBe(running.results);
    expect(after.isGenerating).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '最近任务', exact: true }));
    expect(screen.getByRole('button', { name: '清空对话', exact: true })).toBeDisabled();
  });
  it('preserves the active running conversation and results from other running batches', () => {
    const state = useGenerateStore.getState();
    const first = state.tasks.find(task => task.name === '春季杯子')!;
    const second = state.tasks.find(task => task.name === '夏季水壶')!;
    state.setTaskResults(first.id, [{ id: 'pending-one', status: 'pending', imageUrl: '' }, { id: 'finished-one', status: 'completed', imageUrl: '/uploads/one.png' }]);
    state.setTaskResults(second.id, [{ id: 'pending-two', status: 'pending', imageUrl: '' }]);
    const running = useGenerateStore.getState().tasks.filter(task => task.status === 'generating');
    state.clearTasks();
    expect(useGenerateStore.getState().tasks).toEqual(running);
    expect(useGenerateStore.getState().activeTaskId).toBe(second.id);
    expect(useGenerateStore.getState().results[0].id).toBe('pending-two');
  });
  it('rechecks the latest task status after confirmation before removing anything', () => {
    const first = useGenerateStore.getState().tasks.find(task => task.name === '春季杯子')!;
    render(<WorkspacePage />);
    fireEvent.click(screen.getByRole('button', { name: '最近任务', exact: true }));
    vi.spyOn(window, 'confirm').mockImplementation(() => {
      useGenerateStore.getState().setTaskResults(first.id, [{ id: 'became-running', status: 'pending', imageUrl: '' }]);
      return true;
    });
    fireEvent.click(screen.getByRole('button', { name: '清空对话', exact: true }));
    expect(useGenerateStore.getState().tasks.map(task => task.id)).toEqual([first.id]);
    expect(useGenerateStore.getState().results[0].id).toBe('became-running');
  });
  it('persists the cleared state across hydration without touching another account’s history', async () => {
    const template = useGenerateStore.getState().tasks[0];
    const other = { ...template, id: 'other-task', name: '其他账号的对话', params: { ...template.params, prompt: '其他账号的内容' } };
    const otherKey = getUserScopedStorageKey('ai-draw-workflow', 'other-history-user')!;
    const otherValue = JSON.stringify({ state: { tasks: [other], activeTaskId: other.id }, version: 2 });
    localStorage.setItem(otherKey, otherValue);
    useGenerateStore.getState().clearTasks();
    const id = useGenerateStore.getState().activeTaskId;
    await useGenerateStore.persist.rehydrate();
    expect(useGenerateStore.getState().tasks).toHaveLength(1);
    expect(useGenerateStore.getState().activeTaskId).toBe(id);
    expect(useGenerateStore.getState().params.prompt).toBe('');
    expect(localStorage.getItem(otherKey)).toBe(otherValue);
    useUserStore.getState().setAuth('other-history-token', 'other');
    useUserStore.getState().applyProfile('other-history-token', { id: 'other-history-user', username: 'other', permissions: { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true } });
    expect(useGenerateStore.getState().tasks[0].name).toBe('其他账号的对话');
  });

});
