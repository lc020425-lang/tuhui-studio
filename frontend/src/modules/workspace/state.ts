import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import type { ProductCreationMode } from '../../services/productCreation';
import type { ImageAspectRatio } from './contracts';
import { getUserScopedStorageKey } from '../../core/storage/accountStorage';
import { registerAccountResource } from '../../core/auth/accountScope';

export interface GenerateParams {
  outputResolution?: import('./contracts').ImageOutputResolution;
  outputQuality?: import('./contracts').ImageQualityToken;
  outputFormat?: import('./contracts').ImageOutputFormat;
  /** 0–100，仅用于 JPEG/WebP；未填写时使用模型默认值。 */
  outputCompression?: number;
  /** GIF 动图帧数（1–120，仅 GIF 输出格式生效）。 */
  outputFrameCount?: number;
  /** GIF 动图帧间隔毫秒数（10–10000，仅 GIF 输出格式生效）。 */
  outputFrameDurationMs?: number;
  /** GPT-Image 背景模式：auto / opaque / transparent（透明底仅支持 PNG/WebP）。 */
  outputBackground?: import('./contracts').ImageBackground;
  /** GPT-Image 图生图参考保真度：low / high（仅 /v1/images/edits 生效）。 */
  outputInputFidelity?: import('./contracts').ImageInputFidelity;
  /** GPT-Image 内容审核档位：auto / low。 */
  outputModeration?: import('./contracts').ImageModeration;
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
  keepMaster?: boolean;
  /** img2img mode: base64 data URI of the source image */
  sourceImage?: string;
  /** Up to 16 reference images; native multi-ref models receive all images directly. */
  sourceImages?: string[];
  /** Owner-scoped IDs of the current temporary uploads, never their bytes. */
  stagedReferenceIds?: string[];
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
  /** Local submit time (ms), for the expected-time progress and view timing. */
  submittedAt?: number;
  /** True while the initial POST /api/generate request is still in-flight, preventing premature idempotency 404 polls. */
  submitting?: boolean;
  /** Typical submit-to-visible time of similar recent tasks. */
  expectedMs?: number | null;
  status: 'pending' | 'completed' | 'failed';
  phase?: 'request' | 'generate' | 'download' | null;
  attempt?: number | null;
  timings?: Partial<Record<'request' | 'generate' | 'download', number>> | null;
  phaseStartedAt?: number | null;
  /** Ratio snapshot captured when the slot was submitted so sidebar changes do not morph pending cards. */
  requestedRatio?: string;
  width?: number | null;
  height?: number | null;
  requestedWidth?: number | null;
  requestedHeight?: number | null;
  originalWidth?: number | null;
  originalHeight?: number | null;
  masterAvailable?: boolean;
  upscaled?: boolean;
  cropped?: boolean;
  padded?: boolean;
  error?: string;
  failureCode?: string | null;
  retryable?: boolean;
  kept?: boolean;
  style?: string;
  scene?: string;
  sceneGoal?: string;
  scenePrompt?: string;
}

export type GenerateTaskStatus = 'draft' | 'generating' | 'completed' | 'partial' | 'failed';

export interface GenerateTask {
  /** Count only. Reference bytes are never included in persisted tasks. */
  missingReferenceCount?: number;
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
  keepMaster: false,
  strength: 0.75,
  count: 1,
};

const createTaskId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `task-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
};

/** 仅清理已移除或非法的参数偏好，保留任务、媒体与其余设置。 */
function sanitizeGenerateParams(params: GenerateParams): GenerateParams {
  const clean: GenerateParams & Record<string, unknown> = { ...params };
  for (const key of ['outputSeed', 'outputSeedRandom']) {
    delete clean[key];
  }
  if (!Array.isArray(clean.stagedReferenceIds) || clean.stagedReferenceIds.length > 16
    || !clean.stagedReferenceIds.every(id => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id))) {
    delete clean.stagedReferenceIds;
  }
  if (typeof clean.keepMaster !== 'boolean') delete clean.keepMaster;
  if (clean.outputBackground !== undefined && !['auto', 'opaque', 'transparent'].includes(String(clean.outputBackground))) {
    delete clean.outputBackground;
  }
  if (clean.outputInputFidelity !== undefined && !['low', 'high'].includes(String(clean.outputInputFidelity))) {
    delete clean.outputInputFidelity;
  }
  if (clean.outputModeration !== undefined && !['auto', 'low'].includes(String(clean.outputModeration))) {
    delete clean.outputModeration;
  }
  if (clean.outputFormat !== undefined && !['png', 'jpeg', 'webp', 'gif'].includes(String(clean.outputFormat))) {
    delete clean.outputFormat;
  }
  if (
    clean.outputFrameCount !== undefined
    && (typeof clean.outputFrameCount !== 'number' || !Number.isInteger(clean.outputFrameCount) || clean.outputFrameCount < 1 || clean.outputFrameCount > 120)
  ) {
    delete clean.outputFrameCount;
  }
  if (
    clean.outputFrameDurationMs !== undefined
    && (typeof clean.outputFrameDurationMs !== 'number' || !Number.isInteger(clean.outputFrameDurationMs) || clean.outputFrameDurationMs < 10 || clean.outputFrameDurationMs > 10_000)
  ) {
    delete clean.outputFrameDurationMs;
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
    params: { ...sanitizeGenerateParams(params), productName: undefined, prompt: '', sourceImage: undefined, sourceImages: undefined, stagedReferenceIds: undefined },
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

function referenceCount(task: GenerateTask): number | undefined {
  return task.params.sourceImages?.length || (task.params.sourceImage ? 1 : task.missingReferenceCount);
}

const stripTaskForPersistence = (task: GenerateTask): GenerateTask => ({
  ...task,
  mode: 'txt2img',
  missingReferenceCount: referenceCount(task),
  params: { ...sanitizeGenerateParams(task.params), sourceImage: undefined, sourceImages: undefined },
  results: task.results.filter(result => !result.imageUrl.startsWith('data:')).map(result => {
    // A pending POST belongs to the old page. On reload only look up its existing key.
    const { previewImageUrl: _legacyPreview, submitting: _inFlight, ...stored } = result as GenerateResult & { previewImageUrl?: string };
    return stored;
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
    try {
      const storageKey = getActiveGenerateWorkflowStorageKey();
      return storageKey && typeof window !== 'undefined'
        ? window.localStorage.getItem(storageKey)
        : null;
    } catch {
      return null;
    }
  },
  setItem: (_name, value) => {
    try {
      const storageKey = getActiveGenerateWorkflowStorageKey();
      if (storageKey && typeof window !== 'undefined') {
        window.localStorage.setItem(storageKey, value);
      }
    } catch {
      // Ignore QuotaExceededError / private-mode storage failures so UI state stays responsive
    }
  },
  removeItem: () => {
    try {
      const storageKey = getActiveGenerateWorkflowStorageKey();
      if (storageKey && typeof window !== 'undefined') {
        window.localStorage.removeItem(storageKey);
      }
    } catch {
      // Ignore storage access errors
    }
  },
};

function removeUnownedLegacyGenerateWorkflow(): void {
  if (typeof window === 'undefined') return;
  // An unowned legacy payload must never become visible to a later account.
  window.localStorage.removeItem(GENERATE_WORKFLOW_STORAGE_KEY);
}

removeUnownedLegacyGenerateWorkflow();

const MAX_STORED_TASKS = 30;
const MAX_INACTIVE_REFERENCE_TASKS = 3;

function compactInactiveTasksInMemory(tasks: GenerateTask[], activeTaskId: string): GenerateTask[] {
  let keptList = tasks;
  if (tasks.length > MAX_STORED_TASKS) {
    const pinnedIds = new Set(
      tasks
        .filter(t => t.id === activeTaskId || t.status === 'generating' || t.results.some(r => r.status === 'pending'))
        .map(t => t.id),
    );
    const removable = tasks.filter(t => !pinnedIds.has(t.id));
    const dropCount = Math.max(0, tasks.length - MAX_STORED_TASKS);
    const droppedIds = new Set(removable.slice(0, dropCount).map(t => t.id));
    keptList = tasks.filter(t => !droppedIds.has(t.id));
  }

  let inactiveWithRefs = 0;
  const trimmedRev: GenerateTask[] = [];
  for (let i = keptList.length - 1; i >= 0; i -= 1) {
    const item = keptList[i];
    const isProtected = item.id === activeTaskId
      || item.status === 'generating'
      || item.results.some(r => r.status === 'pending');
    const hasRefs = Boolean(item.params.sourceImage || item.params.sourceImages?.length);
    if (!isProtected && hasRefs) {
      if (inactiveWithRefs >= MAX_INACTIVE_REFERENCE_TASKS) {
        trimmedRev.push({
          ...item,
          mode: 'txt2img',
          missingReferenceCount: referenceCount(item),
          params: { ...item.params, sourceImage: undefined, sourceImages: undefined },
        });
        continue;
      }
      inactiveWithRefs += 1;
    }
    trimmedRev.push(item);
  }
  return trimmedRev.reverse();
}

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
          tasks: compactInactiveTasksInMemory([...current.tasks, task], task.id),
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
        const tasks = state.tasks.filter(task => task.status === 'generating'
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
        if (('sourceImage' in patch || 'sourceImages' in patch) && !patch.stagedReferenceIds) {
          delete params.stagedReferenceIds;
        }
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
            ? { ...task, mode, missingReferenceCount: undefined, updatedAt: now }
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

// Registration catches up even when this feature is loaded after profile validation.
const unregister = registerAccountResource('workspace', {
  activate: activateGenerateWorkflowUser,
  deactivate: deactivateGenerateWorkflowUser,
});
if (import.meta.hot) import.meta.hot.dispose(unregister);
