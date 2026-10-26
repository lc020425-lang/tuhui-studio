# 前端工具库使用指南

本文档介绍项目中新增的可复用工具、Hooks和组件，帮助提升开发效率和代码质量。

---

## 📦 目录

- [Hooks](#hooks)
  - [useImageUpload](#useimageupload)
  - [useApiCache](#useapicache)
  - [usePolling](#usepolling)
- [组件](#组件)
  - [Dialog](#dialog)
  - [ErrorBoundary](#errorboundary)
- [工具函数](#工具函数)
  - [性能监控](#性能监控)

---

## Hooks

### useImageUpload

统一的图片上传逻辑，支持拖拽、文件选择、验证和预览。

**位置**: `src/hooks/useImageUpload.ts`

#### 特性
- ✅ 文件类型验证
- ✅ 文件大小限制
- ✅ 拖拽上传（正确的drag计数）
- ✅ Base64预览
- ✅ 加载状态
- ✅ 错误处理

#### API
```typescript
interface UseImageUploadOptions {
  maxSizeBytes?: number;           // 默认: 5MB
  acceptTypes?: string[];           // 默认: ['image/png', 'image/jpeg', 'image/webp']
  onSuccess?: (dataUri: string) => void;
  onError?: (error: Error) => void;
}

const {
  uploading,              // 是否正在上传
  preview,                // Base64预览URL
  dragging,               // 是否正在拖拽
  setPreview,             // 手动设置预览
  clearPreview,           // 清除预览
  readFile,               // 读取文件
  handleDrop,             // 拖拽放下处理
  handleDragOver,         // 拖拽经过处理
  handleDragEnter,        // 拖拽进入处理
  handleDragLeave,        // 拖拽离开处理
  handleFileInputChange   // <input type="file"> change处理
} = useImageUpload(options);
```

#### 示例

```tsx
import { useImageUpload } from '@/hooks/useImageUpload';
import toast from 'react-hot-toast';

function ImageUploadZone() {
  const { 
    preview, 
    uploading, 
    dragging,
    clearPreview,
    handleDrop,
    handleDragOver,
    handleDragEnter,
    handleDragLeave,
    handleFileInputChange
  } = useImageUpload({
    maxSizeBytes: 5 * 1024 * 1024,
    acceptTypes: ['image/png', 'image/jpeg', 'image/webp'],
    onSuccess: (dataUri) => {
      console.log('上传成功', dataUri);
      // 使用dataUri...
    },
    onError: (error) => toast.error(error.message)
  });

  return (
    <div
      onDrop={handleDrop}
      onDragOver={handleDragOver}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      className={`upload-zone ${dragging ? 'dragging' : ''}`}
    >
      {uploading && <div>上传中...</div>}
      
      {preview ? (
        <div>
          <img src={preview} alt="预览" />
          <button onClick={clearPreview}>清除</button>
        </div>
      ) : (
        <div>
          <p>拖拽图片到此处或点击选择</p>
          <input 
            type="file" 
            accept="image/*"
            onChange={handleFileInputChange}
          />
        </div>
      )}
    </div>
  );
}
```

---

### useApiCache

API缓存Hook，支持TTL、Stale-While-Revalidate和Stale-On-Error策略。

**位置**: `src/hooks/useApiCache.ts`

#### 特性
- ✅ TTL缓存（默认60秒）
- ✅ Stale-While-Revalidate（返回旧数据同时后台更新）
- ✅ Stale-On-Error（失败时使用缓存）
- ✅ 防止并发请求
- ✅ 手动refetch
- ✅ 缓存统计

#### API
```typescript
interface UseApiCacheOptions {
  ttl?: number;                    // 缓存有效期（毫秒），默认60秒
  staleWhileRevalidate?: boolean;  // 使用SWR策略，默认false
  useStaleOnError?: boolean;       // 错误时使用缓存，默认true
}

const {
  data,          // 数据（null表示未加载）
  loading,       // 是否加载中
  error,         // 错误对象
  refetch,       // 手动重新获取
  clearCache     // 清除当前缓存
} = useApiCache(key, fetcher, options);

// 工具函数
clearAllCache();                    // 清除所有缓存
clearCacheByPrefix('providers-');   // 按前缀清除
getCacheStats();                    // 获取缓存统计
```

#### 示例

```tsx
import { useApiCache } from '@/hooks/useApiCache';
import { getImageModelProviders } from '@/api';

function ProviderSelector() {
  const { 
    data: providers, 
    loading, 
    error, 
    refetch 
  } = useApiCache(
    'image-providers',               // 缓存key
    getImageModelProviders,          // 获取函数
    { 
      ttl: 5 * 60 * 1000,           // 5分钟缓存
      staleWhileRevalidate: true,   // 使用SWR策略
      useStaleOnError: true          // 失败时使用缓存
    }
  );

  if (loading && !providers) {
    return <div>加载中...</div>;
  }

  if (error && !providers) {
    return (
      <div>
        <p>加载失败: {error.message}</p>
        <button onClick={refetch}>重试</button>
      </div>
    );
  }

  return (
    <div>
      <select>
        {providers?.map(p => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <button onClick={refetch}>刷新</button>
    </div>
  );
}
```

#### 缓存策略说明

1. **TTL缓存** (默认)
   - 数据在ttl时间内有效
   - 过期后重新获取
   - 适用于变化不频繁的数据

2. **Stale-While-Revalidate**
   - 立即返回缓存数据（即使过期）
   - 同时在后台更新
   - 用户体验更好，适合大部分场景

3. **Stale-On-Error**
   - 请求失败时继续使用过期数据
   - 提高可用性
   - 适合对实时性要求不高的场景

---

### usePolling

轮询管理Hook，自动处理取消和资源清理，防止内存泄漏。

**位置**: `src/hooks/usePolling.ts`

#### 特性
- ✅ 自动取消（AbortController）
- ✅ 组件卸载时自动清理
- ✅ 超时控制
- ✅ 成功/失败条件检查
- ✅ 网络错误自动重试
- ✅ 批量轮询支持

#### API
```typescript
interface PollOptions {
  interval?: number;                           // 轮询间隔（毫秒），默认2000
  timeout?: number;                            // 超时时间（毫秒），默认600000
  checkSuccess?: (data: any) => boolean;       // 成功条件
  checkFailure?: (data: any) => boolean | string;  // 失败条件（返回错误消息）
}

// 单个轮询
const { startPolling, cancelPolling } = usePolling();

// 批量轮询
const { startBatchPolling, cancel, cancelAll } = useBatchPolling();
```

#### 示例 1: 单个轮询

```tsx
import { usePolling } from '@/hooks/usePolling';
import { getGenerateStatus } from '@/api';
import toast from 'react-hot-toast';

function GenerationMonitor({ taskId }: { taskId: string }) {
  const { startPolling, cancelPolling } = usePolling();
  const [status, setStatus] = useState<string>('idle');

  const handleStartGeneration = async () => {
    setStatus('polling');
    
    try {
      const result = await startPolling(
        () => getGenerateStatus(taskId),
        {
          interval: 2000,                      // 每2秒轮询一次
          timeout: 10 * 60 * 1000,            // 10分钟超时
          checkSuccess: (data) => {
            // 成功条件：状态为completed且有imageUrl
            return data.status === 'completed' && !!data.imageUrl;
          },
          checkFailure: (data) => {
            // 失败条件：状态为failed
            if (data.status === 'failed') {
              return data.error || '生成失败';
            }
            return false;
          }
        }
      );
      
      setStatus('completed');
      toast.success('生成完成');
      console.log('结果', result);
    } catch (error) {
      setStatus('failed');
      toast.error(error.message);
    }
  };

  return (
    <div>
      <button 
        onClick={handleStartGeneration}
        disabled={status === 'polling'}
      >
        开始生成
      </button>
      
      {status === 'polling' && (
        <button onClick={cancelPolling}>取消</button>
      )}
      
      <div>状态: {status}</div>
    </div>
  );
}
```

#### 示例 2: 批量轮询

```tsx
import { useBatchPolling } from '@/hooks/usePolling';
import { getGenerateStatus } from '@/api';

function BatchGenerationMonitor({ taskIds }: { taskIds: string[] }) {
  const { startBatchPolling, cancelAll } = useBatchPolling();
  const [results, setResults] = useState<Map<string, any>>(new Map());

  const handleStartBatch = async () => {
    const tasks = taskIds.map(id => ({
      key: id,
      fetchFn: () => getGenerateStatus(id),
      options: {
        interval: 2000,
        timeout: 600_000,
        checkSuccess: (data) => data.status === 'completed',
        checkFailure: (data) => data.status === 'failed' && data.error
      }
    }));

    const batchResults = await startBatchPolling(tasks);
    setResults(batchResults);

    // 检查结果
    batchResults.forEach((result, id) => {
      if (result instanceof Error) {
        console.error(`任务 ${id} 失败:`, result.message);
      } else {
        console.log(`任务 ${id} 完成:`, result);
      }
    });
  };

  return (
    <div>
      <button onClick={handleStartBatch}>批量生成</button>
      <button onClick={cancelAll}>取消全部</button>
      <ul>
        {Array.from(results.entries()).map(([id, result]) => (
          <li key={id}>
            {id}: {result instanceof Error ? result.message : '完成'}
          </li>
        ))}
      </ul>
    </div>
  );
}
```

---

## 组件

### Dialog

通用对话框组件，支持多种尺寸和自定义内容。

**位置**: `src/components/common/Dialog.tsx`

#### 特性
- ✅ 5种尺寸（sm/md/lg/xl/full）
- ✅ 焦点陷阱和键盘导航（ESC关闭）
- ✅ 动画过渡
- ✅ 可选标题和footer
- ✅ 点击遮罩关闭

#### API
```typescript
interface DialogProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full';
  footer?: React.ReactNode;
}
```

#### 示例

```tsx
import { Dialog } from '@/components/common/Dialog';
import { useState } from 'react';

function MyComponent() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button onClick={() => setOpen(true)}>打开对话框</button>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="确认操作"
        size="md"
        footer={
          <div className="flex gap-2 justify-end">
            <button onClick={() => setOpen(false)}>取消</button>
            <button onClick={handleConfirm}>确认</button>
          </div>
        }
      >
        <p>是否确认执行此操作？</p>
      </Dialog>
    </>
  );
}
```

---

### ErrorBoundary

全局错误边界组件，捕获组件树中的错误。

**位置**: `src/components/common/ErrorBoundary.tsx`

#### 特性
- ✅ 捕获组件错误
- ✅ 友好的错误UI
- ✅ 一键刷新页面
- ✅ 自定义fallback

#### API
```typescript
interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallback?: React.ReactNode;
}
```

#### 示例

```tsx
import { ErrorBoundary } from '@/components/common/ErrorBoundary';

// 方式1: 使用默认错误UI
function App() {
  return (
    <ErrorBoundary>
      <YourApp />
    </ErrorBoundary>
  );
}

// 方式2: 自定义错误UI
function App() {
  return (
    <ErrorBoundary
      fallback={
        <div className="error-page">
          <h1>出错了</h1>
          <button onClick={() => window.location.reload()}>
            重新加载
          </button>
        </div>
      }
    >
      <YourApp />
    </ErrorBoundary>
  );
}
```

**注意**: ErrorBoundary已在App.tsx中全局启用，保护整个应用。

---

## 工具函数

### 性能监控

**位置**: `src/utils/performance.ts`

#### measureComponentRender

监控组件渲染性能（仅开发环境）。

```tsx
import { measureComponentRender } from '@/utils/performance';

// 包装组件
const WorkspacePage = measureComponentRender('WorkspacePage', 
  function WorkspacePage() {
    // 组件实现
  }
);

// 输出示例（仅在渲染耗时>16.67ms时）
// [Performance] WorkspacePage 渲染 #5 耗时 23.45ms (挂载后 2.31s)
```

#### measureApiCall

测量API调用性能。

```typescript
import { measureApiCall } from '@/utils/performance';

async function loadData() {
  const data = await measureApiCall(
    'getProviders',
    () => getImageModelProviders()
  );
  return data;
}

// 输出示例
// [API] getProviders 耗时 1234ms (慢)
// [API] getProviders 耗时 523ms
```

#### usePerformanceMonitor

监控异步操作性能。

```tsx
import { usePerformanceMonitor } from '@/utils/performance';

function MyComponent() {
  const perf = usePerformanceMonitor('dataProcessing');

  const processData = async () => {
    const timer = perf.start();
    // 处理数据...
    const duration = timer.end();
    console.log(`处理耗时 ${duration}ms`);
  };
}
```

#### debounce / throttle

防抖和节流函数。

```typescript
import { debounce, throttle } from '@/utils/performance';

// 防抖 - 延迟执行，频繁触发时重置计时器
const debouncedSearch = debounce((query: string) => {
  searchApi(query);
}, 300);

// 节流 - 限制执行频率
const throttledScroll = throttle(() => {
  updateScrollPosition();
}, 100);
```

#### scheduleIdleUpdate

在浏览器空闲时执行更新。

```typescript
import { scheduleIdleUpdate, cancelIdleUpdate } from '@/utils/performance';

// 调度非关键更新
const id = scheduleIdleUpdate(() => {
  updateNonCriticalUI();
}, 1000);

// 取消更新
cancelIdleUpdate(id);
```

---

## 🎯 迁移指南

### 替换现有轮询逻辑

**之前**:
```tsx
// WorkspacePage.tsx - 可能有内存泄漏
const pollUntilDone = async (id: string): Promise<string> => {
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    await new Promise(resolve => window.setTimeout(resolve, 2_000));
    const status = await getGenerateStatus(id).catch(() => null);
    // ...
  }
};
```

**之后**:
```tsx
import { usePolling } from '@/hooks/usePolling';

function Component() {
  const { startPolling } = usePolling();
  
  const pollUntilDone = (id: string) => startPolling(
    () => getGenerateStatus(id),
    {
      interval: 2000,
      timeout: 600_000,
      checkSuccess: (data) => data.status === 'completed',
      checkFailure: (data) => data.status === 'failed' && data.error
    }
  );
}
```

### 添加API缓存

**之前**:
```tsx
useEffect(() => {
  getProviders().then(setProviders);
}, []);
```

**之后**:
```tsx
const { data: providers } = useApiCache(
  'providers',
  getProviders,
  { ttl: 300_000, staleWhileRevalidate: true }
);
```

---

## 📚 最佳实践

### 1. 使用useApiCache缓存稳定数据

```tsx
// ✅ 好 - 缓存模型列表（很少变化）
const { data: models } = useApiCache('models', getModels, { ttl: 600_000 });

// ❌ 差 - 缓存实时数据
const { data: status } = useApiCache('status', getStatus, { ttl: 1000 });
```

### 2. 轮询使用usePolling而非setInterval

```tsx
// ✅ 好 - 自动清理
const { startPolling } = usePolling();
await startPolling(fetchStatus, { interval: 2000 });

// ❌ 差 - 可能泄漏
const timer = setInterval(() => fetchStatus(), 2000);
// 忘记clearInterval...
```

### 3. 大型组件使用性能监控

```tsx
// ✅ 好 - 发现性能瓶颈
const WorkspacePage = measureComponentRender('WorkspacePage', WorkspacePageComponent);

// 开发时会看到警告
// [Performance] WorkspacePage 渲染 #3 耗时 28.12ms
```

### 4. 图片上传使用useImageUpload

```tsx
// ✅ 好 - 统一逻辑，减少重复
const { preview, handleDrop, handleFileInputChange } = useImageUpload({
  maxSizeBytes: 5 * 1024 * 1024,
  onSuccess: (dataUri) => setImage(dataUri)
});

// ❌ 差 - 每个组件重写一遍
const handleFileChange = (e) => {
  const file = e.target.files[0];
  const reader = new FileReader();
  reader.onload = () => setImage(reader.result);
  reader.readAsDataURL(file);
};
```

---

## 🔍 故障排查

### useApiCache没有缓存

**问题**: 每次组件重渲染都重新请求

**原因**: 缓存key不稳定

```tsx
// ❌ 错误 - key每次都不同
const { data } = useApiCache(`user-${Math.random()}`, fetchUser);

// ✅ 正确 - 稳定的key
const { data } = useApiCache(`user-${userId}`, fetchUser);
```

### usePolling未自动停止

**问题**: 组件卸载后仍在轮询

**检查**: 确保Hook在组件内使用，而非全局

```tsx
// ❌ 错误 - 全局使用
const polling = usePolling();
function Component() { ... }

// ✅ 正确 - 组件内使用
function Component() {
  const polling = usePolling();
  // ...
}
```

### Dialog无法关闭

**问题**: ESC键不起作用

**检查**: 确保Dialog是最外层的对话框

```tsx
// ❌ 错误 - 嵌套Dialog可能导致焦点问题
<Dialog open={open1}>
  <Dialog open={open2}>...</Dialog>
</Dialog>

// ✅ 正确 - 平级Dialog
{open1 && <Dialog open={open1}>...</Dialog>}
{open2 && <Dialog open={open2}>...</Dialog>}
```

---

## 📞 反馈

如有问题或建议，欢迎反馈。这些工具会持续改进和扩展。
