import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { ExternalLink, Link2, Plus, RefreshCw, Save, ToggleLeft, ToggleRight, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { getAdminPromptLibrarySources, updateAdminPromptLibrarySources, updateAdminPromptLibraryFetchProxy, refreshAdminPromptLibrary, PromptLibrarySourceConfig, PromptLibrarySourceStatus, PromptLibraryFetchProxyConfig } from '../../api';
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
  const load = () => request.run(getAdminPromptLibrarySources, result => {
    setSources(result.sources); if (result.fetchProxy) setProxy(result.fetchProxy);
  });
  useEffect(() => { void load(); }, []);
  const save = () => saving.run(() => updateAdminPromptLibrarySources(sources), result => { setSources(result.sources); toast.success('提示词来源配置已保存'); });
  const saveProxy = () => savingProxy.run(() => updateAdminPromptLibraryFetchProxy(proxy), result => { setProxy(result.fetchProxy); toast.success(result.fetchProxy.enabled ? '已开启走代理拉取' : '已关闭走代理拉取'); });
  const refresh = () => refreshing.run(refreshAdminPromptLibrary, result => { setStatuses(result.sources); toast.success(`已刷新 ${result.total} 条提示词${result.partial ? '，部分来源失败' : ''}`); });
  const update = (id: string, patch: Partial<PromptLibrarySourceConfig>) => setSources(current => current.map(item => item.id === id ? { ...item, ...patch } : item));

  return <motion.div initial={false} className="max-w-5xl space-y-5">
    <div className="admin-page-heading"><div><h2>提示词库配置</h2><p className="mt-2 max-w-2xl text-sm">管理可直接选用的提示词数据源，JSON 数组中的每条记录至少包含 title 和 prompt。普通网页可从下方参考网站打开，复制提示词后粘贴到工作台。</p></div>
      <div className="flex gap-2"><button type="button" disabled={request.loading} onClick={() => setSources(current => [...current, { id: `custom-${Date.now()}`, name: '新提示词源', url: 'https://example.com/prompts.json', homepage: 'https://example.com', enabled: true, custom: true }])} className="btn-ghost flex items-center gap-2 px-3 py-2 text-sm"><Plus size={14} />新增来源</button><button type="button" disabled={saving.loading || request.loading || !!request.error} onClick={() => void save()} className="btn-primary flex items-center gap-2 px-3 py-2 text-sm"><Save size={14} />保存配置</button></div>
    </div>
    <RequestFeedback request={request} label="提示词库配置" onRetry={() => void load()} />
    <RequestFeedback request={saving} label="提示词来源" onRetry={() => void save()} />
    <PromptReferenceSection className="card p-5 sm:p-6" />
    <section className="card space-y-4 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-surface-border/60 pb-4"><div><h3 className="font-semibold">国内加速代理</h3><p className="mt-1 max-w-2xl text-xs">开启后，GitHub / raw.githubusercontent.com 来源会通过加速前缀拉取。自定义非 GitHub 来源仍直连。保存后请再点「刷新全部来源」。</p></div><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={proxy.enabled} onChange={event => setProxy(current => ({ ...current, enabled: event.target.checked }))} />走代理拉取</label></div>
      <label className="block"><span className="mb-1 block text-xs">加速前缀</span><input className="input-field h-9 font-mono text-xs" value={proxy.prefix} onChange={event => setProxy(current => ({ ...current, prefix: event.target.value }))} placeholder="https://ghfast.top/" /></label>
      <div className="flex items-center justify-between gap-3"><p className="text-xs">{proxy.enabled ? '已开启：GitHub 来源将走加速前缀' : '当前直连 GitHub'}</p><button type="button" disabled={savingProxy.loading || request.loading || !!request.error} onClick={() => void saveProxy()} className="btn-ghost flex items-center gap-2 px-3 py-2 text-xs"><Save size={13} />保存代理设置</button></div>
      <RequestFeedback request={savingProxy} label="拉取代理" onRetry={() => void saveProxy()} />
    </section>
    <section className="card space-y-4 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border/60 pb-4"><div><h3 className="font-semibold">来源列表</h3><p className="mt-1 text-xs">已启用来源会在用户端提示词库中自动拉取并缓存。</p></div><button type="button" disabled={refreshing.loading || saving.loading} onClick={() => void refresh()} className="btn-ghost flex items-center gap-2 px-3 py-2 text-xs"><RefreshCw size={13} className={refreshing.loading ? 'animate-spin' : ''} />刷新全部来源</button></div>
      <RequestFeedback request={refreshing} label="提示词刷新" onRetry={() => void refresh()} />
      {sources.map(source => {
        const status = statuses.find(item => item.id === source.id);
        return <div key={source.id} className="space-y-3 rounded-lg border border-surface-border/70 p-4">
          <div className="flex flex-wrap items-start gap-3"><Link2 size={16} /><div className="min-w-0 flex-1"><input className="input-field h-9 text-sm font-medium" value={source.name} onChange={event => update(source.id, { name: event.target.value })} maxLength={100} /><p className="mt-1 text-[11px]">{source.custom ? '自定义来源' : '内置来源，可编辑配置'}</p></div><button type="button" onClick={() => update(source.id, { enabled: !source.enabled })} className="btn-ghost flex items-center gap-1.5 px-2.5 py-1.5 text-xs">{source.enabled ? <ToggleRight size={15} /> : <ToggleLeft size={15} />}{source.enabled ? '已启用' : '已停用'}</button>{source.custom && <button type="button" onClick={() => setSources(current => current.filter(item => item.id !== source.id))} className="admin-icon-action danger" aria-label={`删除${source.name}`}><Trash2 size={15} /></button>}</div>
          <div className="grid gap-3 md:grid-cols-2"><label><span className="mb-1 block text-xs">提示词 JSON 地址</span><input className="input-field h-9 font-mono text-xs" value={source.url} onChange={event => update(source.id, { url: event.target.value })} /></label><label><span className="mb-1 block text-xs">项目主页</span><input className="input-field h-9 font-mono text-xs" value={source.homepage} onChange={event => update(source.id, { homepage: event.target.value })} /></label></div>
          {source.homepage && <a href={source.homepage} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs"><ExternalLink size={12} />来源主页</a>}
          {status && <div className="text-xs" role={status.lastError ? 'alert' : undefined}>{status.name} · {status.count} 条{status.lastError ? `：${status.lastError}` : ' · 已更新'}{status.stale ? ' · 使用缓存' : ''}{status.lastSuccessAt && ` · 最近成功 ${new Date(status.lastSuccessAt).toLocaleString()}`}</div>}
        </div>;
      })}
      {!sources.length && !request.loading && <p className="border-l-2 border-surface-border px-4 py-4 text-sm">暂无提示词来源，请新增一个来源或恢复默认来源。</p>}
    </section>
  </motion.div>;
}
