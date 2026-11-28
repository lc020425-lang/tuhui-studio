import { AlertTriangle, RefreshCw, Settings2 } from 'lucide-react';
import { Link, useInRouterContext } from 'react-router-dom';

export function formatCatalogError(error: unknown, fallback = '模型目录读取失败'): string {
  if (error && typeof error === 'object') {
    const response = (error as { response?: { status?: number; data?: { error?: unknown; message?: unknown } } }).response;
    const serverMsg = typeof response?.data?.error === 'string'
      ? response.data.error.trim()
      : typeof response?.data?.message === 'string'
        ? response.data.message.trim()
        : '';
    if (serverMsg) {
      return response?.status ? `HTTP ${response.status}：${serverMsg}` : serverMsg;
    }
    if (response?.status) {
      return `HTTP ${response.status}（服务端异常，请稍后重试或联系管理员检查后台渠道配置）`;
    }
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return fallback;
}

export function CatalogStatusAlert({
  kind,
  endpoint,
  capability,
  detail,
  retrying = false,
  onRetry,
}: {
  kind: 'error' | 'empty';
  endpoint: string;
  capability: string;
  detail?: string;
  retrying?: boolean;
  onRetry?: () => void;
}) {
  const inRouter = useInRouterContext();
  const isError = kind === 'error';

  return (
    <div
      role={isError ? 'alert' : 'status'}
      className={isError ? 'alert alert-danger text-xs leading-5' : 'alert alert-warning text-xs leading-5'}
    >
      <div className="flex items-start gap-2">
        <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-semibold">
            {isError ? `${capability}目录加载失败` : `暂无可用的${capability}模型`}
          </p>
          <p className="break-words opacity-90">
            {isError
              ? detail || '无法从服务端获取模型列表，请检查网络连接或后台渠道配置。'
              : detail || '目录接口已正常响应，但管理后台尚未启用支持该能力的渠道或模型列表为空。'}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px] opacity-85">
            <span>接口：<code>{endpoint}</code></span>
            <span>受影响能力：{capability}</span>
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            {onRetry && (
              <button
                type="button"
                className="text-link inline-flex items-center gap-1"
                disabled={retrying}
                onClick={onRetry}
              >
                <RefreshCw size={12} className={retrying ? 'animate-spin' : ''} aria-hidden="true" />
                <span>{retrying ? '正在重试…' : '重新加载'}</span>
              </button>
            )}
            {inRouter ? (
              <Link to="/admin" className="text-link inline-flex items-center gap-1">
                <Settings2 size={12} aria-hidden="true" />
                <span>前往管理后台检查配置</span>
              </Link>
            ) : (
              <span className="opacity-80">请联系管理员在「后台管理 → 模型渠道」核对配置</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
