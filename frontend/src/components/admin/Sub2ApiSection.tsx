import { useCallback, useEffect, useState } from 'react';
import { Eye, EyeOff, Plus, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { ImportSub2ApiModelPayload, Sub2ApiCatalogItem, Sub2ApiSyncConfig, getSub2ApiSyncConfig, importSub2ApiModel, syncSub2ApiModels } from '../../api';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import { capabilitiesForProtocol, protocolCapabilityLabels, LANGUAGE_API_PROTOCOL_OPTIONS, ProviderGroup, suggestedVideoApiProtocol } from './providerModels';

export function Sub2ApiSection({ onImported }: { onImported: (group: ProviderGroup) => void }) {
  const [config, setConfig] = useState<Sub2ApiSyncConfig>({ baseUrl: '', adminKey: '', adminKeyConfigured: false, userId: 1, models: [], catalog: [] });
  const [showKey, setShowKey] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [group, setGroup] = useState<ProviderGroup>('language');
  const [protocol, setProtocol] = useState<ImportSub2ApiModelPayload['apiProtocol']>('openai-messages');
  const [warnings, setWarnings] = useState<string[]>([]);
  const request = useAdminRequest('Sub2API 配置加载失败');
  const syncing = useAdminRequest('Sub2API 模型同步失败');
  const importing = useAdminRequest('Sub2API 模型导入失败');
  const { run: runLoad } = request;
  const load = useCallback(() => runLoad(getSub2ApiSyncConfig, setConfig), [runLoad]);
  useEffect(() => { void load(); }, [load]);
  const selected = config.catalog.find(item => item.id === selectedId);
  const labels = { language: '语言模型', text: '语言模型', multimodal: '语言模型', image: '绘图模型', video: '视频模型' };
  const changeGroup = (next: ProviderGroup, model = selected?.model || '') => { setGroup(next); setProtocol(next === 'language' ? 'openai-messages' : next === 'image' ? 'openai-images' : suggestedVideoApiProtocol(model)); };
  const select = (item: Sub2ApiCatalogItem) => { setSelectedId(item.id); changeGroup(item.suggestedGroup === 'text' || item.suggestedGroup === 'multimodal' ? 'language' : item.suggestedGroup, item.model); };
  const sync = () => syncing.run(async () => {
    if (!config.baseUrl.trim()) throw new Error('请填写 Sub2API Base URL');
    if (!config.adminKey.trim() && !config.adminKeyConfigured) throw new Error('请填写 Sub2API 管理 Key');
    return syncSub2ApiModels({ baseUrl: config.baseUrl.trim(), apiKey: config.adminKey, userId: config.userId });
  }, result => {
    request.invalidate(); setConfig(current => ({ ...current, adminKey: '', adminKeyConfigured: true, models: result.models, catalog: result.catalog }));
    setSelectedId(''); setWarnings(result.warnings);
    toast.success(`已从 ${result.activeKeyCount} 个启用 Key 同步 ${result.models.length} 个模型、${result.catalog.length} 个候选${result.failedKeyCount ? `，${result.failedKeyCount} 个 Key 拉取失败` : ''}`);
  });
  const importSelected = () => importing.run(async () => {
    if (!selected) throw new Error('请先选择一个模型候选');
    const derived = capabilitiesForProtocol(protocol, group);
    return importSub2ApiModel({
      bindingId: selected.id, group, apiProtocol: protocol,
      textToImage: derived.textToImage, imageToImage: derived.imageToImage, strength: derived.strength,
      ...(derived.maskEditing === undefined ? {} : { maskEditing: derived.maskEditing }),
      textToVideo: derived.textToVideo === true, imageToVideo: derived.imageToVideo === true, keyframes: derived.keyframes === true,
    });
  }, result => {
    toast.success(`${result.model} 已添加到${labels[result.group]}`);
    onImported(result.group === 'text' || result.group === 'multimodal' ? 'language' : result.group);
  });
  const busy = syncing.loading || importing.loading;
  const filtered = config.catalog.filter(item => !search.trim() || `${item.model} ${item.keyName}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <div className="space-y-4">
    <RequestFeedback request={request} label="Sub2API 配置" onRetry={() => void load()} />
    <section className="card space-y-4 p-5 sm:p-6"><header className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border/60 pb-4"><div><h3 className="text-base font-semibold text-[var(--theme-text)]">Sub2API 模型中心</h3><p className="mt-1 text-xs leading-5">先同步全部候选，再确认模型板块和调用协议后导入。管理 Key 与运行 Key 始终仅在服务端使用。</p></div><span className="rounded-full border px-2.5 py-1 text-[11px]">{config.adminKeyConfigured ? `已配置 · ${config.models.length} 个模型 · ${config.catalog.length} 个候选` : '待配置'}</span></header>
      <fieldset disabled={busy || request.loading || !!request.error} className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_120px]"><label><span className="mb-1.5 block text-xs">Sub2API Base URL</span><input className="input-field font-mono text-sm" value={config.baseUrl} onChange={event => setConfig(current => ({ ...current, baseUrl: event.target.value }))} placeholder="https://api.example.com" autoComplete="url" /></label><label><span className="mb-1.5 block text-xs">用户 ID</span><input className="input-field text-sm" type="number" min={1} step={1} value={config.userId} onChange={event => setConfig(current => ({ ...current, userId: Math.max(1, Number(event.target.value) || 1) }))} /></label><label className="sm:col-span-2"><span className="mb-1.5 block text-xs">管理 Key</span><div className="relative"><input className="input-field pr-10 font-mono text-sm" type={showKey ? 'text' : 'password'} value={config.adminKey} onChange={event => setConfig(current => ({ ...current, adminKey: event.target.value }))} placeholder={config.adminKeyConfigured ? '留空使用已加密保存的管理 Key' : '输入 Sub2API 管理 Key'} autoComplete="new-password" data-lpignore="true" data-1p-ignore="true" /><button type="button" onClick={() => setShowKey(value => !value)} className="absolute right-3 top-1/2 -translate-y-1/2" aria-label={showKey ? '隐藏管理 Key' : '显示管理 Key'}>{showKey ? <EyeOff size={14} /> : <Eye size={14} />}</button></div></label><div className="flex justify-end sm:col-span-2"><button type="button" onClick={() => void sync()} className="btn-primary flex min-h-10 items-center gap-2 px-4 text-sm"><RefreshCw size={14} className={syncing.loading ? 'animate-spin' : ''} />{syncing.loading ? '同步中' : '同步模型目录'}</button></div></fieldset>
      <RequestFeedback request={syncing} label="Sub2API 同步" onRetry={() => void sync()} />
      {!!warnings.length && <div role="alert" className="text-xs text-amber-500">部分 Key 同步失败，可重试同步：{warnings.join('；')}</div>}
    </section>
    {!!config.catalog.length && <section className="card grid gap-5 p-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(320px,.8fr)] sm:p-6"><div className="min-w-0"><div className="mb-3 flex justify-between"><h3 className="font-semibold text-[var(--theme-text)]">模型候选</h3><span className="text-xs">{filtered.length}/{config.catalog.length}</span></div><input className="input-field mb-3 text-sm" value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索模型或 Key 名称" /><div className="max-h-[430px] space-y-1.5 overflow-y-auto pr-1">{filtered.map(item => <button key={item.id} type="button" disabled={busy} onClick={() => select(item)} className={`w-full rounded-md border px-3 py-2 text-left transition-colors ${selectedId === item.id ? 'border-[var(--theme-primary)] bg-[var(--theme-panel-strong)]' : 'border-surface-border/55'}`}><span className="block break-all font-mono text-xs text-[var(--theme-text)]">{item.model}</span><span className="mt-1 block text-[10px]">{item.keyName} · 建议：{labels[item.suggestedGroup]}</span></button>)}</div></div>
      <div className="min-w-0 border-t border-surface-border/60 pt-5 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0"><h3 className="font-semibold text-[var(--theme-text)]">导入设置</h3>{!selected ? <p className="mt-4 text-sm">请从左侧选择模型候选。相同模型可能由多个运行 Key 提供，可按 Key 名称分别选择。</p> : <fieldset disabled={busy} className="mt-4 space-y-4"><div className="rounded-md border border-surface-border/55 p-3"><span className="block break-all font-mono text-xs">{selected.model}</span><span className="mt-1 block text-[11px]">{selected.keyName}</span></div><label className="block"><span className="mb-1.5 block text-xs">目标板块</span><select className="input-field w-full text-sm" value={group} onChange={event => changeGroup(event.target.value as ProviderGroup)}>{(['language', 'image', 'video'] as const).map(value => <option key={value} value={value}>{labels[value]}</option>)}</select></label><label className="block"><span className="mb-1.5 block text-xs">调用协议</span><select className="input-field w-full text-sm" value={protocol} onChange={event => setProtocol(event.target.value as ImportSub2ApiModelPayload['apiProtocol'])}>{(group === 'language' ? LANGUAGE_API_PROTOCOL_OPTIONS : group === 'image' ? [{ value: 'openai-images', label: 'OpenAI Images' }, { value: 'openai-chat', label: 'OpenAI Chat 图像' }] : [{ value: 'openai-video', label: 'OpenAI / 通用视频' }, { value: 'grok-video', label: 'Grok / xAI Video' }, { value: 'gemini-video', label: 'Gemini Omni 原生视频' }, { value: 'agnes-video', label: 'Agnes / 开源视频' }]).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        <p className="text-[11px] text-[var(--theme-text-muted)]">能力按协议自动启用：{protocolCapabilityLabels(protocol, group).join(' · ') || '无'}</p>
        <button type="button" onClick={() => void importSelected()} className="btn-primary flex min-h-10 w-full items-center justify-center gap-2 text-sm">{importing.loading ? <RefreshCw size={14} className="animate-spin" /> : <Plus size={14} />}添加到{labels[group]}</button>
      </fieldset>}<RequestFeedback request={importing} label="Sub2API 导入" onRetry={() => void importSelected()} /></div>
    </section>}
  </div>;
}
