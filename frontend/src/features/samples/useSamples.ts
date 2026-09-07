import { useCallback, useEffect, useRef, useState } from 'react';
import { responseStatus } from '../assets/validation';
import { useUserStore } from '../../store';
import { useCreationScope } from '../creation/scope';
import { findSampleRequest, getSamples, reconcileSampleJob, selectSample, submitSamples } from './api';
import type { SampleJob, SamplesView, SubmitSamples } from './types';
import { isActiveJob, sampleError } from './ui';
import type { SamplesPanelProps } from './SamplesPanel';

type Phase = '' | 'submit' | 'lookup' | 'select' | 'reconcile';
type Acceptance = 'refresh' | 'append' | 'detached';
export function useSamples(props: SamplesPanelProps) {
  const { identity, schemeId, revision, inputRevision } = props;
  const scope = useCreationScope(identity);
  const live = useRef(props); live.current = props;
  const [view, setView] = useState<SamplesView | null>(null); const known = useRef<SamplesView | null>(null);
  const [reading, setReading] = useState(false);
  const readRequest = useRef<ReturnType<typeof scope.begin> | null>(null);
  const [phase, setPhase] = useState<Phase>(''); const mutation = useRef(false);
  const [stale, setStale] = useState(false); const staleRef = useRef(false);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState<SubmitSamples | null>(null); const pending = useRef<SubmitSamples | null>(null);
  const markStale = (value: boolean) => { staleRef.current = value; setStale(value); };
  const accept = useCallback((data: SamplesView, mode: Acceptance = 'detached') => {
    const previous = known.current;
    if (data.revision < live.current.revision || data.inputRevision < live.current.inputRevision
      || (previous && (data.revision < previous.revision || data.inputRevision < previous.inputRevision))) {
      staleRef.current = true; setStale(true); setError('服务器返回旧版本，已保留较新的已知记录，请刷新核对。'); return false;
    }
    const incoming = new Map(data.batches.map(batch => [batch.id, batch]));
    const retained = previous?.batches.filter(batch => !incoming.has(batch.id)).map(batch => ({
      ...batch, stale: batch.stale || previous.directionChoiceId !== data.directionChoiceId,
    })) ?? [];
    // A recovered request may be on page 3 while only page 1 has been read.
    // Merge its result without skipping the intervening contiguous history cursor.
    const cursor = mode === 'detached'
      ? { page: previous?.page ?? 0, hasMore: !previous || previous.hasMore || data.hasMore || data.page > previous.page }
      : { page: data.page, hasMore: data.hasMore };
    const ordered = [...data.batches, ...retained].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
      || (a.id === b.id ? 0 : a.id > b.id ? -1 : 1));
    const merged = { ...data, ...cursor, batches: ordered.map(batch => ({ ...batch, stale: batch.stale || batch.inputRevision !== data.inputRevision })) };
    // An unrelated page/mutation response cannot revalidate retained private records.
    const stillStale = staleRef.current && mode !== 'refresh';
    known.current = merged; setView(merged); staleRef.current = stillStale; setStale(stillStale); setDenied(false);
    return true;
  }, []);
  const failure = (e: unknown) => {
    markStale(true); setError(sampleError(e));
    if ([401, 403, 404].includes(responseStatus(e) ?? 0)) {
      // Revoked access is not an ordinary offline refresh: remove private records immediately.
      known.current = null; setView(null); setDenied(true);
    }
  };
  const read = useCallback(async (page = 1) => {
    if (!scope.isCurrent() || mutation.current || (page > 1 && staleRef.current)) return;
    readRequest.current?.abort(); const request = scope.begin(); readRequest.current = request;
    setReading(true);
    const previous = known.current;
    try {
      let data = await getSamples(schemeId, page, request.signal);
      if (!request.current()) return;
      if (data.page !== page) throw new Error('Unexpected sample history page');
      if (page === 1) {
        // Offset pagination can shift when another round is submitted. Refresh through
        // the last visible batch, not just its former page number, so loaded jobs do
        // not remain stuck in "generating" and the next-page cursor never moves back.
        const boundary = previous?.batches.at(-1)?.id;
        const first = data;
        const batches = new Map(data.batches.map(batch => [batch.id, batch]));
        while (data.hasMore && boundary && !batches.has(boundary)) {
          const nextPage = data.page + 1;
          if (nextPage > 100000) throw new Error('Sample history page limit reached');
          const next = await getSamples(schemeId, nextPage, request.signal);
          if (!request.current()) return;
          if (next.page !== nextPage || next.revision !== first.revision
            || next.inputRevision !== first.inputRevision || next.directionChoiceId !== first.directionChoiceId) {
            throw new Error('Sample history changed during refresh');
          }
          for (const batch of next.batches) batches.set(batch.id, batch);
          data = next;
        }
        data = { ...data, batches: [...batches.values()] };
      }
      // Publish only after every required page succeeds; a partial read cannot
      // re-enable adoption of records whose current state could not be checked.
      if (request.current() && accept(data, page === 1 ? 'refresh' : 'append')) setError('');
    }
    catch (e) { if (request.current()) failure(e); }
    finally { request.finish(); if (readRequest.current === request) { readRequest.current = null; if (request.current()) setReading(false); } }
  }, [scope, schemeId, accept]);
  useEffect(() => { void read(); return () => { readRequest.current?.abort(); }; }, [read, revision, inputRevision]);
  const running = !!view?.batches.some(batch => batch.jobs.some(job => isActiveJob(job.status)));
  useEffect(() => {
    if (!running || reading || phase || denied) return;
    const timer = window.setTimeout(() => { void read(); }, 2500);
    return () => window.clearTimeout(timer);
  }, [running, reading, phase, denied, view, stale, read]);
  useEffect(() => {
    const online = () => { if (!mutation.current) void read(); };
    window.addEventListener('online', online); return () => window.removeEventListener('online', online);
  }, [read]);
  const parentBlocked = () => Object.values(live.current.parentBlocked).some(Boolean);
  const currentInput = () => known.current?.inputRevision === live.current.inputRevision && (known.current?.revision ?? -1) >= live.current.revision;
  const canWrite = () => scope.isCurrent() && !mutation.current && !parentBlocked() && !staleRef.current && !!known.current && currentInput();
  const begin = (next: Phase, recovery = false) => {
    if (recovery ? !scope.isCurrent() || mutation.current || parentBlocked() || denied : !canWrite()) return null;
    mutation.current = true; setPhase(next); setError(''); setNotice('');
    readRequest.current?.abort(); readRequest.current = null; setReading(false);
    return scope.begin();
  };
  const finish = (request: ReturnType<typeof scope.begin>) => {
    request.finish(); if (request.current()) { mutation.current = false; setPhase(''); }
  };
  const submit = async (body: SubmitSamples, retry = false) => {
    if ((!retry && pending.current) || (retry && body !== pending.current)) return;
    const request = begin('submit', retry);
    if (!request) return;
    pending.current = body; setAttempt(body);
    try {
      const result = await submitSamples(schemeId, body, request.signal);
      if (request.current()) { accept(result.view); pending.current = null; setAttempt(null); setNotice('试样轮次已提交。下方按服务器记录逐张更新，关闭页面不会取消任务。'); }
    } catch (e) {
      if (request.current()) {
        const status = responseStatus(e);
        if (!status || status >= 500 || status === 408) setError('提交结果未知。已保留原请求标识和全部参数；请先查询提交结果，不会自动重发。');
        else { pending.current = null; setAttempt(null); failure(e); }
      }
    } finally { finish(request); }
  };
  const lookup = async () => {
    const body = pending.current; if (!body) return;
    const request = begin('lookup', true); if (!request) return;
    try {
      const result = await findSampleRequest(schemeId, body.requestKey, request.signal);
      if (request.current()) { accept(result.view); pending.current = null; setAttempt(null); setNotice('已找到原请求，已恢复服务器上的试样记录。'); }
    } catch (e) {
      if (request.current()) {
        const status = responseStatus(e);
        if (status === 401 || status === 403) failure(e);
        else setError(status === 404 ? '尚未找到此请求；不代表未执行。可以继续查询，或明确使用原请求标识重试。' : sampleError(e));
      }
    } finally { finish(request); }
  };
  const select = async (job: SampleJob) => {
    if (!canWrite() || pending.current || job.status !== 'succeeded' || !job.result) return;
    const snapshot = known.current!;
    const batch = snapshot.batches.find(item => item.jobs.some(item => item.id === job.id));
    if (!batch || batch.stale || batch.inputRevision !== live.current.inputRevision || !snapshot.directionChoiceId) return;
    const request = begin('select'); if (!request) return;
    try {
      const result = await selectSample(schemeId, snapshot.revision, job.id, request.signal);
      if (request.current()) {
        accept(result); setNotice('试样已采用；仅解锁整套配置准备，整套生成尚未实现。产品基准图保持不变。');
        // The parent checks live dirty/edit epochs before read(true); do not send a replacement draft.
        await live.current.onWorkspaceChanged();
      }
    } catch (e) { if (request.current()) failure(e); }
    finally { finish(request); }
  };
  const reconcile = async (jobId: string, note: string) => {
    if (!canWrite() || !useUserStore.getState().roles.includes('admin') || !known.current?.canReconcile || [...note.trim()].length < 12) return false;
    const request = begin('reconcile'); if (!request) return false;
    let success = false;
    try {
      const response = await reconcileSampleJob(jobId, note.trim(), request.signal);
      if (request.current() && response.success === true) { success = true; setNotice('已释放经人工核对的未知占位；没有重新请求模型。'); }
    } catch (e) { if (request.current()) failure(e); }
    finally { finish(request); }
    if (success && scope.isCurrent()) await read();
    return success && scope.isCurrent();
  };
  return { scope, view, reading, phase, stale, denied, error, notice, attempt, read, submit, lookup, select, reconcile,
    blocked: Object.values(props.parentBlocked).some(Boolean) || stale || denied || reading || !!phase || !view
      || view.inputRevision !== inputRevision || view.revision < revision };
}
