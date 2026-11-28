import { useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { ExternalLink, Globe2, Link2, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getAdminPromptLibrarySources,
  updateAdminPromptLibrarySources,
  updateAdminPromptLibraryFetchProxy,
  refreshAdminPromptLibrary,
  PromptLibrarySourceConfig,
  PromptLibrarySourceStatus,
  PromptLibraryFetchProxyConfig,
} from '../../api';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import { PromptReferenceSection } from '../common/PromptReferenceSection';

export function PromptLibraryTab() {
  const [sources, setSources] = useState<PromptLibrarySourceConfig[]>([]);
  const [statuses, setStatuses] = useState<PromptLibrarySourceStatus[]>([]);
  const [proxy, setProxy] = useState<PromptLibraryFetchProxyConfig>({ enabled: false, prefix: 'https://ghfast.top/' });
  const request = useAdminRequest('提示词库配置加载失败');
  const saving = useAdminRequest('保存提示词来源失败');
  const savingProxy = useAdminRequest('保存拉取代理失败');
  const refreshing = useAdminRequest('刷新提示词库失败');

  const { run: runLoad } = request;
  const load = useCallback(
    () =>
      runLoad(getAdminPromptLibrarySources, result => {
        setSources(result.sources);
        if (result.fetchProxy) setProxy(result.fetchProxy);
      }),
    [runLoad],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const save = () =>
    saving.run(
      () => updateAdminPromptLibrarySources(sources),
      result => {
        setSources(result.sources);
        toast.success('提示词来源配置已保存');
      },
    );
  const saveProxy = () =>
    savingProxy.run(
      () => updateAdminPromptLibraryFetchProxy(proxy),
      result => {
        setProxy(result.fetchProxy);
        toast.success(result.fetchProxy.enabled ? '已开启走代理拉取' : '已关闭走代理拉取');
      },
    );
  const refresh = () =>
    refreshing.run(refreshAdminPromptLibrary, result => {
      setStatuses(result.sources);
      toast.success(`已刷新 ${result.total} 条提示词${result.partial ? '，部分来源失败' : ''}`);
    });
  const update = (id: string, patch: Partial<PromptLibrarySourceConfig>) =>
    setSources(current => current.map(item => (item.id === id ? { ...item, ...patch } : item)));

  const enabledCount = sources.filter(item => item.enabled).length;

  return (
    <motion.div initial={false} className="prompt-library-page space-y-5">
      {/* Header + Top Pill Actions (chatgpt2api Console Style) */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[var(--fg)]">提示词库配置</h2>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[var(--fg-subtle)]">
            管理可直接选用的提示词数据源，JSON 数组中的每条记录至少包含{' '}
            <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px]">title</code> 和{' '}
            <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px]">prompt</code>。普通网页可从下方参考网站打开，复制提示词后粘贴到工作台。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={request.loading}
            onClick={() =>
              setSources(current => [
                ...current,
                {
                  id: `custom-${Date.now()}`,
                  name: '新提示词源',
                  url: 'https://example.com/prompts.json',
                  homepage: 'https://example.com',
                  enabled: true,
                  custom: true,
                },
              ])
            }
            className="btn-ghost inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium"
          >
            <Plus size={14} />
            新增来源
          </button>
          <button
            type="button"
            disabled={saving.loading || request.loading || !!request.error}
            onClick={() => void save()}
            className="btn-primary inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-semibold"
          >
            <Save size={13} />
            {saving.loading ? '保存中...' : '保存配置'}
          </button>
        </div>
      </div>

      <RequestFeedback request={request} label="提示词库配置" onRetry={() => void load()} />
      <RequestFeedback request={saving} label="提示词来源" onRetry={() => void save()} />

      {/* Top 2-Column Utility Grid: Accelerate Proxy + Reference Website */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Left Card: 国内加速代理 */}
        <section className="card flex flex-col justify-between gap-4 rounded-2xl p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 text-sky-600 dark:text-sky-400">
                <Globe2 size={15} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-[var(--fg)]">国内加速代理</h3>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--fg-subtle)]">
                  开启后 GitHub / <span className="font-mono">raw.githubusercontent.com</span> 来源会通过加速前缀拉取，非 GitHub 来源直连。保存后再点「刷新全部来源」。
                </p>
              </div>
            </div>
            <label className="settings-check-item inline-flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-full px-3 text-xs" style={{ minHeight: 32 }}>
              <input
                type="checkbox"
                checked={proxy.enabled}
                onChange={event => setProxy(current => ({ ...current, enabled: event.target.checked }))}
              />
              <span className="font-medium text-[var(--fg)]">走代理拉取</span>
            </label>
          </div>

          <div className="space-y-2.5">
            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-[var(--fg-muted)]">加速前缀</span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                <input
                  className="input-field settings-pill-input h-9 w-full font-mono text-xs"
                  value={proxy.prefix}
                  onChange={event => setProxy(current => ({ ...current, prefix: event.target.value }))}
                  placeholder="https://ghfast.top/"
                />
                <button
                  type="button"
                  disabled={savingProxy.loading || request.loading || !!request.error}
                  onClick={() => void saveProxy()}
                  className="btn-ghost inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full px-3.5 text-xs font-medium"
                >
                  <Save size={13} />
                  保存代理设置
                </button>
              </div>
            </label>
            <div className="flex items-center gap-2 text-xs">
              <span
                className={`inline-block h-2 w-2 rounded-full ${
                  proxy.enabled ? 'bg-emerald-500' : 'bg-[var(--fg-subtle)]/50'
                }`}
              />
              <span className={proxy.enabled ? 'font-medium text-emerald-600 dark:text-emerald-400' : 'text-[var(--fg-subtle)]'}>
                {proxy.enabled ? '已开启：GitHub 来源将走加速前缀' : '当前直连 GitHub'}
              </span>
            </div>
            <RequestFeedback request={savingProxy} label="拉取代理" onRetry={() => void saveProxy()} />
          </div>
        </section>

        {/* Right Card: 外部提示词参考 */}
        <PromptReferenceSection className="card flex flex-col justify-between rounded-2xl p-5" />
      </div>

      {/* Sources List Card */}
      <section className="card overflow-hidden rounded-2xl">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-[var(--fg)]">来源列表</h3>
                <span className="rounded-full border border-[var(--line)] bg-[var(--theme-panel-muted)] px-2.5 py-0.5 font-mono text-[11px] font-medium text-[var(--fg-muted)]">
                  已启用 {enabledCount} / 共 {sources.length} 项
                </span>
              </div>
              <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">已启用来源会在用户端提示词库中自动拉取并缓存。</p>
            </div>
          </div>
          <button
            type="button"
            disabled={refreshing.loading || saving.loading}
            onClick={() => void refresh()}
            className="btn-ghost inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium"
          >
            <RefreshCw size={13} className={refreshing.loading ? 'animate-spin' : ''} />
            刷新全部来源
          </button>
        </header>

        <div className="space-y-4 p-5">
          <RequestFeedback request={refreshing} label="提示词刷新" onRetry={() => void refresh()} />

          {sources.map(source => {
            const status = statuses.find(item => item.id === source.id);
            return (
              <div
                key={source.id}
                className="space-y-3.5 rounded-2xl border p-4 transition-colors"
                style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
              >
                {/* Row Top: Icon + Name Input + Origin Tag + Status/Homepage/Delete Actions */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
                    <span
                      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${
                        source.enabled
                          ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                          : 'border-[var(--line)] bg-[var(--bg-panel)] text-[var(--fg-subtle)]'
                      }`}
                    >
                      <Link2 size={14} aria-hidden="true" />
                    </span>
                    <input
                      className="input-field settings-pill-input settings-pill-surface h-9 min-w-[200px] flex-1 max-w-md text-sm font-semibold"
                      value={source.name}
                      onChange={event => update(source.id, { name: event.target.value })}
                      maxLength={100}
                      aria-label="来源名称"
                    />
                    <span className="shrink-0 rounded-full border border-[var(--line)] bg-[var(--bg-panel)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--fg-muted)]">
                      {source.custom ? '自定义来源' : '内置来源 · 可编辑'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {source.homepage && (
                      <a
                        href={source.homepage}
                        target="_blank"
                        rel="noreferrer"
                        className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs"
                      >
                        <span>来源主页</span>
                        <ExternalLink size={11} />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => update(source.id, { enabled: !source.enabled })}
                      className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
                        source.enabled
                          ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                          : 'border-[var(--line)] bg-[var(--bg-panel)] text-[var(--fg-subtle)] hover:text-[var(--fg)]'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-full ${
                          source.enabled ? 'bg-emerald-500' : 'bg-[var(--fg-subtle)]'
                        }`}
                      />
                      {source.enabled ? '已启用' : '已停用'}
                    </button>
                    {source.custom && (
                      <button
                        type="button"
                        onClick={() => setSources(current => current.filter(item => item.id !== source.id))}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-full text-rose-500 transition-colors hover:bg-rose-500/10"
                        aria-label={`删除${source.name}`}
                        title="删除此来源"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>

                {/* URL Fields Grid */}
                <div className="grid gap-3 md:grid-cols-2">
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-[var(--fg-muted)]">提示词 JSON 地址</span>
                    <input
                      className="input-field settings-pill-input settings-pill-surface h-9 font-mono text-xs"
                      value={source.url}
                      onChange={event => update(source.id, { url: event.target.value })}
                    />
                  </label>
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-[var(--fg-muted)]">项目主页</span>
                    <input
                      className="input-field settings-pill-input settings-pill-surface h-9 font-mono text-xs"
                      value={source.homepage}
                      onChange={event => update(source.id, { homepage: event.target.value })}
                    />
                  </label>
                </div>

                {/* Fetch Result Status Bar */}
                {status && (
                  <div
                    role={status.lastError ? 'alert' : undefined}
                    className={`rounded-xl border px-3 py-2 text-xs ${
                      status.lastError
                        ? 'border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    {status.name} · {status.count} 条
                    {status.lastError ? `：${status.lastError}` : ' · 已更新'}
                    {status.stale ? ' · 使用缓存' : ''}
                    {status.lastSuccessAt && ` · 最近成功 ${new Date(status.lastSuccessAt).toLocaleString()}`}
                  </div>
                )}
              </div>
            );
          })}

          {!sources.length && !request.loading && (
            <div className="rounded-2xl border border-dashed border-[var(--line)] px-4 py-10 text-center text-xs text-[var(--fg-subtle)]">
              暂无提示词来源，请点击右上角「新增来源」添加数据源。
            </div>
          )}
        </div>
      </section>
    </motion.div>
  );
}
