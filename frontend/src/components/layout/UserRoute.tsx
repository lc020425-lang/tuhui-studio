import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { getCurrentUser } from '../../api';
import { useUserStore } from '../../store';

export function UserRoute() {
  const location = useLocation();
  const token = useUserStore(state => state.token);
  const permissions = useUserStore(state => state.permissions);
  const applyProfile = useUserStore(state => state.applyProfile);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [validatedToken, setValidatedToken] = useState<string | null>(null);
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const requestKey = token ? `${token}:${retryCount}` : '';
  const loading = Boolean(token && settledKey !== requestKey);

  useEffect(() => {
    if (!token) return;
    let disposed = false;
    const expectedToken = token;
    const currentRequestKey = `${expectedToken}:${retryCount}`;
    getCurrentUser()
      .then(profile => {
        if (!disposed && applyProfile(expectedToken, profile)) {
          setLoadError(null);
          setValidatedToken(expectedToken);
        }
      })
      .catch(error => {
        if (!disposed) {
          setValidatedToken(null);
          setLoadError(error instanceof Error ? error.message : '无法读取账号权限，请稍后重试');
        }
      })
      .finally(() => {
        if (!disposed) setSettledKey(currentRequestKey);
      });
    return () => { disposed = true; };
  }, [applyProfile, retryCount, token]);

  if (!token) {
    const redirect = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?redirect=${encodeURIComponent(redirect)}`} replace />;
  }
  if (loading) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-surface">
        <div className="h-10 w-10 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
      </div>
    );
  }
  if (!permissions || validatedToken !== token) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-surface px-4">
        <section className="glass w-full max-w-md rounded-lg p-6 text-center" role="alert">
          <h1 className="text-base font-semibold" style={{ color: 'var(--theme-text)' }}>账号权限加载失败</h1>
          <p className="mt-2 text-sm leading-6" style={{ color: 'var(--theme-text-muted)' }}>
            {loadError || '暂时无法确认当前账号权限，请重试。'}
          </p>
          <button
            type="button"
            onClick={() => setRetryCount(count => count + 1)}
            className="btn-primary mx-auto mt-5 flex min-h-10 items-center justify-center gap-2 px-4 text-sm"
          >
            <RefreshCw size={15} />
            重新加载
          </button>
        </section>
      </div>
    );
  }
  return <Outlet />;
}
