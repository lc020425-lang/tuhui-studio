import { create } from 'zustand';
import { getTasks, type TaskKind, type TaskStatus, type TaskView } from '../../api/tasks';
import { useUserStore } from '../../store';

interface TaskState {
  items: TaskView[]; status: TaskStatus | ''; kind: TaskKind | ''; loading: boolean;
  error: string; nextCursor: string | null; hasMore: boolean; lastUpdated: string | null;
  filter: (status: TaskStatus | '', kind?: TaskKind | '') => void;
  load: (more?: boolean, background?: boolean) => Promise<void>;
}
let epoch = 0;
let request = 0;
let controller: AbortController | null = null;
const initial = { items: [] as TaskView[], status: '' as const, kind: '' as const, loading: false, error: '', nextCursor: null, hasMore: false, lastUpdated: null };
export const useTaskStore = create<TaskState>((set, get) => ({
  ...initial,
  filter: (status, kind = get().kind) => {
    controller?.abort(); request += 1;
    set({ ...initial, status, kind });
    void get().load();
  },
  load: async (more = false, background = false) => {
    const state = get();
    if (!useUserStore.getState().token || more && (!state.hasMore || state.loading) || background && state.loading) return;
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    const version = ++request;
    const account = epoch;
    set({ loading: true, error: '' });
    try {
      // Refresh the whole loaded range atomically; absence under a filter can mean
      // a task has completed, so retaining unseen old rows would preserve stale state.
      const targetCount = !more && background ? Math.max(30, state.items.length) : 30;
      const collected = new Map<string, TaskView>();
      const visitedCursors = new Set<string>();
      let nextCursor = more ? state.nextCursor : null;
      let hasMore = false;
      do {
        const data = await getTasks({
          status: state.status || undefined, kind: state.kind || undefined,
          limit: Math.min(100, targetCount - collected.size), cursor: nextCursor || undefined,
        }, signal);
        if (signal.aborted || version !== request || account !== epoch) return;
        for (const item of data.items) collected.set(item.kind + ':' + item.id, item);
        nextCursor = data.nextCursor;
        hasMore = data.hasMore;
        if (hasMore && (!nextCursor || visitedCursors.has(nextCursor) || data.items.length === 0)) {
          throw new Error('任务分页状态异常，请刷新重试');
        }
        if (nextCursor) visitedCursors.add(nextCursor);
      } while (!more && background && hasMore && collected.size < targetCount);

      const previousById = new Map(state.items.map(item => [item.kind + ':' + item.id, item]));
      const incoming = [...collected.values()].map(next => {
        const previous = previousById.get(next.kind + ':' + next.id);
        return previous && previous.revision > next.revision ? previous : next;
      });
      const items = more
        ? [...new Map([...state.items, ...incoming].map(item => [item.kind + ':' + item.id, item])).values()]
        : incoming;
      set({ items, nextCursor, hasMore, lastUpdated: new Date().toISOString(), loading: false });
    } catch (error) {
      if (signal.aborted || version !== request || account !== epoch) return;
      set({ loading: false, error: error instanceof Error ? error.message : '任务读取失败，请刷新重试' });
    }
  },
}));
useUserStore.subscribe((state, previous) => {
  if (state.token === previous.token && state.userId === previous.userId) return;
  epoch += 1; request += 1; controller?.abort();
  useTaskStore.setState(initial);
});
