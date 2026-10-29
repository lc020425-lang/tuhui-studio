import { beforeEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../src/api/tasks', () => ({ getTasks: api.get }));
import { useTaskStore } from '../src/features/tasks/taskStore';
import { useUserStore } from '../src/store';
import type { TaskQuery, TaskView } from '../src/api/tasks';
const task = (id: string, revision = 1): TaskView => ({ id, kind: 'image', status: 'running', rawStatus: 'pending', phase: 'generate', phaseStartedAt: null, updatedAt: '2026-10-29T00:00:00Z', revision, attempt: 1, errorCode: null, partial: false, sourceRef: { page: '/workspace' }, safeParams: { prompt: '测试' }, cancel: { allowed: false, reason: '已提交图片继续执行' }, childTaskIds: [] });
const serverPages = (items: TaskView[]) => ({ limit = 30, cursor }: TaskQuery) => {
  const offset = cursor ? Number(cursor.replace('offset-', '')) : 0;
  const end = offset + limit;
  return Promise.resolve({ items: items.slice(offset, end), nextCursor: end < items.length ? 'offset-' + end : null, hasMore: end < items.length });
};
beforeEach(() => {
  vi.resetAllMocks();
  useUserStore.setState({ userId: 'user-a', token: 'fixture-session-a' });
  useTaskStore.setState({ items: [], status: '', kind: '', loading: false, error: '', nextCursor: null, hasMore: false, lastUpdated: null });
});
describe('本人任务读模型状态', () => {
  it('多页处理中任务全部完成后，后台核对移除所有过期记录', async () => {
    useTaskStore.setState({ status: 'running' });
    api.get.mockResolvedValueOnce({ items: Array.from({ length: 30 }, (_, index) => task(String(index))), nextCursor: 'page-2', hasMore: true });
    await useTaskStore.getState().load();
    api.get.mockResolvedValueOnce({ items: [task('30')], nextCursor: null, hasMore: false });
    await useTaskStore.getState().load(true);
    expect(useTaskStore.getState().items).toHaveLength(31);
    api.get.mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    await useTaskStore.getState().load(false, true);
    expect(useTaskStore.getState().items).toEqual([]);
    expect(useTaskStore.getState().nextCursor).toBeNull();
    expect(useTaskStore.getState().hasMore).toBe(false);
  });
  it('刷新已加载范围内的旧任务状态，并从新游标继续加载', async () => {
    const previous = Array.from({ length: 60 }, (_, index) => task(String(index)));
    const current = Array.from({ length: 70 }, (_, index) => index === 45 ? { ...task(String(index), 2), status: 'completed' as const, rawStatus: 'completed' } : task(String(index)));
    useTaskStore.setState({ items: previous, nextCursor: 'stale-cursor', hasMore: true });
    api.get.mockImplementation(serverPages(current));
    await useTaskStore.getState().load(false, true);
    expect(useTaskStore.getState().items).toHaveLength(60);
    expect(useTaskStore.getState().items.find(item => item.id === '45')?.status).toBe('completed');
    expect(useTaskStore.getState().nextCursor).toBe('offset-60');
    await useTaskStore.getState().load(true);
    expect(useTaskStore.getState().items).toHaveLength(70);
    expect(useTaskStore.getState().items.map(item => item.id)).toEqual(current.map(item => item.id));
  });
  it('超过单次接口上限时按新游标分批核对整个已加载范围', async () => {
    const current = Array.from({ length: 140 }, (_, index) => task(String(index), 2));
    useTaskStore.setState({ items: current.slice(0, 120).map(item => ({ ...item, revision: 1 })), nextCursor: 'stale-cursor', hasMore: true });
    api.get.mockImplementation(serverPages(current));
    await useTaskStore.getState().load(false, true);
    expect(api.get.mock.calls.map(call => call[0])).toEqual([
      expect.objectContaining({ limit: 100, cursor: undefined }),
      expect.objectContaining({ limit: 20, cursor: 'offset-100' }),
    ]);
    expect(useTaskStore.getState().items).toHaveLength(120);
    expect(useTaskStore.getState().items.every(item => item.revision === 2)).toBe(true);
    expect(useTaskStore.getState().nextCursor).toBe('offset-120');
    await useTaskStore.getState().load(true);
    expect(useTaskStore.getState().items).toHaveLength(140);
  });
  it('仍有多页匹配任务时也移除已退出筛选的任务', async () => {
    const previous = Array.from({ length: 90 }, (_, index) => task(String(index)));
    const current = previous.slice(15);
    useTaskStore.setState({ items: previous, status: 'running', nextCursor: null, hasMore: false });
    api.get.mockImplementation(serverPages(current));
    await useTaskStore.getState().load(false, true);
    expect(useTaskStore.getState().items.map(item => item.id)).toEqual(current.map(item => item.id));
    expect(useTaskStore.getState().hasMore).toBe(false);
  });
  it('后续页失败时保留上次完整列表，避免提交半份刷新结果', async () => {
    const previous = Array.from({ length: 120 }, (_, index) => task(String(index)));
    useTaskStore.setState({ items: previous, nextCursor: 'old-cursor', hasMore: true });
    api.get.mockResolvedValueOnce({ items: previous.slice(0, 100).map(item => ({ ...item, revision: 2 })), nextCursor: 'offset-100', hasMore: true });
    api.get.mockRejectedValueOnce(new Error('第二页暂不可用'));
    await useTaskStore.getState().load(false, true);
    expect(useTaskStore.getState().items).toEqual(previous);
    expect(useTaskStore.getState().nextCursor).toBe('old-cursor');
    expect(useTaskStore.getState().error).toBe('第二页暂不可用');
    expect(useTaskStore.getState().loading).toBe(false);
  });
  it('多页核对中切换账号，后续页不能恢复旧账号任务', async () => {
    const previous = Array.from({ length: 120 }, (_, index) => task(String(index)));
    useTaskStore.setState({ items: previous });
    api.get.mockResolvedValueOnce({ items: previous.slice(0, 100), nextCursor: 'offset-100', hasMore: true });
    let resolve!: (value: unknown) => void;
    api.get.mockImplementationOnce(() => new Promise(yes => { resolve = yes; }));
    const read = useTaskStore.getState().load(false, true);
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    useUserStore.setState({ userId: 'user-b', token: 'fixture-session-b' });
    resolve({ items: previous.slice(100), nextCursor: null, hasMore: false });
    await read;
    expect(useTaskStore.getState().items).toEqual([]);
    expect(useTaskStore.getState().loading).toBe(false);
  });

  it('只读取一次首屏并消费稳定cursor分页去重', async () => {
    api.get.mockResolvedValueOnce({ items: [task('a')], nextCursor: 'cursor-a', hasMore: true });
    await useTaskStore.getState().load();
    api.get.mockResolvedValueOnce({ items: [task('a', 2), task('b')], nextCursor: null, hasMore: false });
    await useTaskStore.getState().load(true);
    expect(api.get.mock.calls[1][0]).toMatchObject({ cursor: 'cursor-a' });
    expect(useTaskStore.getState().items.map(item => item.id)).toEqual(['a', 'b']);
    expect(useTaskStore.getState().items[0].revision).toBe(2);
  });
  it('账号切换清空任务且迟到旧账号响应不能写入', async () => {
    let resolve!: (value: unknown) => void;
    api.get.mockReturnValue(new Promise(yes => { resolve = yes; }));
    const read = useTaskStore.getState().load();
    useUserStore.setState({ userId: 'user-b', token: 'fixture-session-b' });
    resolve({ items: [task('private-a')], nextCursor: null, hasMore: false });
    await read;
    expect(useTaskStore.getState().items).toEqual([]);
    expect(useTaskStore.getState().loading).toBe(false);
  });
  it('筛选重置游标并传真实状态和类型', async () => {
    api.get.mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    useTaskStore.setState({ items: [task('a')], nextCursor: 'old', hasMore: true });
    useTaskStore.getState().filter('failed', 'video');
    await Promise.resolve();
    expect(api.get.mock.calls[0][0]).toMatchObject({ status: 'failed', kind: 'video', cursor: undefined });
    expect(useTaskStore.getState().items).toEqual([]);
  });
  it('读取失败只显示错误不进行提交或自动重试', async () => {
    api.get.mockRejectedValue(new Error('离线'));
    await useTaskStore.getState().load();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(useTaskStore.getState().error).toBe('离线');
  });
});
