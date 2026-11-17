import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';

export function adminError(error: unknown, fallback = '请求失败'): string {
  const data = (error as { response?: { data?: { error?: unknown; details?: unknown } } })?.response?.data;
  if (typeof data?.error === 'string' && data.error) {
    if (data.error === 'Invalid request' && error instanceof Error && error.message.startsWith('Invalid request:')) return error.message;
    return data.error;
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

/** One hook instance is one request lane. Other tabs/sections never share its epoch. */
export function useAdminRequest(fallback: string) {
  const lifecycle = useRef({ mounted: false, version: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const state = lifecycle.current;
    state.mounted = true;
    return () => { state.mounted = false; state.version += 1; };
  }, []);
  const invalidate = useCallback(() => {
    lifecycle.current.version += 1;
    if (lifecycle.current.mounted) { setLoading(false); setError(''); }
  }, []);
  const run = useCallback(async <T,>(load: (isCurrent: () => boolean) => Promise<T>, apply: (data: T) => void): Promise<boolean> => {
    const state = lifecycle.current;
    if (!state.mounted) return false;
    const version = ++state.version;
    const current = () => state.mounted && state.version === version;
    setLoading(true);
    setError('');
    try {
      const data = await load(current);
      if (!current()) return false;
      apply(data);
      return true;
    } catch (cause) {
      if (current()) setError(adminError(cause, fallback));
      return false;
    } finally {
      // A superseded request must not clear a newer request's spinner.
      if (current()) setLoading(false);
    }
  }, [fallback]);
  return { loading, error, run, invalidate };
}

export type AdminRequestState = ReturnType<typeof useAdminRequest>;

export function RequestFeedback({ request, label, onRetry }: {
  request: Pick<AdminRequestState, 'loading' | 'error'>;
  label: string;
  onRetry?: () => void;
}) {
  if (request.error) return <div role="alert" className="my-3 flex flex-wrap items-center gap-3 rounded-md border border-red-500/40 p-3 text-sm text-red-400">
    <span>{label}：{request.error}</span>
    {onRetry && <button type="button" onClick={onRetry} className="btn-ghost px-3 py-1 text-xs">重试{label}</button>}
  </div>;
  if (request.loading) return <div role="status" className="my-2 flex items-center gap-2 text-xs" style={{ color: 'var(--theme-text-muted)' }}><RefreshCw size={14} className="animate-spin" />{label}加载中...</div>;
  return null;
}
