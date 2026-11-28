import { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { AlertCircle, CheckCircle2, ChevronDown, Key, Layers, Plus, RefreshCw, Save, Search, Sparkles, X } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  AdminLanguageProviderCatalog, createCustomProvider, deleteCustomProvider, deleteProvider,
  getAdminLanguageProviders, getAdminProviders, getSiteConfig, updateAdminLanguageDefault,
  updateCustomProvider, updateSiteConfig, upsertProvider,
} from '../../api';
import { notifyProviderCatalogUpdated } from '../../providerCatalogEvents';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import { ProviderDrawer } from './ProviderDrawer';
import { ProviderEditor } from './ProviderEditor';
import {
  PROVIDER_FILTER_LABELS, PROVIDER_GROUP_LABELS, ProviderGroup, ProviderRow, defaultApiProtocol,
  providerBelongsToGroup, providerConnectionSummary, providerGroupTags, providerIssues,
  providerModelSummary, providerProtocolShortLabel, uniqueModels,
} from './providerModels';

type Filter = 'all' | ProviderGroup;
type Entry = { row: ProviderRow; groups: ProviderGroup[] };
type Editing = { key: string; group: ProviderGroup; isNew: boolean };

const FILTERS: Filter[] = ['all', 'language', 'image', 'video'];
const draftRow = (group: ProviderGroup): ProviderRow => ({
  provider: '', displayName: '', kind: 'custom', apiKey: '', isActive: false,
  models: [], capabilities: {}, baseUrl: '', apiProtocol: defaultApiProtocol(group),
});

/** Merge the media and language catalogues so one provider is one row, tagged by capability. */
function buildEntries(providers: ProviderRow[], languageProviders: ProviderRow[]): Entry[] {
  const merged = new Map<string, { row: ProviderRow; groups: Set<ProviderGroup> }>();
  const absorb = (incoming: ProviderRow, groups: ProviderGroup[]) => {
    const existing = merged.get(incoming.provider);
    if (!existing) {
      merged.set(incoming.provider, { row: { ...incoming, models: [...incoming.models] }, groups: new Set(groups) });
      return;
    }
    groups.forEach(group => existing.groups.add(group));
    const capabilities = { ...existing.row.capabilities };
    for (const [model, caps] of Object.entries(incoming.capabilities || {})) {
      const previous = capabilities[model];
      capabilities[model] = { ...previous, ...caps, ...Object.fromEntries(['textToImage', 'imageToImage', 'strength', 'maskEditing', 'mask', 'textToVideo', 'imageToVideo', 'keyframes'].map(key => [key, previous?.[key as keyof typeof previous] === true || caps[key as keyof typeof caps] === true])) };
    }
    existing.row = {
      ...existing.row,
      models: uniqueModels([...existing.row.models, ...incoming.models]),
      capabilities,
      capabilityVerification: { ...existing.row.capabilityVerification, ...incoming.capabilityVerification },
      displayName: existing.row.displayName || incoming.displayName,
      baseUrl: existing.row.baseUrl || incoming.baseUrl,
      apiKeyConfigured: existing.row.apiKeyConfigured ?? incoming.apiKeyConfigured,
      apiKeyHint: existing.row.apiKeyHint || incoming.apiKeyHint,
      proxyConfigured: existing.row.proxyConfigured ?? incoming.proxyConfigured,
      isActive: existing.row.isActive || incoming.isActive,
    };
  };
  for (const row of providers) {
    const groups: ProviderGroup[] = [];
    if (providerBelongsToGroup(row, 'image')) groups.push('image');
    if (providerBelongsToGroup(row, 'video')) groups.push('video');
    absorb(row, groups);
  }
  for (const row of languageProviders) absorb(row, ['language']);
  return [...merged.values()].map(({ row, groups }) => ({ row, groups: providerGroupTags(row, groups) }));
}

export function ProvidersTab() {
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [catalog, setCatalog] = useState<AdminLanguageProviderCatalog>({ providers: [], defaultModel: '', models: [], labels: {} });
  const [config, setConfig] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<Editing | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [defaultsOpen, setDefaultsOpen] = useState(false);
  const mediaRequest = useAdminRequest('模型提供商加载失败');
  const languageRequest = useAdminRequest('语言供应商加载失败');
  const configRequest = useAdminRequest('默认生图模型加载失败');
  const defaultSave = useAdminRequest('默认生图模型保存失败');
  const languageDefaultSave = useAdminRequest('默认语言模型保存失败');

  const { run: runMedia } = mediaRequest;
  const { run: runLanguage } = languageRequest;
  const { run: runConfig } = configRequest;
  const loadMedia = useCallback(() => runMedia(getAdminProviders, setProviders), [runMedia]);
  const loadLanguage = useCallback(() => runLanguage(getAdminLanguageProviders, setCatalog), [runLanguage]);
  const loadConfig = useCallback(() => runConfig(getSiteConfig, setConfig), [runConfig]);
  useEffect(() => { void loadMedia(); void loadLanguage(); void loadConfig(); }, [loadMedia, loadLanguage, loadConfig]);

  const entries = useMemo(() => buildEntries(providers, catalog.providers), [providers, catalog.providers]);
  const query = search.trim().toLowerCase();
  const visible = useMemo(() => entries
    .filter(entry => filter === 'all' || entry.groups.includes(filter))
    .filter(entry => !query || [entry.row.displayName, entry.row.provider, ...entry.row.models]
      .some(value => (value || '').toLowerCase().includes(query)))
    .sort((a, b) => Number(b.row.isActive) - Number(a.row.isActive)
      || (a.row.displayName || a.row.provider).localeCompare(b.row.displayName || b.row.provider, 'zh-CN')),
  [entries, filter, query]);

  const enabledCount = entries.filter(entry => entry.row.isActive).length;
  const pendingCount = entries.filter(entry => providerIssues(entry.row).length > 0).length;

  const refreshAll = () => { void loadMedia(); void loadLanguage(); notifyProviderCatalogUpdated(); };

  const saveProvider = async (provider: ProviderRow) => {
    if (provider.kind === 'custom') {
      const payload = {
        displayName: provider.displayName || '', apiKey: provider.apiKey, isActive: provider.isActive,
        ...(provider.clearApiKey === undefined ? {} : { clearApiKey: provider.clearApiKey }),
        models: provider.models, capabilities: provider.capabilities || {}, capabilityVerification: provider.capabilityVerification || {}, baseUrl: provider.baseUrl || '',
        apiProtocol: provider.apiProtocol || 'openai-images', proxyUrl: provider.proxyUrl, clearProxyUrl: provider.clearProxyUrl,
        ...(provider.imagePresets === undefined ? {} : { imagePresets: provider.imagePresets }),
      };
      if (provider.provider) await updateCustomProvider(provider.provider, payload);
      else await createCustomProvider(payload);
    } else {
      await upsertProvider(provider.provider, {
        apiKey: provider.apiKey, isActive: provider.isActive, models: provider.models, baseUrl: provider.baseUrl,
        capabilities: provider.capabilities, capabilityVerification: provider.capabilityVerification,
        ...(provider.clearApiKey === undefined ? {} : { clearApiKey: provider.clearApiKey }),
        ...(provider.imagePresets === undefined ? {} : { imagePresets: provider.imagePresets }),
        ...(provider.provider === 'gemini' ? { proxyUrl: provider.proxyUrl, clearProxyUrl: provider.clearProxyUrl } : {}),
      });
    }
  };
  const removeProvider = async (provider: ProviderRow) => {
    if (!provider.provider) return;
    if (provider.kind === 'custom') await deleteCustomProvider(provider.provider);
    else await deleteProvider(provider.provider);
  };

  const openEntry = (entry: Entry, group?: ProviderGroup) => {
    setEditorDirty(false);
    setEditing({ key: entry.row.provider, group: group || (filter !== 'all' && entry.groups.includes(filter) ? filter : entry.groups[0] || 'image'), isNew: false });
  };
  const startCreate = () => {
    setEditorDirty(false);
    setEditing({ key: '', group: filter === 'all' ? 'image' : filter, isNew: true });
  };
  const closeEditor = () => {
    if (editorDirty && !window.confirm('有未保存的修改，确定关闭编辑面板？')) return;
    setEditing(null);
    setEditorDirty(false);
  };

  const editingRow = editing ? (editing.isNew ? draftRow(editing.group) : entries.find(entry => entry.row.provider === editing.key)?.row) : undefined;

  const defaultProviders = entries
    .map(entry => ({ ...entry.row, models: entry.row.models.filter(model => entry.row.capabilities?.[model]?.textToImage !== false) }))
    .filter(row => row.isActive && row.models.length);
  const saveDefault = () => defaultSave.run(async () => {
    const providerName = config.default_provider?.trim() || '';
    const model = config.default_model?.trim() || '';
    if (Boolean(providerName) !== Boolean(model)) throw new Error('请选择完整的默认提供商和模型');
    const provider = defaultProviders.find(item => item.provider === providerName);
    if (providerName && !provider?.models.includes(model)) throw new Error('默认模型必须来自已启用的提供商');
    await updateSiteConfig({ default_provider: providerName, default_model: model });
  }, () => { toast.success(config.default_provider ? '默认模型已保存' : '已清除默认模型'); notifyProviderCatalogUpdated(); });
  const saveLanguageDefault = () => languageDefaultSave.run(
    () => updateAdminLanguageDefault(catalog.defaultModel),
    () => { toast.success('默认语言模型已保存'); void loadLanguage(); notifyProviderCatalogUpdated(); },
  );

  const filterCounts: Record<Filter, number> = {
    all: entries.length,
    language: entries.filter(e => e.groups.includes('language')).length,
    image: entries.filter(e => e.groups.includes('image')).length,
    video: entries.filter(e => e.groups.includes('video')).length,
  };

  return <motion.div initial={false} className="providers-page space-y-5">
    {/* Header + Action Pills (chatgpt2api Console Style) */}
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-[var(--fg)]">API 配置</h2>
        <p className="mt-1 text-xs text-[var(--fg-subtle)]">管理模型通道、连接凭据与可用模型。一个通道可以同时提供语言、绘图和视频能力。</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={mediaRequest.loading || languageRequest.loading}
          onClick={refreshAll}
          className="btn-ghost inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs"
          aria-label="刷新通道列表"
          title="刷新通道与模型目录"
        >
          <RefreshCw size={13} className={mediaRequest.loading || languageRequest.loading ? 'animate-spin' : ''} />
          <span>刷新列表</span>
        </button>
        <button
          type="button"
          onClick={startCreate}
          className="btn-primary inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-semibold"
        >
          <Plus size={14} />
          新增通道
        </button>
      </div>
    </div>

    {/* 3-Column Spaced KPI Summary Strip */}
    <div className="admin-provider-metrics">
      <div className="accounts-kpi-card">
        <div className="flex items-start justify-between gap-2">
          <span className="text-xs font-medium text-[var(--fg-subtle)]">通道总数</span>
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-blue-500/12 text-blue-600 dark:text-blue-400">
            <Layers size={16} aria-hidden="true" />
          </span>
        </div>
        <p className="mt-2 font-mono text-2xl font-bold tracking-tight tabular-nums text-[var(--fg)]">{entries.length}</p>
        <p className="mt-1 text-[11.5px] text-[var(--fg-subtle)]">语言、绘图、视频统一管理</p>
      </div>

      <div className="accounts-kpi-card">
        <div className="flex items-start justify-between gap-2">
          <span className="text-xs font-medium text-[var(--fg-subtle)]">已启用</span>
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 size={16} aria-hidden="true" />
          </span>
        </div>
        <p className="mt-2 font-mono text-2xl font-bold tracking-tight tabular-nums text-[var(--fg)]">{enabledCount}</p>
        <p className="mt-1 text-[11.5px] text-[var(--fg-subtle)]">工作台可以选择这些通道</p>
      </div>

      <div className="accounts-kpi-card">
        <div className="flex items-start justify-between gap-2">
          <span className="text-xs font-medium text-[var(--fg-subtle)]">待处理</span>
          <span
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
              pendingCount > 0
                ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
                : 'bg-[var(--bg-subtle)] text-[var(--fg-subtle)]'
            }`}
          >
            <AlertCircle size={16} aria-hidden="true" />
          </span>
        </div>
        <p
          className={`mt-2 font-mono text-2xl font-bold tracking-tight tabular-nums ${
            pendingCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-[var(--fg)]'
          }`}
        >
          {pendingCount}
        </p>
        <p className="mt-1 text-[11.5px] text-[var(--fg-subtle)]">
          {pendingCount ? '缺 Key、缺 Base URL 或未选模型' : '没有阻塞项'}
        </p>
      </div>
    </div>

    {/* Segmented Filter Tabs + Pill Search Bar */}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="accounts-segmented-tabs" role="group" aria-label="按能力筛选">
        {FILTERS.map(value => (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            aria-current={filter === value ? 'true' : undefined}
            className={filter === value ? 'active' : ''}
            onClick={() => setFilter(value)}
          >
            <span>{value === 'all' ? '全部' : PROVIDER_FILTER_LABELS[value]}</span>
            <small
              aria-hidden="true"
              className={`inline-flex min-w-[18px] h-[18px] items-center justify-center rounded-full px-1.5 text-[10.5px] font-mono ${
                filter === value
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'bg-[var(--bg-panel)] text-[var(--fg-muted)]'
              }`}
            >
              {filterCounts[value]}
            </small>
          </button>
        ))}
      </div>

      <label className="relative min-w-[220px] flex-1 sm:w-64 sm:flex-none">
        <Search size={14} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--fg-subtle)]" aria-hidden="true" />
        <input
          className="input-field settings-pill-input settings-pill-surface h-9 w-full pl-9 pr-8 text-xs"
          value={search}
          onChange={event => setSearch(event.target.value)}
          maxLength={64}
          placeholder="搜索名称或模型"
          aria-label="搜索通道"
        />
        {search && (
          <button
            type="button"
            onClick={() => setSearch('')}
            className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--fg-subtle)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            aria-label="清空搜索"
          >
            <X size={12} />
          </button>
        )}
      </label>
    </div>

    <RequestFeedback request={mediaRequest} label="模型提供商" onRetry={() => void loadMedia()} />
    <RequestFeedback request={languageRequest} label="语言供应商" onRetry={() => void loadLanguage()} />

    {/* Channel Cards List */}
    <section className="card admin-provider-list" aria-label="通道列表">
      {visible.map(entry => {
        const issues = providerIssues(entry.row);
        const name = entry.row.displayName || entry.row.provider || '未命名通道';
        const verifiedCount = entry.row.models.filter(
          model => entry.row.capabilityVerification?.[model]?.status === 'verified',
        ).length;
        const shortId = entry.row.provider
          ? entry.row.provider.startsWith('custom-') && entry.row.provider.length > 16
            ? `custom-${entry.row.provider.slice(-6)}`
            : entry.row.provider
          : '待创建';
        return (
          <div
            key={entry.row.provider}
            className="admin-provider-row"
            onClick={event => {
              if ((event.target as HTMLElement).closest('button')) return;
              openEntry(entry);
            }}
          >
            <span className={'admin-provider-avatar' + (entry.row.isActive ? ' is-on' : '')} aria-hidden="true">
              {name.slice(0, 1).toUpperCase()}
            </span>

            <div className="admin-provider-cell">
              <div className="admin-provider-row-title">
                <h3 className="admin-provider-name">
                  <button type="button" onClick={() => openEntry(entry)}>
                    {name}
                  </button>
                </h3>
                <span className="admin-provider-id" title={entry.row.provider || '待创建'}>
                  {shortId}
                </span>
                {entry.groups.map(group => (
                  <span key={group} className={'admin-capability-chip is-' + group}>
                    {PROVIDER_GROUP_LABELS[group]}
                  </span>
                ))}
                {(() => {
                  const protoTag = providerProtocolShortLabel(entry.row, entry.groups);
                  return protoTag ? (
                    <span className="inline-flex items-center rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--fg-muted)]">
                      {protoTag}
                    </span>
                  ) : null;
                })()}
                {entry.groups.includes('language') && (
                  <span
                    className={
                      'admin-verify-chip' +
                      (entry.row.models.length > 0 && verifiedCount === entry.row.models.length ? ' is-full' : '')
                    }
                  >
                    {verifiedCount}/{entry.row.models.length} 个模型有验证记录
                  </span>
                )}
                {issues.map(issue => (
                  <span key={issue.code} className="admin-issue-chip">
                    {issue.label}
                  </span>
                ))}
              </div>
              <p className="admin-provider-row-meta">
                <span className="admin-provider-models">{providerModelSummary(entry.row)}</span>
                <span className="admin-provider-connection">{providerConnectionSummary(entry.row)}</span>
              </p>
            </div>

            <span className={'admin-provider-state-pill' + (entry.row.isActive ? ' is-on' : '')}>
              <span className={'admin-provider-dot' + (entry.row.isActive ? ' is-on' : '')} aria-hidden="true" />
              {entry.row.isActive ? '已启用' : '已停用'}
            </span>
            <button
              type="button"
              className="btn-ghost h-8 shrink-0 rounded-full px-3.5 text-xs font-medium"
              onClick={() => openEntry(entry)}
            >
              编辑
            </button>
          </div>
        );
      })}
      {!visible.length && !mediaRequest.loading && !languageRequest.loading && (
        <div className="admin-provider-empty">
          <Key size={28} aria-hidden="true" />
          <p>{entries.length ? '没有匹配当前筛选的通道' : '还没有配置任何通道'}</p>
          <span>{entries.length ? '调整能力筛选或搜索关键词。' : '点击右上角「新增通道」即可创建模型通道。'}</span>
        </div>
      )}
    </section>

    {/* Default Channels Accordion Card */}
    <section className="card admin-provider-extra">
      <button
        type="button"
        className="admin-provider-extra-head"
        aria-expanded={defaultsOpen}
        onClick={() => setDefaultsOpen(value => !value)}
      >
        <div className="flex items-center gap-3">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)]">
            <Sparkles size={15} aria-hidden="true" />
          </span>
          <div>
            <strong>默认通道</strong>
            <p>工作台默认选中的语言与绘图模型，属于全局策略。</p>
          </div>
        </div>
        <div className="flex items-center gap-2.5">
          {(catalog.defaultModel || config.default_model) && (
            <span className="hidden rounded-full border border-[var(--line)] bg-[var(--theme-panel-muted)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--fg-muted)] md:inline-flex">
              {[catalog.defaultModel ? `语言: ${catalog.labels[catalog.defaultModel] || catalog.defaultModel}` : '', config.default_model ? `绘图: ${config.default_model}` : ''].filter(Boolean).join(' · ')}
            </span>
          )}
          <ChevronDown size={16} className={'admin-provider-chevron' + (defaultsOpen ? ' is-open' : '')} aria-hidden="true" />
        </div>
      </button>
      {defaultsOpen && (
        <div className="admin-provider-extra-body pt-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Left Card: 默认语言模型 */}
            <div
              className="flex flex-col justify-between gap-3.5 rounded-2xl border p-4"
              style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
            >
              <div>
                <strong className="text-sm font-semibold text-[var(--fg)]">默认语言模型</strong>
                <p className="mt-1 text-xs text-[var(--fg-subtle)]">工作台、产品分析与文案默认使用此模型。</p>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                <select
                  className="input-field settings-pill-input h-9 w-full text-xs"
                  aria-label="默认语言模型"
                  value={catalog.defaultModel}
                  onChange={event => setCatalog(current => ({ ...current, defaultModel: event.target.value }))}
                >
                  <option value="">自动选择第一个可用模型</option>
                  {catalog.models.map(model => (
                    <option key={model} value={model}>
                      {catalog.labels[model] || model}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={languageDefaultSave.loading || languageRequest.loading || !!languageRequest.error}
                  onClick={() => void saveLanguageDefault()}
                  className="btn-primary inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full px-4 text-xs font-semibold"
                >
                  <Save size={13} />
                  保存语言默认
                </button>
              </div>
              <RequestFeedback request={languageDefaultSave} label="默认语言模型" onRetry={() => void saveLanguageDefault()} />
            </div>

            {/* Right Card: 默认生图模型 */}
            <div
              className="flex flex-col justify-between gap-3.5 rounded-2xl border p-4"
              style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
            >
              <div>
                <strong className="text-sm font-semibold text-[var(--fg)]">默认生图模型</strong>
                <p className="mt-1 text-xs text-[var(--fg-subtle)]">用户进入工作台时默认选中的供应商与绘图模型。</p>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center">
                <select
                  className="input-field settings-pill-input h-9 w-full text-xs"
                  aria-label="默认生图提供商"
                  value={config.default_provider ?? ''}
                  onChange={event => {
                    const name = event.target.value;
                    setConfig(current => ({
                      ...current,
                      default_provider: name,
                      default_model: defaultProviders.find(item => item.provider === name)?.models[0] || '',
                    }));
                  }}
                >
                  <option value="">不设置默认模型</option>
                  {defaultProviders.map(provider => (
                    <option key={provider.provider} value={provider.provider}>
                      {provider.displayName || provider.provider}
                    </option>
                  ))}
                </select>
                <select
                  className="input-field settings-pill-input h-9 w-full text-xs"
                  aria-label="默认生图模型"
                  value={config.default_model ?? ''}
                  disabled={!config.default_provider}
                  onChange={event => setConfig(current => ({ ...current, default_model: event.target.value }))}
                >
                  {!config.default_provider && <option value="">先选择提供商</option>}
                  {defaultProviders
                    .find(item => item.provider === config.default_provider)
                    ?.models.map(model => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  disabled={
                    defaultSave.loading ||
                    configRequest.loading ||
                    !!configRequest.error ||
                    mediaRequest.loading ||
                    !!mediaRequest.error
                  }
                  onClick={() => void saveDefault()}
                  className="btn-primary inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full px-4 text-xs font-semibold"
                >
                  <Save size={13} />
                  保存生图默认
                </button>
              </div>
              <RequestFeedback request={configRequest} label="默认生图配置" onRetry={() => void loadConfig()} />
              <RequestFeedback request={defaultSave} label="默认生图模型" onRetry={() => void saveDefault()} />
            </div>
          </div>
        </div>
      )}
    </section>

    {editing && editingRow && (
      <ProviderDrawer
        open
        onClose={closeEditor}
        label={editing.isNew ? '新增通道' : `编辑通道 ${editingRow.displayName || editingRow.provider}`}
      >
        <ProviderEditor
          key={`${editing.key}:${editing.group}`}
          initial={editingRow}
          group={editing.group}
          onSave={saveProvider}
          onDelete={removeProvider}
          onSaved={() => {
            setEditing(null);
            setEditorDirty(false);
            refreshAll();
          }}
          onClose={closeEditor}
          onDirtyChange={setEditorDirty}
        />
      </ProviderDrawer>
    )}
  </motion.div>;
}
