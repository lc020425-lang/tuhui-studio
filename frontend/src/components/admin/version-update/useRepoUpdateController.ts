import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import {
  getRepoUpdateStatus,
  getRepoUpdateTask,
  saveRepoUpdateConfig,
  startRepoUpdate,
  type RepoUpdateConfig,
  type RepoUpdateStatusView,
  type RepoUpdateTaskView,
} from '../../../api/repoUpdates';

export function useRepoUpdateController(autoLoad = true) {
  const [repoStatus, setRepoStatus] = useState<RepoUpdateStatusView | null>(null);
  const [repoTask, setRepoTask] = useState<RepoUpdateTaskView | null>(null);
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [progressOpen, setProgressOpen] = useState(false);

  const checkStatus = useCallback(async (force = false, notify = false) => {
    if (typeof getRepoUpdateStatus !== 'function') return null;
    setChecking(true);
    try {
      const data = await getRepoUpdateStatus(force);
      setRepoStatus(data);
      if (notify) {
        if (data.update_available) {
          toast.success(data.status_message);
        } else {
          toast.success(data.status_message || '当前已是最新版本');
        }
      }
      return data;
    } catch {
      if (notify) {
        toast.error('暂时无法连接仓库更新服务');
      }
      return null;
    } finally {
      setChecking(false);
    }
  }, []);

  const pollTask = useCallback(async () => {
    if (typeof getRepoUpdateTask !== 'function') return null;
    try {
      const task = await getRepoUpdateTask();
      setRepoTask(task);
      if (task?.busy) {
        setProgressOpen(true);
      }
      return task;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (!autoLoad && !modalOpen && !progressOpen) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void checkStatus(false, false);
        void pollTask();
      }
    });
    return () => { cancelled = true; };
  }, [autoLoad, modalOpen, progressOpen, checkStatus, pollTask]);

  useEffect(() => {
    if (!repoTask?.busy) return undefined;
    const timer = window.setInterval(() => {
      void pollTask().then(next => {
        if (next && !next.busy) {
          void checkStatus(false, false);
        }
      });
    }, 650);
    return () => window.clearInterval(timer);
  }, [repoTask?.busy, pollTask, checkStatus]);

  const triggerUpdate = useCallback(async (targetTag?: string) => {
    if (starting || repoTask?.busy) return;
    setStarting(true);
    try {
      const task = await startRepoUpdate(targetTag);
      setRepoTask(task);
      setModalOpen(false);
      setProgressOpen(true);
      toast.success('已启动仓库在线更新流水线');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '无法启动仓库更新任务');
    } finally {
      setStarting(false);
    }
  }, [starting, repoTask?.busy]);

  const updateConfig = useCallback(async (patch: Partial<RepoUpdateConfig>) => {
    setSavingConfig(true);
    try {
      const res = await saveRepoUpdateConfig(patch);
      setRepoStatus(res.status);
      toast.success('仓库更新源配置已保存');
      return res.status;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '仓库配置保存失败');
      return null;
    } finally {
      setSavingConfig(false);
    }
  }, []);

  return {
    repoStatus,
    repoTask,
    checking,
    starting,
    savingConfig,
    modalOpen,
    setModalOpen,
    progressOpen,
    setProgressOpen,
    checkStatus,
    triggerUpdate,
    updateConfig,
  };
}

export type RepoUpdateController = ReturnType<typeof useRepoUpdateController>;
