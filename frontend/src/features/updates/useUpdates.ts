import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { useAdminStore, useUserStore } from '../../store';
import { checkForUpdates, getUpdateStatus, rollbackVersion, upgradeVersion } from './api';
import type { UpdateKind, UpdateStatus } from './types';

type RequestKind = 'read' | 'check' | UpdateKind;
type Connection = 'loading' | 'online' | 'retrying' | 'blocked';
interface View {
  status: UpdateStatus | null;
  busy: RequestKind | null;
  connection: Connection;
  message: string | null;
  awaitingOperation: boolean;
}
interface Commands {
  refresh: () => void;
  check: () => void;
  start: (kind: UpdateKind, version: string, selection: string) => void;
}
const initialView = (): View => ({ status: null, busy: 'read', connection: 'loading', message: null, awaitingOperation: false });
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function needsRecoveryReview(status: UpdateStatus): boolean {
  const operation = status.operation;
  // Only explicit server confirmation of no recovery requirement permits retrying a failed
  // operation. Older responses without the flag stay conservative; true is authoritative.
  return !!operation && !operation.active && operation.recoveryRequired !== false
    && (operation.recoveryRequired === true || !!operation.error
      || ['failed', 'interrupted', 'recovery-required', 'recovery_required'].includes(operation.phase));
}

export function hasUpgrade(status: UpdateStatus): boolean {
  if (needsRecoveryReview(status)) return false;
  const target = status.release?.version;
  if (!target || !stableVersion.test(target)) return false;
  if (status.current.version === '0.0.0-dev') return true;
  if (!stableVersion.test(status.current.version)) return false;
  const current = status.current.version.split('.').map(BigInt);
  const next = target.split('.').map(BigInt);
  for (let index = 0; index < current.length; index++) {
    if (next[index] !== current[index]) return next[index] > current[index];
  }
  return false;
}

export function hasRollback(status: UpdateStatus): boolean {
  return status.rollback.available && !!status.rollback.version
    && stableVersion.test(status.rollback.version);
}

/** Freeze what the administrator approved, not the frequently changing log timestamps. */
export function updateSelection(status: UpdateStatus, kind: UpdateKind): string {
  return JSON.stringify({ current: status.current, updater: status.updater,
    operation: status.operation && { id: status.operation.id, active: status.operation.active,
      phase: status.operation.phase, recoveryRequired: status.operation.recoveryRequired },
    target: kind === 'upgrade' ? status.release && {
      version: status.release.version, revision: status.release.revision,
      image: status.release.image, schemaFingerprint: status.release.schemaFingerprint, dataEpoch: status.release.dataEpoch,
    } : status.rollback,
  });
}

function failure(error: unknown): { connection: Connection; message: string } {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  if (status === 401) return { connection: 'blocked', message: '登录已失效，请重新登录后读取更新状态。' };
  if (status === 403) return { connection: 'blocked', message: '没有版本更新管理权限，请联系管理员。' };
  if (axios.isAxiosError(error) && (status === undefined || status >= 500 || status === 408 || status === 429)) {
    return { connection: 'retrying', message: '服务暂时不可达，可能正在切换版本；将自动重试读取状态，不会重复提交操作。' };
  }
  if (status === 409) return { connection: 'blocked', message: '更新状态已变化或已有操作正在执行，请重新读取状态。' };
  return { connection: 'blocked', message: '更新请求未被接受，请重新读取状态后再确认。' };
}

export function useUpdates() {
  const adminToken = useAdminStore(state => state.token);
  const userToken = useUserStore(state => state.token);
  const [view, setView] = useState<View>(initialView);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const commands = useRef<Commands>({ refresh() {}, check() {}, start() {} });

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let state = initialView();
    let running = false;
    let pending: { kind: UpdateKind; version: string; previousId?: string } | undefined;
    const current = () => !disposed && useAdminStore.getState().token === adminToken && useUserStore.getState().token === userToken;
    const publish = (patch: Partial<View>) => {
      state = { ...state, ...patch };
      if (current()) setView(state);
    };
    const dispose = () => { disposed = true; clearTimeout(timer); controller?.abort(); };
    // Invalidate synchronously, including account transitions batched into one React render.
    const stopOldSession = () => {
      if (!disposed && !current()) {
        dispose();
        setSessionEpoch(epoch => epoch + 1);
      }
    };
    const unsubscribeAdmin = useAdminStore.subscribe(stopOldSession);
    const unsubscribeUser = useUserStore.subscribe(stopOldSession);

    const canAct = () => current() && !running && !pending && state.connection === 'online'
      && !!state.status?.updater.configured && state.status.updater.available && !state.status.operation?.active;
    const schedule = () => {
      if (!current() || state.connection === 'blocked') return;
      if (!pending && state.connection !== 'retrying' && !state.status?.updater.configured) return;
      const urgent = pending || state.connection === 'retrying' || state.status?.operation?.active || !state.status?.updater.available;
      timer = setTimeout(() => { void request('read'); }, urgent ? 3_000 : 15_000);
    };
    const request = async (kind: RequestKind, version?: string) => {
      if (!current() || running) return;
      clearTimeout(timer);
      running = true;
      controller = new AbortController();
      if ((kind === 'upgrade' || kind === 'rollback') && version) {
        pending = { kind, version, previousId: state.status?.operation?.id };
      }
      publish({ busy: kind, message: null, awaitingOperation: !!pending });
      try {
        const data = kind === 'read' ? await getUpdateStatus(controller.signal)
          : kind === 'check' ? await checkForUpdates(controller.signal)
          : kind === 'upgrade' ? await upgradeVersion(version!, controller.signal)
          : await rollbackVersion(version!, controller.signal);
        if (!current()) return;
        if (pending && data.operation && data.operation.id !== pending.previousId
          && data.operation.kind === pending.kind && data.operation.targetVersion === pending.version) pending = undefined;
        // A reachable app can return an unavailable updater envelope during replacement.
        // Keep the last observed logs/release visible, but never enable actions from that stale envelope.
        const status = data.updater.available ? data : { ...data,
          operation: data.operation ?? state.status?.operation,
          release: data.release ?? state.status?.release,
        };
        publish({ status, connection: 'online', message: null, awaitingOperation: !!pending });
      } catch (error) {
        if (!current() || controller.signal.aborted) return;
        const problem = failure(error);
        const code = axios.isAxiosError(error) ? error.response?.status : undefined;
        // Only a definite rejection of THIS mutation clears its uncertainty. A later failed GET
        // cannot establish whether the original POST reached the updater.
        if ((kind === 'upgrade' || kind === 'rollback') && code && code >= 400 && code < 500
          && code !== 408 && code !== 429) pending = undefined;
        publish({ ...problem, awaitingOperation: !!pending });
      } finally {
        running = false;
        if (current()) { publish({ busy: null }); schedule(); }
      }
    };

    commands.current = {
      refresh: () => { void request('read'); },
      check: () => { if (canAct()) void request('check'); },
      start: (kind, version, selection) => {
        const status = state.status;
        if (!status || !canAct() || selection !== updateSelection(status, kind)) return;
        if (kind === 'upgrade' && hasUpgrade(status) && version === status.release?.version
          || kind === 'rollback' && hasRollback(status) && version === status.rollback.version) void request(kind, version);
      },
    };
    publish(initialView());
    if (adminToken) void request('read');
    else publish({ busy: null, connection: 'blocked', message: '登录已失效，请重新登录后读取更新状态。' });
    return () => { dispose(); unsubscribeAdmin(); unsubscribeUser(); };
  }, [adminToken, userToken, sessionEpoch]);

  const locked = !!view.busy || view.connection !== 'online' || view.awaitingOperation
    || !view.status?.updater.configured || !view.status.updater.available || !!view.status.operation?.active;
  return { ...view, locked, adminToken, userToken, sessionEpoch,
    refresh: () => commands.current.refresh(), check: () => commands.current.check(),
    start: (kind: UpdateKind, version: string, selection: string) => commands.current.start(kind, version, selection),
  };
}