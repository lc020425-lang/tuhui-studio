import { useState } from 'react';
import { CheckCircle2, Copy, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { OverlayPortal } from '../../common/OverlayPortal';
import {
  API_ENDPOINT_CATEGORIES,
  API_ENDPOINT_DOCS,
  type ApiEndpointCategory,
  type ApiEndpointDoc,
} from './apiEndpointCatalog';

/**
 * Comprehensive API endpoint reference & integration modal opened from the admin topbar `</> 接口` button.
 */
export function ApiEndpointInfoModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [category, setCategory] = useState<ApiEndpointCategory>('all');
  const [search, setSearch] = useState('');

  if (!open) return null;

  const baseUrl = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3001';
  const apiUrl = `${baseUrl}/api`;
  const catalogUrl = `${baseUrl}/api/config/catalog`;
  const q = search.trim().toLowerCase();
  const visibleEndpoints = API_ENDPOINT_DOCS.filter(item => {
    if (category !== 'all' && item.category !== category) return false;
    if (!q) return true;
    return `${item.method} ${item.path} ${item.title} ${item.summary} ${item.params}`.toLowerCase().includes(q);
  });

  const copyValue = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label}已复制`);
    } catch {
      toast.error('复制失败，请手动复制');
    }
  };

  const methodBadgeClass = (method: ApiEndpointDoc['method']) => {
    if (method === 'GET') return 'border-sky-500/30 bg-sky-500/12 text-sky-600 dark:text-sky-400';
    if (method === 'POST') return 'border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400';
    if (method === 'PUT') return 'border-amber-500/30 bg-amber-500/12 text-amber-600 dark:text-amber-400';
    return 'border-violet-500/30 bg-violet-500/12 text-violet-600 dark:text-violet-400';
  };

  return (
    <OverlayPortal>
      <div
        className="fixed inset-0 z-[125] flex items-center justify-center bg-black/55 p-3 sm:p-5 backdrop-blur-[2px]"
        onMouseDown={e => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="API 接口"
          className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border bg-[var(--bg-panel)] shadow-2xl"
          style={{ borderColor: 'var(--line)' }}
        >
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--line)] px-6 py-4">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-[var(--fg)]">API 接口与接入说明</h2>
                <span className="rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[var(--fg-muted)]">
                  {API_ENDPOINT_DOCS.length} 个核心端点
                </span>
              </div>
              <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">
                平台服务根地址、模型目录契约及各业务模块 REST / SSE 接口详细参数说明
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="app-icon-button h-8 w-8 rounded-full"
              aria-label="关闭接口信息"
            >
              <X size={16} />
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5 sm:p-6 text-xs">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {[
                { label: '基础服务地址', value: baseUrl, copyLabel: '基础服务地址', desc: '前端工作台与静态资源同源根地址' },
                { label: 'REST API 根端点', value: apiUrl, copyLabel: 'API 根端点', desc: '所有业务与管理接口统一前缀' },
                { label: '统一模型目录契约 (Schema v1)', value: catalogUrl, copyLabel: '模型目录地址', desc: '公开读取语言/绘图/视频模型与能力矩阵' },
              ].map(item => (
                <div
                  key={item.label}
                  className="flex flex-col justify-between gap-2 rounded-2xl border border-[var(--line)] bg-[var(--theme-panel-muted)] p-3.5"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--fg)]">{item.label}</span>
                      <button
                        type="button"
                        onClick={() => void copyValue(item.value, item.copyLabel)}
                        className="btn-ghost inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px]"
                      >
                        <Copy size={11} />
                        复制
                      </button>
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--fg-subtle)]">{item.desc}</p>
                  </div>
                  <p className="truncate rounded-xl border border-[var(--line)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--fg)]" title={item.value}>
                    {item.value}
                  </p>
                </div>
              ))}
            </div>

            <div className="rounded-2xl border border-[var(--line)] bg-[var(--theme-panel-muted)] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--fg)]">支持上游通道协议与媒体管线</span>
                <span className="font-mono text-[11px] text-[var(--fg-subtle)]">Header: Authorization: Bearer &lt;TOKEN&gt;</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {[
                  'OpenAI /v1/chat/completions & /v1/responses',
                  'OpenAI /v1/images/generations & /edits',
                  'Anthropic /v1/messages',
                  'Google Gemini /v1beta generateContent',
                  'Grok / Agnes 异步视频协议 (480p / 720p)',
                  'Sharp Lanczos3 超分补齐',
                ].map(cap => (
                  <span
                    key={cap}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--bg-panel)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--fg)]"
                  >
                    <CheckCircle2 size={11} className="text-emerald-500" />
                    {cap}
                  </span>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="接口分类筛选">
                  {API_ENDPOINT_CATEGORIES.map(item => {
                    const active = category === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setCategory(item.id)}
                        className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                          active
                            ? 'border-[var(--accent-line)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                            : 'border-[var(--line)] bg-[var(--bg-panel)] text-[var(--fg-muted)] hover:text-[var(--fg)]'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="search"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  placeholder="搜索接口路径、名称或参数…"
                  aria-label="搜索接口说明"
                  className="input-field settings-pill-input h-8 w-full sm:w-56 text-xs"
                />
              </div>

              <div className="space-y-2.5">
                {visibleEndpoints.map(ep => {
                  const fullEndpoint = `${baseUrl}${ep.path}`;
                  const curlText = ep.curl(baseUrl);
                  return (
                    <article
                      key={`${ep.method}-${ep.path}`}
                      className="rounded-2xl border border-[var(--line)] bg-[var(--bg-panel)] p-4 transition-colors hover:border-[var(--line-strong)]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold ${methodBadgeClass(ep.method)}`}>
                            {ep.method}
                          </span>
                          <code className="truncate font-mono text-xs font-semibold text-[var(--fg)]" title={ep.path}>
                            {ep.path}
                          </code>
                          <span className="font-medium text-[var(--fg)]">{ep.title}</span>
                          <span className="rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] text-[var(--fg-subtle)]">
                            {ep.auth}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void copyValue(fullEndpoint, `${ep.title}地址`)}
                            className="btn-ghost inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px]"
                          >
                            <Copy size={11} />
                            复制地址
                          </button>
                          <button
                            type="button"
                            onClick={() => void copyValue(curlText, `${ep.title} cURL`)}
                            className="btn-ghost inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px]"
                          >
                            <Copy size={11} />
                            复制 cURL
                          </button>
                        </div>
                      </div>

                      <p className="mt-2 leading-5 text-[var(--fg-muted)]">{ep.summary}</p>

                      <div className="mt-2.5 grid grid-cols-1 gap-2 rounded-xl border border-[var(--line-subtle)] bg-[var(--theme-panel-muted)] p-2.5 sm:grid-cols-2">
                        <div className="min-w-0">
                          <span className="text-[10.5px] font-semibold text-[var(--fg-subtle)]">请求参数</span>
                          <p className="mt-0.5 break-all font-mono text-[11px] leading-4 text-[var(--fg)]">{ep.params}</p>
                        </div>
                        <div className="min-w-0">
                          <span className="text-[10.5px] font-semibold text-[var(--fg-subtle)]">返回结构</span>
                          <p className="mt-0.5 break-all font-mono text-[11px] leading-4 text-[var(--fg)]">{ep.response}</p>
                        </div>
                      </div>
                    </article>
                  );
                })}
                {visibleEndpoints.length === 0 && (
                  <p className="rounded-2xl border border-dashed border-[var(--line)] py-8 text-center text-xs text-[var(--fg-subtle)]">
                    没有匹配的接口说明，请尝试切换分类或清空搜索词。
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--line)] px-6 py-3.5">
            <span className="text-[11px] text-[var(--fg-subtle)]">
              提示：用户接口与管理接口 Token 相互隔离，均通过 <code className="font-mono">Authorization: Bearer &lt;Token&gt;</code> 传递
            </span>
            <button type="button" onClick={onClose} className="btn-primary h-8 rounded-full px-4 text-xs">
              知道了
            </button>
          </div>
        </div>
      </div>
    </OverlayPortal>
  );
}
