import { isThemeMode, type ThemeId, type ThemeMode } from '../theme/palette';
export { THEME_DEFINITIONS } from '../theme/palette';
export type { ThemeDefinition, ThemeId, ThemeMode } from '../theme/palette';
import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import { authStorage, safeLocalStorage } from './browserStorage';
import type { ProductCreationMode } from '../services/productCreation';
import type { CurrentUserProfile, GeneratePayload, ImageAspectRatio, UserPermissions } from '../api';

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
    { name: 'ai-draw-admin', storage: createJSONStorage(() => authStorage) }
  )
);

interface UserState {
  token: string | null;
  username: string | null;
  userId: string | null;
  permissions: UserPermissions | null;
  quota: CurrentUserProfile['quota'] | null;
  setAuth: (token: string, username: string) => void;
  applyProfile: (expectedToken: string, profile: {
    id: string;
    username: string;
    permissions: UserPermissions;
    quota?: CurrentUserProfile['quota'];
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
      quota: null,
      setAuth: (token, username) => {
        deactivateGenerateWorkflowUser();
        set({ token, username, userId: null, permissions: null, quota: null });
      },
      applyProfile: (expectedToken, profile) => {
        if (!expectedToken || get().token !== expectedToken) return false;
        set({
          username: profile.username,
          userId: profile.id,
          permissions: profile.permissions,
          quota: profile.quota ?? get().quota,
        });
        if (activeGenerateWorkflowUser !== profile.id) {
          activateGenerateWorkflowUser(profile.id);
        }
        return true;
      },
      logout: () => {
        deactivateGenerateWorkflowUser();
        set({ token: null, username: null, userId: null, permissions: null, quota: null });
      },
      isAuthenticated: () => Boolean(get().token),
    }),
    {
      name: 'ai-draw-user',
      storage: createJSONStorage(() => authStorage),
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

interface ThemeState {
  theme: ThemeId;
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
}

type PersistedThemeState = Pick<ThemeState, 'theme' | 'mode'>;


export const useThemeStore = create<ThemeState>()(
  persist<ThemeState, [], [], PersistedThemeState>(
    set => ({
      theme: 'mono',
      mode: 'light',
      setMode: mode => set({ mode }),
    }),
    {
      name: 'ai-draw-theme',
      storage: createJSONStorage(() => safeLocalStorage),
      version: 2,
      partialize: state => ({ theme: state.theme, mode: state.mode }),
      migrate: persistedState => {
        const stored = persistedState as Partial<PersistedThemeState> | undefined;
        return {
          theme: 'mono',
          mode: isThemeMode(stored?.mode) ? stored.mode : 'light',
        };
      },
      merge: (persistedState, currentState) => {
        const stored = persistedState as Partial<PersistedThemeState> | undefined;
        return {
          ...currentState,
          theme: 'mono',
          mode: isThemeMode(stored?.mode) ? stored.mode : currentState.mode,
        };
      },
    },
  ),
);

// ─── Generate state ───────────────────────────────────────────────────────────
export interface GenerateParams {
  outputResolution?: import('../api').ImageOutputResolution;
  outputQuality?: import('../api').ImageQualityToken;
  outputFormat?: import('../api').ImageOutputFormat;
  /** 0–100，仅用于 JPEG/WebP；未填写时使用模型默认值。 */
  outputCompression?: number;
  productName?: string;
  creationMode?: ProductCreationMode;
  prompt: string;
  negPrompt: string;
  provider: string;
  model: string;
  style: string;
  width: number;
  height: number;
  quality: string;
  aspectRatio?: ImageAspectRatio;
  customAspectRatio?: string;
  limitFileSize?: boolean;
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
  /** Small server preview shown while the full-size original loads. */
  thumbnailUrl?: string;
  idempotencyKey?: string;
  /** Exact submitted settings; image bytes are stripped before persistence. */
  retryPayload?: GeneratePayload;
  needsReferenceImage?: boolean;
  confirmationStartedAt?: number;
  /** Local submit time (ms), for the expected-time progress and view timing. */
  submittedAt?: number;
  /** Typical submit-to-visible time of similar recent tasks. */
  expectedMs?: number | null;
  status: 'pending' | 'completed' | 'failed' | 'unconfirmed';
  phase?: 'request' | 'generate' | 'download' | null;
  attempt?: number | null;
  timings?: Partial<Record<'request' | 'generate' | 'download', number>> | null;
  phaseStartedAt?: number | null;
  error?: string;
  kept?: boolean;
  style?: string;
  scene?: string;
  sceneGoal?: string;
  scenePrompt?: string;
}

export type GenerateTaskStatus = 'draft' | 'generating' | 'completed' | 'partial' | 'failed' | 'unconfirmed';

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
  clearTasks: () => void;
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
  creationMode: 'hero',
  prompt: '',
  negPrompt: '',
  provider: '',
  model: '',
  style: 'default',
  width: 1024,
  height: 1024,
  quality: 'medium',
  limitFileSize: false,
  strength: 0.75,
  count: 1,
};

const createTaskId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `task-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
};

/** 仅清理已移除的参数偏好，保留任务、媒体与其余设置。 */
function sanitizeGenerateParams(params: GenerateParams): GenerateParams {
  const clean = { ...params };
  for (const key of ['outputBackground', 'outputSeed', 'outputSeedRandom']) {
    delete (clean as unknown as Record<string, unknown>)[key];
  }
  return clean;
}

const createTaskRecord = (
  name: string,
  params: GenerateParams = defaultGenerateParams,
): GenerateTask => {
  const now = new Date().toISOString();
  return {
    id: createTaskId(),
    name,
    mode: 'txt2img',
    params: { ...sanitizeGenerateParams(params), productName: undefined, prompt: '', sourceImage: undefined, sourceImages: undefined },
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
  if (results.some(result => result.status === 'unconfirmed')) return 'unconfirmed';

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
  params: { ...sanitizeGenerateParams(task.params), sourceImage: undefined, sourceImages: undefined },
  results: task.results.filter(result => !result.imageUrl.startsWith('data:')).map(result => {
    const { previewImageUrl: _legacyPreview, ...stored } = result as GenerateResult & { previewImageUrl?: string };
    return {
      ...stored,
      ...(stored.retryPayload ? {
        retryPayload: { ...stored.retryPayload, sourceImage: undefined, mask: undefined },
        needsReferenceImage: stored.needsReferenceImage || Boolean(stored.retryPayload.sourceImage),
      } : {}),
    };
  }),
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
        ? result.idempotencyKey ? '正在使用原幂等键确认提交结果…' : '提交结果待确认，请先检查作品记录，避免重复生成'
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
      ? safeLocalStorage.getItem(storageKey)
      : null;
  },
  setItem: (_name, value) => {
    const storageKey = getActiveGenerateWorkflowStorageKey();
    if (storageKey && typeof window !== 'undefined') {
      safeLocalStorage.setItem(storageKey, value);
    }
  },
  removeItem: () => {
    const storageKey = getActiveGenerateWorkflowStorageKey();
    if (storageKey && typeof window !== 'undefined') {
      safeLocalStorage.removeItem(storageKey);
    }
  },
};

function removeUnownedLegacyGenerateWorkflow(): void {
  if (typeof window === 'undefined') return;
  // An unowned legacy payload must never become visible to a later account.
  safeLocalStorage.removeItem(GENERATE_WORKFLOW_STORAGE_KEY);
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

      clearTasks: () => set(state => {
        const tasks = state.tasks.filter(task => task.status === 'generating' || task.status === 'unconfirmed'
          || task.results.some(result => result.status === 'pending'));
        const active = tasks.find(task => task.id === state.activeTaskId) || tasks[0]
          || createTaskRecord('任务组 1', state.params);
        return {
          tasks: tasks.length ? tasks : [active],
          activeTaskId: active.id,
          params: active.params,
          mode: active.mode,
          isGenerating: active.status === 'generating' || active.results.some(result => result.status === 'pending'),
          results: active.results,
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
        const params = sanitizeGenerateParams({ ...state.params, ...patch });
        const now = new Date().toISOString();
        return {
          params,
          tasks: state.tasks.map(task => task.id === state.activeTaskId
            ? { ...task, params, ...(patch.productName !== undefined ? { name: patch.productName.trim() || '未命名商品' } : {}), updatedAt: now }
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
