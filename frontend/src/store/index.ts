import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import type { UserPermissions, AccountRole } from '../api';
import type { GeneratedImageSize } from '../features/generation/GenerationResultSize';

export function getUserScopedStorageKey(baseName: string, userId: string | null): string | null {
  const owner = userId?.trim();
  return owner ? `${baseName}:account:${encodeURIComponent(owner)}` : null;
}

interface AdminState {
  token: string | null;
  username: string | null;
  setAuth: (token: string, username: string) => void;
  logout: () => void;
  isAuthenticated: () => boolean;
}

export const useAdminStore = create<AdminState>()(
  persist(
    (set, get) => ({
      token: null,
      username: null,
      setAuth: (token, username) => set({ token, username }),
      logout: () => set({ token: null, username: null }),
      isAuthenticated: () => !!get().token,
    }),
    { name: 'ai-draw-admin' }
  )
);

interface UserState {
  token: string | null;
  username: string | null;
  userId: string | null;
  permissions: UserPermissions | null;
  roles: AccountRole[];
  setAuth: (token: string, username: string) => void;
  applyProfile: (expectedToken: string, profile: {
    id: string;
    username: string;
    permissions: UserPermissions;
    roles?: AccountRole[];
    isAdmin?: boolean;
  }) => boolean;
  logout: () => void;
  isAuthenticated: () => boolean;
}

type PersistedUserState = Pick<UserState, 'token' | 'username' | 'userId'>;

export const useUserStore = create<UserState>()(
  persist<UserState, [], [], PersistedUserState>(
    (set, get) => ({
      token: null,
      username: null,
      userId: null,
      permissions: null,
      roles: [],
      setAuth: (token, username) => {
        deactivateGenerateWorkflowUser();
        useAdminStore.getState().logout();
        set({ token, username, userId: null, permissions: null, roles: [] });
      },
      applyProfile: (expectedToken, profile) => {
        if (!expectedToken || get().token !== expectedToken) return false;
        set({
          username: profile.username,
          userId: profile.id,
          permissions: profile.permissions,
          roles: profile.roles || [],
        });
        if (profile.isAdmin === true && profile.roles?.includes('admin')) useAdminStore.getState().setAuth(expectedToken, profile.username);
        else useAdminStore.getState().logout();
        if (activeGenerateWorkflowUser !== profile.id) {
          activateGenerateWorkflowUser(profile.id);
        }
        return true;
      },
      logout: () => {
        deactivateGenerateWorkflowUser();
        set({ token: null, username: null, userId: null, permissions: null, roles: [] });
      },
      isAuthenticated: () => Boolean(get().token),
    }),
    {
      name: 'ai-draw-user',
      version: 2,
      partialize: state => ({
        token: state.token,
        username: state.username,
        userId: state.userId,
      }),
      migrate: persistedState => {
        const persisted = persistedState as Partial<PersistedUserState> | undefined;
        return {
          token: typeof persisted?.token === 'string' ? persisted.token : null,
          username: typeof persisted?.username === 'string' ? persisted.username : null,
          userId: typeof persisted?.userId === 'string' ? persisted.userId : null,
        };
      },
    },
  ),
);

export type ThemeId = 'amber' | 'teal' | 'rose' | 'indigo';
export type ThemeMode = 'light' | 'dark';

export interface ThemeDefinition {
  id: ThemeId;
  label: string;
  surface: string;
  panel: string;
  panelStrong: string;
  border: string;
  text: string;
  textSoft: string;
  textMuted: string;
  textSubtle: string;
  textFaint: string;
  primary: string;
  primarySoft: string;
  accent: string;
  dark: string;
  glow: string;
}

export const THEME_DEFINITIONS: ThemeDefinition[] = [
  {
    id: 'amber', label: '青柚石墨', surface: '#111512', panel: '#181d1a', panelStrong: '#202722', border: '#344139',
    text: '#eef2ec', textSoft: '#d4ddd5', textMuted: '#a8b5aa', textSubtle: '#768279', textFaint: '#59635c',
    primary: '#67a983', primarySoft: '#91c6a4', accent: '#e0b96d', dark: '#427458', glow: 'rgba(103,169,131,0.28)',
  },
  {
    id: 'teal', label: '雾蓝暖灰', surface: '#11161b', panel: '#181f25', panelStrong: '#202830', border: '#34414c',
    text: '#eef2f4', textSoft: '#d5dde2', textMuted: '#a7b2ba', textSubtle: '#74808a', textFaint: '#56616a',
    primary: '#6e9fc2', primarySoft: '#9bc0d8', accent: '#ddb777', dark: '#486d89', glow: 'rgba(110,159,194,0.28)',
  },
  {
    id: 'rose', label: '莓茶炭灰', surface: '#171315', panel: '#201a1d', panelStrong: '#292125', border: '#43343a',
    text: '#f2edef', textSoft: '#dfd4d8', textMuted: '#b8a8ae', textSubtle: '#827078', textFaint: '#625159',
    primary: '#b97687', primarySoft: '#d6a0ad', accent: '#d7b978', dark: '#854e60', glow: 'rgba(185,118,135,0.27)',
  },
  {
    id: 'indigo', label: '紫藤暮青', surface: '#14151a', panel: '#1c1d24', panelStrong: '#242630', border: '#3b3d4b',
    text: '#f0eff4', textSoft: '#d9d7e1', textMuted: '#aba9b7', textSubtle: '#777583', textFaint: '#595866',
    primary: '#8583b8', primarySoft: '#aaa8d1', accent: '#d0b878', dark: '#5b5988', glow: 'rgba(133,131,184,0.27)',
  },
];

interface ThemeState {
  theme: ThemeId;
  mode: ThemeMode;
  setTheme: (theme: ThemeId) => void;
  setMode: (mode: ThemeMode) => void;
}

type PersistedThemeState = Pick<ThemeState, 'theme' | 'mode'>;

const THEME_IDS: ThemeId[] = ['amber', 'teal', 'rose', 'indigo'];
const isThemeId = (value: unknown): value is ThemeId => THEME_IDS.includes(value as ThemeId);
const isThemeMode = (value: unknown): value is ThemeMode => value === 'light' || value === 'dark';

export const useThemeStore = create<ThemeState>()(
  persist<ThemeState, [], [], PersistedThemeState>(
    set => ({
      theme: 'teal',
      mode: 'light',
      setTheme: theme => set({ theme }),
      setMode: mode => set({ mode }),
    }),
    {
      name: 'ai-draw-theme',
      version: 1,
      partialize: state => ({ theme: state.theme, mode: state.mode }),
      migrate: persistedState => {
        const stored = persistedState as Partial<PersistedThemeState>;
        return {
          theme: isThemeId(stored.theme) ? stored.theme : 'teal',
          mode: isThemeMode(stored.mode) ? stored.mode : 'light',
        };
      },
      merge: (persistedState, currentState) => {
        const stored = persistedState as Partial<PersistedThemeState>;
        return {
          ...currentState,
          theme: isThemeId(stored.theme) ? stored.theme : currentState.theme,
          mode: isThemeMode(stored.mode) ? stored.mode : currentState.mode,
        };
      },
    },
  ),
);

// ─── Generate state ───────────────────────────────────────────────────────────
export interface GenerateParams {
  prompt: string;
  negPrompt: string;
  provider: string;
  model: string;
  style: string;
  width: number;
  height: number;
  quality: string;
  /** img2img mode: base64 data URI of the source image */
  sourceImage?: string;
  /** Up to 10 reference images; multiple images are composited before generation. */
  sourceImages?: string[];
  /** img2img strength 0.01–1 */
  strength: number;
  /** 并发生成张数 1-8 */
  count: number;
}

export type GenerateMode = 'txt2img' | 'img2img';

export interface GenerateResult {
  id: string;
  imageUrl: string;
  status: 'pending' | 'completed' | 'failed';
  error?: string;
  kept?: boolean;
  style?: string;
  scene?: string;
  sceneGoal?: string;
  scenePrompt?: string;
  imageSize?: GeneratedImageSize | null;
}

export type GenerateTaskStatus = 'draft' | 'generating' | 'completed' | 'partial' | 'failed';

export interface GenerateTask {
  id: string;
  name: string;
  mode: GenerateMode;
  params: GenerateParams;
  results: GenerateResult[];
  status: GenerateTaskStatus;
  createdAt: string;
  updatedAt: string;
}

interface HistoryItem {
  id: string;
  imageUrl: string;
  prompt: string;
  createdAt: string;
}

interface GenerateState {
  tasks: GenerateTask[];
  activeTaskId: string;
  params: GenerateParams;
  mode: GenerateMode;
  isGenerating: boolean;
  results: GenerateResult[];
  history: HistoryItem[];
  createTask: (name?: string) => string;
  switchTask: (id: string) => void;
  deleteTask: (id: string) => void;
  setParams: (p: Partial<GenerateParams>) => void;
  setMode: (mode: GenerateMode) => void;
  setGenerating: (v: boolean) => void;
  setResults: (results: GenerateResult[]) => void;
  updateResult: (id: string, patch: Partial<GenerateResult>) => void;
  setTaskResults: (taskId: string, results: GenerateResult[]) => void;
  updateTaskResult: (taskId: string, resultId: string, patch: Partial<GenerateResult>) => void;
  setTaskStatus: (taskId: string, status: GenerateTaskStatus) => void;
  pushHistory: (item: HistoryItem) => void;
}

const defaultGenerateParams: GenerateParams = {
  prompt: '',
  negPrompt: '',
  provider: '',
  model: '',
  style: 'default',
  width: 1024,
  height: 1024,
  quality: 'medium',
  strength: 0.75,
  count: 1,
};

const createTaskId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `task-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
};

const createTaskRecord = (
  name: string,
  params: GenerateParams = defaultGenerateParams,
): GenerateTask => {
  const now = new Date().toISOString();
  return {
    id: createTaskId(),
    name,
    mode: 'txt2img',
    params: { ...params, prompt: '', sourceImage: undefined, sourceImages: undefined },
    results: [],
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  };
};

const statusFromResults = (
  results: GenerateResult[],
  emptyStatus: GenerateTaskStatus = 'draft',
): GenerateTaskStatus => {
  if (results.length === 0) return emptyStatus;
  if (results.some(result => result.status === 'pending')) return 'generating';

  const hasCompleted = results.some(result => result.status === 'completed');
  const hasFailed = results.some(result => result.status === 'failed');
  if (hasCompleted && hasFailed) return 'partial';
  if (hasCompleted) return 'completed';
  if (hasFailed) return 'failed';
  return emptyStatus;
};

type PersistedGenerateState = Pick<GenerateState, 'tasks' | 'activeTaskId'>;

const stripTaskForPersistence = (task: GenerateTask): GenerateTask => ({
  ...task,
  params: { ...task.params, sourceImage: undefined, sourceImages: undefined },
  results: task.results.filter(result => !result.imageUrl.startsWith('data:')),
});

const recoverInterruptedTask = (task: GenerateTask): GenerateTask => {
  const persistedTask = stripTaskForPersistence(task);
  const interrupted = persistedTask.status === 'generating'
    || persistedTask.results.some(result => result.status === 'pending');
  if (!interrupted) return persistedTask;

  const results = persistedTask.results.map(result => result.status === 'pending'
    ? {
      ...result,
      error: result.id.startsWith('pending-')
        ? '提交结果待确认，请先检查作品记录，避免重复生成'
        : '正在恢复任务查询…',
    }
    : result);
  return {
    ...persistedTask,
    results,
    status: statusFromResults(results, 'failed'),
    updatedAt: new Date().toISOString(),
  };
};

const GENERATE_WORKFLOW_STORAGE_KEY = 'ai-draw-workflow';
let activeGenerateWorkflowUser: string | null = null;

const getActiveGenerateWorkflowStorageKey = () => (
  getUserScopedStorageKey(GENERATE_WORKFLOW_STORAGE_KEY, activeGenerateWorkflowUser)
);

const generateWorkflowStorage: StateStorage = {
  getItem: () => {
    const storageKey = getActiveGenerateWorkflowStorageKey();
    return storageKey && typeof window !== 'undefined'
      ? window.localStorage.getItem(storageKey)
      : null;
  },
  setItem: (_name, value) => {
    const storageKey = getActiveGenerateWorkflowStorageKey();
    if (storageKey && typeof window !== 'undefined') {
      window.localStorage.setItem(storageKey, value);
    }
  },
  removeItem: () => {
    const storageKey = getActiveGenerateWorkflowStorageKey();
    if (storageKey && typeof window !== 'undefined') {
      window.localStorage.removeItem(storageKey);
    }
  },
};

function removeUnownedLegacyGenerateWorkflow(): void {
  if (typeof window === 'undefined') return;
  // An unowned legacy payload must never become visible to a later account.
  window.localStorage.removeItem(GENERATE_WORKFLOW_STORAGE_KEY);
}

removeUnownedLegacyGenerateWorkflow();

const firstTask = createTaskRecord('任务组 1');

export const useGenerateStore = create<GenerateState>()(
  persist<GenerateState, [], [], PersistedGenerateState>(
    (set, get) => ({
      tasks: [firstTask],
      activeTaskId: firstTask.id,
      params: firstTask.params,
      mode: firstTask.mode,
      isGenerating: false,
      results: firstTask.results,
      history: [],

      createTask: (name) => {
        const state = get();
        const task = createTaskRecord(name?.trim() || `任务组 ${state.tasks.length + 1}`, state.params);
        set(current => ({
          tasks: [...current.tasks, task],
          activeTaskId: task.id,
          params: task.params,
          mode: task.mode,
          isGenerating: false,
          results: [],
        }));
        return task.id;
      },

      switchTask: (id) => set(state => {
        const task = state.tasks.find(item => item.id === id);
        if (!task || task.id === state.activeTaskId) return state;
        return {
          activeTaskId: task.id,
          params: task.params,
          mode: task.mode,
          isGenerating: task.status === 'generating',
          results: task.results,
        };
      }),

      deleteTask: (id) => set(state => {
        const deleteIndex = state.tasks.findIndex(task => task.id === id);
        if (deleteIndex === -1) return state;

        const remainingTasks = state.tasks.filter(task => task.id !== id);
        if (remainingTasks.length === 0) {
          const replacement = createTaskRecord('任务组 1', state.params);
          return {
            tasks: [replacement],
            activeTaskId: replacement.id,
            params: replacement.params,
            mode: replacement.mode,
            isGenerating: false,
            results: [],
          };
        }

        if (state.activeTaskId !== id) return { tasks: remainingTasks };
        const nextTask = remainingTasks[Math.min(deleteIndex, remainingTasks.length - 1)];
        return {
          tasks: remainingTasks,
          activeTaskId: nextTask.id,
          params: nextTask.params,
          mode: nextTask.mode,
          isGenerating: nextTask.status === 'generating',
          results: nextTask.results,
        };
      }),

      setParams: (patch) => set(state => {
        const params = { ...state.params, ...patch };
        const now = new Date().toISOString();
        return {
          params,
          tasks: state.tasks.map(task => task.id === state.activeTaskId
            ? { ...task, params, updatedAt: now }
            : task),
        };
      }),

      setMode: (mode) => set(state => {
        const now = new Date().toISOString();
        return {
          mode,
          tasks: state.tasks.map(task => task.id === state.activeTaskId
            ? { ...task, mode, updatedAt: now }
            : task),
        };
      }),

      setGenerating: (isGenerating) => set(state => {
        const status: GenerateTaskStatus = isGenerating
          ? 'generating'
          : statusFromResults(state.results);
        const now = new Date().toISOString();
        return {
          isGenerating,
          tasks: state.tasks.map(task => task.id === state.activeTaskId
            ? { ...task, status, updatedAt: now }
            : task),
        };
      }),

      setResults: (results) => {
        get().setTaskResults(get().activeTaskId, results);
      },

      updateResult: (id, patch) => {
        get().updateTaskResult(get().activeTaskId, id, patch);
      },

      setTaskResults: (taskId, results) => set(state => {
        const task = state.tasks.find(item => item.id === taskId);
        if (!task) return state;

        const status = statusFromResults(results, task.status === 'generating' ? 'generating' : 'draft');
        const now = new Date().toISOString();
        const isActive = taskId === state.activeTaskId;
        return {
          tasks: state.tasks.map(item => item.id === taskId
            ? { ...item, results, status, updatedAt: now }
            : item),
          ...(isActive ? { results, isGenerating: status === 'generating' } : {}),
        };
      }),

      updateTaskResult: (taskId, resultId, patch) => set(state => {
        const task = state.tasks.find(item => item.id === taskId);
        if (!task) return state;

        const results = task.results.map(result => result.id === resultId
          ? { ...result, ...patch }
          : result);
        const status = statusFromResults(results, task.status);
        const now = new Date().toISOString();
        const isActive = taskId === state.activeTaskId;
        return {
          tasks: state.tasks.map(item => item.id === taskId
            ? { ...item, results, status, updatedAt: now }
            : item),
          ...(isActive ? { results, isGenerating: status === 'generating' } : {}),
        };
      }),

      setTaskStatus: (taskId, status) => set(state => {
        if (!state.tasks.some(task => task.id === taskId)) return state;
        const now = new Date().toISOString();
        const isActive = taskId === state.activeTaskId;
        return {
          tasks: state.tasks.map(task => task.id === taskId
            ? { ...task, status, updatedAt: now }
            : task),
          ...(isActive ? { isGenerating: status === 'generating' } : {}),
        };
      }),

      pushHistory: (item) => set(state => ({
        history: [item, ...state.history].slice(0, 40),
      })),
    }),
    {
      name: GENERATE_WORKFLOW_STORAGE_KEY,
      storage: createJSONStorage(() => generateWorkflowStorage),
      version: 2,
      migrate: persistedState => persistedState as PersistedGenerateState,
      partialize: state => ({
        tasks: state.tasks.map(stripTaskForPersistence),
        activeTaskId: state.activeTaskId,
      }),
      merge: (persistedState, currentState) => {
        const persisted = persistedState as PersistedGenerateState | undefined;
        const tasks = persisted?.tasks?.length
          ? persisted.tasks.map(recoverInterruptedTask)
          : currentState.tasks;
        const activeTask = tasks.find(task => task.id === persisted?.activeTaskId) || tasks[0];
        return {
          ...currentState,
          tasks,
          activeTaskId: activeTask.id,
          params: activeTask.params,
          mode: activeTask.mode,
          isGenerating: activeTask.status === 'generating',
          results: activeTask.results,
        };
      },
    },
  ),
);

function resetGenerateWorkflowRuntime(): void {
  const task = createTaskRecord('任务组 1');
  useGenerateStore.setState({
    tasks: [task],
    activeTaskId: task.id,
    params: task.params,
    mode: task.mode,
    isGenerating: false,
    results: [],
    history: [],
  });
}

function deactivateGenerateWorkflowUser(): void {
  // Disable storage before resetting so the signed-in user's saved workspace is retained.
  activeGenerateWorkflowUser = null;
  resetGenerateWorkflowRuntime();
}

function activateGenerateWorkflowUser(userId: string): void {
  // Clear the previous account from memory before selecting and hydrating the new owner.
  deactivateGenerateWorkflowUser();
  activeGenerateWorkflowUser = userId;
  void useGenerateStore.persist.rehydrate();
}
