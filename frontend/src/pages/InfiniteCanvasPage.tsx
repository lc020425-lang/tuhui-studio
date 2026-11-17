import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, Layers, RefreshCw } from 'lucide-react';
import { usePublicSiteConfig } from '../hooks/usePublicSiteConfig';
import { PageToolbar } from '../components/layout/PageToolbar';

const DEFAULT_CANVAS_URL = 'https://canvas.best';

export function resolveInfiniteCanvasUrl(raw?: string): string {
  const trimmed = (raw || '').trim();
  return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : DEFAULT_CANVAS_URL;
}

export function InfiniteCanvasPage() {
  const { config, loading } = usePublicSiteConfig();
  const [reloadTick, setReloadTick] = useState(0);
  const enabled = config.infinite_canvas_enabled === 'true';
  const canvasUrl = resolveInfiniteCanvasUrl(config.infinite_canvas_url);

  return (
    <div className="page-fill flex flex-col bg-[var(--bg-inset)]">
      <PageToolbar>
        <div className="toolbar-actions flex items-center gap-2">
          {enabled && (
            <>
              <button
                type="button"
                onClick={() => setReloadTick(value => value + 1)}
                className="btn-ghost btn-sm h-8 rounded-full px-3"
                aria-label="刷新无限画布"
                title="重新加载画布"
              >
                <RefreshCw size={13} />
                <span className="hidden sm:inline">刷新画布</span>
              </button>
              <a
                href={canvasUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-primary btn-sm inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium"
              >
                <span>新窗口打开</span>
                <ExternalLink size={12} aria-hidden="true" />
              </a>
            </>
          )}
        </div>
      </PageToolbar>

      {!loading && !enabled ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="empty-state gallery-empty-panel w-full max-w-md rounded-2xl p-8">
            <span className="empty-state-icon"><Layers size={22} /></span>
            <p className="empty-state-title">无限画布暂未启用</p>
            <p className="empty-state-text">管理员可在「管理后台 → 站点设置 → 网络与接口」中勾选启用无限画布模块。</p>
            <Link to="/workspace" className="btn-primary btn-sm mt-2 rounded-full px-4">返回商品出图</Link>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col p-3 sm:p-4">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-panel)] shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line-subtle)] bg-[var(--bg-panel)] px-4 py-2 text-xs text-[var(--fg-muted)]">
              <div className="flex min-w-0 items-center gap-2">
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent-text)]">
                  <Layers size={12} aria-hidden="true" />
                </span>
                <span className="truncate font-mono text-[11.5px]" title={canvasUrl}>{canvasUrl}</span>
              </div>
              <span className="text-[11px] text-[var(--fg-subtle)]">若目标站点限制内嵌显示，可点击右上角「新窗口打开」使用</span>
            </div>
            {enabled ? (
              <iframe
                key={reloadTick}
                src={canvasUrl}
                title="无限画布"
                className="min-h-0 w-full flex-1 border-0 bg-[var(--bg-panel)]"
                allow="clipboard-read; clipboard-write; fullscreen"
                referrerPolicy="no-referrer-when-downgrade"
              />
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-[var(--fg-subtle)]">正在加载无限画布配置…</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
