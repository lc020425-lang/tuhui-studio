import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import {
  getSub2ApiSyncConfig, importSub2ApiModel, syncSub2ApiModels,
  type ImportSub2ApiModelPayload, type Sub2ApiImportResult, type Sub2ApiSyncConfig,
} from '../../api';
import { useAdminStore } from '../../store';

export type OnSub2ApiImported = (result: Sub2ApiImportResult, isCurrent: () => boolean) => Promise<void> | void;
type Phase = 'loading' | 'syncing' | 'importing' | null;

/** All secrets and requests belong to this mounted editor and administrator session only. */
export function useSub2ApiEditor(sessionToken: string | null, onImported?: OnSub2ApiImported, externallyLocked = false) {
  const [config, setConfig] = useState<Sub2ApiSyncConfig | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [targetChanged, setTargetChanged] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [phase, setPhase] = useState<Phase>('loading');
  const [catalogEpoch, setCatalogEpoch] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const mounted = useRef(false);
  const active = useRef<AbortController | null>(null);

  function begin(nextPhase: Phase) {
    // The ref closes the same-event-loop double-click gap before React disables the controls.
    if (!mounted.current || active.current || externallyLocked || useAdminStore.getState().token !== sessionToken) return null;
    const controller = new AbortController();
    active.current = controller;
    setPhase(nextPhase);
    setError('');
    setNotice('');
    const current = () => mounted.current && active.current === controller && !controller.signal.aborted
      && useAdminStore.getState().token === sessionToken;
    return {
      signal: controller.signal,
      current,
      finish: () => { if (current()) { active.current = null; setPhase(null); } },
    };
  }

  function replaceConfig(snapshot: Sub2ApiSyncConfig) {
    // Do not trust a future/incorrect server response to keep the secret blank.
    setConfig({ ...snapshot, adminKey: '' });
    setBaseUrl(snapshot.baseUrl);
    setApiKey('');
    setTargetChanged(false);
    setConflict(false);
    // Also invalidates selections when a replacement happens to carry the same revision or IDs.
    setCatalogEpoch(value => value + 1);
  }

  function failRequest(failure: unknown, operation: '读取配置' | '同步' | '导入') {
    const status = axios.isAxiosError(failure) ? failure.response?.status : undefined;
    // Never surface upstream bodies, exception messages or Axios configs: they may contain credentials.
    if (status === 409 || status === 412) {
      setConflict(true);
      setApiKey('');
      setCatalogEpoch(value => value + 1);
      setError('配置已更新，请重新读取配置后再同步。已有目录保留，仅供参考。');
      return;
    }
    setError(`${operation}失败，已保留已有目录和供应商配置。请检查 Base URL、管理 Key 和上游分组权限后重试。`);
  }

  async function reload() {
    const request = begin('loading');
    if (!request) return;
    try {
      const snapshot = await getSub2ApiSyncConfig(request.signal);
      if (request.current()) replaceConfig(snapshot);
    } catch (failure) {
      if (request.current()) failRequest(failure, '读取配置');
    } finally { request.finish(); }
  }

  useEffect(() => {
    mounted.current = true;
    void reload();
    return () => {
      mounted.current = false;
      active.current?.abort();
      active.current = null;
    };
  }, []);

  const busy = phase !== null || externallyLocked;
  const editable = !busy && config !== null && !conflict;
  const canSync = editable && Boolean(baseUrl.trim())
    && (Boolean(apiKey.trim()) || Boolean(config?.adminKeyConfigured && !targetChanged));
  const catalogCurrent = Boolean(config?.catalogCurrent && !conflict && !targetChanged && !apiKey);
  const canImport = editable && catalogCurrent;

  function changeBaseUrl(value: string) {
    if (active.current || !editable || value === baseUrl) return;
    setBaseUrl(value);
    setApiKey('');
    // Compare the complete target, including installation prefix. Reverting an edit still requires a fresh key.
    setTargetChanged(true);
    setCatalogEpoch(value => value + 1);
    setNotice('');
  }

  function changeKey(value: string) {
    if (active.current || !editable) return;
    setApiKey(value);
    setCatalogEpoch(value => value + 1);
    setNotice('');
  }

  async function sync() {
    if (!canSync || !config) return;
    const request = begin('syncing');
    if (!request) return;
    try {
      const result = await syncSub2ApiModels({ baseUrl: baseUrl.trim(), apiKey, revision: config.revision }, request.signal);
      if (!request.current()) return;
      // A sync is atomic. Never publish a partial snapshot even if an incompatible server sends one.
      if (result.failedGroupCount !== 0) {
        setConflict(true);
        setCatalogEpoch(value => value + 1);
        setError('同步失败，已保留已有目录。上游分组未全部读取成功，请重新读取配置后重试。');
        return;
      }
      replaceConfig(result);
      setNotice(`已从 ${result.activeGroupCount} 个启用分组读取 ${result.catalog.length} 个目录候选；调用能力未验证。`);
    } catch (failure) {
      if (request.current()) failRequest(failure, '同步');
    } finally { request.finish(); }
  }

  async function importDraft(payload: ImportSub2ApiModelPayload) {
    if (!canImport || !config || payload.revision !== config.revision
      || !config.catalog.some(item => item.id === payload.bindingId)) return;
    const request = begin('importing');
    if (!request) return;
    try {
      const result = await importSub2ApiModel(payload, request.signal);
      if (!request.current()) return;
      const outcome = result.alreadyImported
        ? '该目录候选已导入，已有供应商配置未被覆盖。'
        : !result.isActive && result.requiresApiKey
          ? '已保存为未启用配置，尚无调用 Key。'
          : result.isActive && !result.requiresApiKey
            ? '已保存为启用配置；调用能力未验证。'
            : '配置已保存，请核对供应商状态；调用能力未验证。';
      setNotice(`${outcome}${result.requiresApiKey ? '请在「调用绑定」中为本组集中选择已有账号凭据并确认绑定启用，无需逐模型填写调用 Key；能力仍需逐模型确认。' : '请在现有供应商编辑区检查配置并逐模型确认能力。'}`);
      // Refresh failures must not turn an already-successful import into an import failure.
      try { await onImported?.(result, request.current); }
      catch { if (request.current()) setError('配置已保存，但供应商列表刷新失败。请重新打开 API 配置查看；无需再次导入。'); }
    } catch (failure) {
      if (request.current()) failRequest(failure, '导入');
    } finally { request.finish(); }
  }

  return { config, baseUrl, apiKey, targetChanged, conflict, phase, busy, editable, canSync, canImport,
    catalogCurrent, catalogEpoch, error, notice, changeBaseUrl, changeKey, reload, sync, importDraft };
}
