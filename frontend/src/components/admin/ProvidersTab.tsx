import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { ChevronDown, Key, Plus, Save, Search } from 'lucide-react';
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
import { LegacyLanguageSection } from './LegacyLanguageSection';
import { Sub2ApiSection } from './Sub2ApiSection';
import {
  PROVIDER_FILTER_LABELS, PROVIDER_GROUP_LABELS, ProviderGroup, ProviderRow, defaultApiProtocol,
  providerBelongsToGroup, providerConnectionSummary, providerGroupTags, providerIssues,
  providerModelSummary, uniqueModels,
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
  const [importOpen, setImportOpen] = useState(false);
  const [sub2apiOpen, setSub2apiOpen] = useState(false);
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [legacyRevision, setLegacyRevision] = useState(0);
  const mediaRequest = useAdminRequest('模型提供商加载失败');
  const languageRequest = useAdminRequest('语言供应商加载失败');
  const configRequest = useAdminRequest('默认生图模型加载失败');
  const defaultSave = useAdminRequest('默认生图模型保存失败');
  const languageDefaultSave = useAdminRequest('默认语言模型保存失败');

  const loadMedia = () => mediaRequest.run(getAdminProviders, setProviders);
  const loadLanguage = () => languageRequest.run(getAdminLanguageProviders, setCatalog);
  const loadConfig = () => configRequest.run(getSiteConfig, setConfig);
  useEffect(() => { void loadMedia(); void loadLanguage(); void loadConfig(); }, []);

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
  const imported = () => {
    refreshAll();
    setLegacyRevision(value => value + 1);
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
    await updateSiteConfig({ default_provider: providerName, default_model: model, _revision: config._revision || '' });
    void loadConfig();
  }, () => { toast.success(config.default_provider ? '默认模型已保存' : '已清除默认模型'); notifyProviderCatalogUpdated(); });
  const saveLanguageDefault = () => languageDefaultSave.run(
    () => updateAdminLanguageDefault(catalog.defaultModel),
    () => { toast.success('默认语言模型已保存'); void loadLanguage(); notifyProviderCatalogUpdated(); },
  );

  return <motion.div initial={false} className="space-y-5">
    <div className="admin-page-heading">
      <div><h2>API 配置</h2><p>管理模型通道、连接凭据与可用模型。一个通道可以同时提供语言、绘图和视频能力。</p></div>
      <button type="button" onClick={startCreate} className="btn-primary flex items-center gap-2 px-4 py-2 text-sm"><Plus size={15} />新增通道</button>
    </div>

    <div className="operations-metrics-grid admin-provider-metrics">
      <div className="operations-metric">
        <div className="operations-metric-top"><span>通道总数</span></div>
        <strong>{entries.length}</strong>
        <small>语言、绘图、视频统一管理</small>
      </div>
      <div className="operations-metric">
        <div className="operations-metric-top"><span>已启用</span></div>
        <strong>{enabledCount}</strong>
        <small>工作台可以选择这些通道</small>
      </div>
      <div className={'operations-metric' + (pendingCount ? ' operations-metric-warning' : '')}>
        <div className="operations-metric-top"><span>待处理</span></div>
        <strong>{pendingCount}</strong>
        <small>{pendingCount ? '缺 Key、缺 Base URL 或未选模型' : '没有阻塞项'}</small>
      </div>
    </div>

    <div className="operations-filter">
      <div className="operations-filter-unified">
        <div className="operations-filter-presets" role="group" aria-label="按能力筛选">
          {FILTERS.map(value => <button key={value} type="button" aria-pressed={filter === value}
            className={'admin-segment' + (filter === value ? ' active' : '')}
            onClick={() => setFilter(value)}>
            {value === 'all' ? '全部' : PROVIDER_FILTER_LABELS[value]}
          </button>)}
        </div>
        <div className="operations-filter-divider" aria-hidden="true" />
        <label className="admin-provider-search">
          <Search size={15} aria-hidden="true" />
          <input className="input-field" value={search} onChange={event => setSearch(event.target.value)} maxLength={64} placeholder="搜索名称或模型" aria-label="搜索通道" />
        </label>
      </div>
    </div>

    <RequestFeedback request={mediaRequest} label="模型提供商" onRetry={() => void loadMedia()} />
    <RequestFeedback request={languageRequest} label="语言供应商" onRetry={() => void loadLanguage()} />

    <section className="card admin-provider-list" aria-label="通道列表">
      {visible.map(entry => {
        const issues = providerIssues(entry.row);
        const name = entry.row.displayName || entry.row.provider || '未命名通道';
        return <div key={entry.row.provider} className="admin-provider-row"
          onClick={event => { if ((event.target as HTMLElement).closest('button')) return; openEntry(entry); }}>
          <span className={'admin-provider-dot' + (entry.row.isActive ? ' is-on' : '')} aria-hidden="true" />
          <div className="admin-provider-cell">
            <div className="admin-provider-row-title">
              <h3 className="admin-provider-name"><button type="button" onClick={() => openEntry(entry)}>{name}</button></h3>
              <span className="admin-provider-id">{entry.row.provider || '待创建'}</span>
              {entry.groups.map(group => <span key={group} className={'admin-capability-chip is-' + group}>{PROVIDER_GROUP_LABELS[group]}</span>)}
              {entry.groups.includes('language') && <span className="admin-issue-chip">{entry.row.models.filter(model => entry.row.capabilityVerification?.[model]?.status === 'verified').length}/{entry.row.models.length} 个模型有验证记录</span>}
              {issues.map(issue => <span key={issue.code} className="admin-issue-chip">{issue.label}</span>)}
            </div>
            <p className="admin-provider-row-meta">
              <span className="admin-provider-models">{providerModelSummary(entry.row)}</span>
              <span className="admin-provider-connection">{providerConnectionSummary(entry.row)}</span>
            </p>
          </div>
          <span className={'admin-provider-state' + (entry.row.isActive ? ' is-on' : '')}>{entry.row.isActive ? '已启用' : '已停用'}</span>
          <button type="button" className="admin-secondary-action" onClick={() => openEntry(entry)}>编辑</button>
        </div>;
      })}
      {!visible.length && !mediaRequest.loading && !languageRequest.loading && <div className="admin-provider-empty">
        <Key size={30} aria-hidden="true" />
        <p>{entries.length ? '没有匹配当前筛选的通道' : '还没有配置任何通道'}</p>
        <span>{entries.length ? '调整能力筛选或搜索关键词。' : '用右上角的新增通道开始，或从下方的导入与迁移同步。'}</span>
      </div>}
    </section>

    <section className="card admin-provider-extra">
      <button type="button" className="admin-provider-extra-head" aria-expanded={defaultsOpen} onClick={() => setDefaultsOpen(value => !value)}>
        <div><strong>默认通道</strong><p>工作台默认选中的语言与绘图模型，属于全局策略。</p></div>
        <ChevronDown size={16} className={'admin-provider-chevron' + (defaultsOpen ? ' is-open' : '')} aria-hidden="true" />
      </button>
      {defaultsOpen && <div className="admin-provider-extra-body">
        <div className="admin-default-block">
          <div className="admin-default-copy"><strong>默认语言模型</strong><p>工作台、产品分析与文案默认使用此模型。</p></div>
          <div className="admin-default-controls">
            <select className="input-field w-full text-sm" aria-label="默认语言模型" value={catalog.defaultModel} onChange={event => setCatalog(current => ({ ...current, defaultModel: event.target.value }))}>
              <option value="">自动选择第一个可用模型</option>
              {catalog.models.map(model => <option key={model} value={model}>{catalog.labels[model] || model}</option>)}
            </select>
            <button type="button" disabled={languageDefaultSave.loading || languageRequest.loading || !!languageRequest.error}
              onClick={() => void saveLanguageDefault()} className="btn-primary flex items-center gap-1.5 px-3 py-1.5 text-xs"><Save size={13} />保存语言默认</button>
          </div>
          <RequestFeedback request={languageDefaultSave} label="默认语言模型" onRetry={() => void saveLanguageDefault()} />
        </div>
        <div className="admin-default-block">
          <div className="admin-default-copy"><strong>默认生图模型</strong><p>用户进入工作台时默认选中的供应商与绘图模型。</p></div>
          <div className="admin-default-controls">
            <select className="input-field w-full text-sm" aria-label="默认生图提供商" value={config.default_provider ?? ''} onChange={event => {
              const name = event.target.value;
              setConfig(current => ({ ...current, default_provider: name, default_model: defaultProviders.find(item => item.provider === name)?.models[0] || '' }));
            }}>
              <option value="">不设置默认模型</option>
              {defaultProviders.map(provider => <option key={provider.provider} value={provider.provider}>{provider.displayName || provider.provider}</option>)}
            </select>
            <select className="input-field w-full text-sm" aria-label="默认生图模型" value={config.default_model ?? ''} disabled={!config.default_provider} onChange={event => setConfig(current => ({ ...current, default_model: event.target.value }))}>
              {!config.default_provider && <option value="">先选择提供商</option>}
              {defaultProviders.find(item => item.provider === config.default_provider)?.models.map(model => <option key={model} value={model}>{model}</option>)}
            </select>
            <button type="button" disabled={defaultSave.loading || configRequest.loading || !!configRequest.error || mediaRequest.loading || !!mediaRequest.error}
              onClick={() => void saveDefault()} className="btn-primary flex items-center gap-1.5 px-3 py-1.5 text-xs"><Save size={13} />保存生图默认</button>
          </div>
          <RequestFeedback request={configRequest} label="默认生图配置" onRetry={() => void loadConfig()} />
          <RequestFeedback request={defaultSave} label="默认生图模型" onRetry={() => void saveDefault()} />
        </div>
      </div>}
    </section>

    <section className="card admin-provider-extra">
      <button type="button" className="admin-provider-extra-head" aria-expanded={importOpen} onClick={() => setImportOpen(value => !value)}>
        <div><strong>导入与迁移</strong><p>从 Sub2API 同步模型目录，或沿用旧版语言配置。</p></div>
        <ChevronDown size={16} className={'admin-provider-chevron' + (importOpen ? ' is-open' : '')} aria-hidden="true" />
      </button>
      {importOpen && <div className="admin-provider-extra-body">
        <div className="admin-import-entry">
          <div><strong>Sub2API</strong><p>按绑定关系同步上游模型并导入为通道。</p></div>
          <button type="button" className="admin-secondary-action" aria-expanded={sub2apiOpen} onClick={() => setSub2apiOpen(value => !value)}>{sub2apiOpen ? '收起' : '展开'}</button>
        </div>
        {sub2apiOpen && <Sub2ApiSection onImported={imported} />}
        <div className="admin-import-entry">
          <div><strong>旧版语言配置</strong><p>保留旧版单通道语言配置，便于迁移到供应商列表。</p></div>
          <button type="button" className="admin-secondary-action" aria-expanded={legacyOpen} onClick={() => setLegacyOpen(value => !value)}>{legacyOpen ? '收起' : '展开'}</button>
        </div>
        {legacyOpen && <LegacyLanguageSection revision={legacyRevision} onSaved={refreshAll} />}
      </div>}
    </section>

    {editing && editingRow && <ProviderDrawer open onClose={closeEditor} label={editing.isNew ? '新增通道' : `编辑通道 ${editingRow.displayName || editingRow.provider}`}>
      <ProviderEditor
        key={`${editing.key}:${editing.group}`}
        initial={editingRow}
        group={editing.group}
        onSave={saveProvider}
        onDelete={removeProvider}
        onSaved={() => { setEditing(null); setEditorDirty(false); refreshAll(); }}
        onClose={closeEditor}
        onDirtyChange={setEditorDirty}
      />
    </ProviderDrawer>}
  </motion.div>;
}
