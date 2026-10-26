import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Key, Plus, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  AdminLanguageProviderCatalog, createCustomProvider, deleteCustomProvider, deleteProvider,
  getAdminLanguageProviders, getAdminProviders, getSiteConfig, updateAdminLanguageDefault,
  updateCustomProvider, updateSiteConfig, upsertProvider,
} from '../../api';
import { notifyProviderCatalogUpdated } from '../../providerCatalogEvents';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import { ProviderEditor } from './ProviderEditor';
import { LegacyLanguageSection } from './LegacyLanguageSection';
import { Sub2ApiSection } from './Sub2ApiSection';
import { ProviderGroup, ProviderRow, defaultApiProtocol, providerBelongsToGroup } from './providerModels';

type Section = ProviderGroup | 'sub2api';
const sectionLabels = { sub2api: 'Sub2API', language: '语言模型', image: '绘图模型', video: '视频模型' };

export function ProvidersTab() {
  const [group, setGroup] = useState<Section>('image');
  const [visited, setVisited] = useState<Set<Section>>(() => new Set(['image']));
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [catalog, setCatalog] = useState<AdminLanguageProviderCatalog>({ providers: [], defaultModel: '', models: [], labels: {} });
  const [config, setConfig] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Partial<Record<ProviderGroup, ProviderRow>>>({});
  const [legacyRevision, setLegacyRevision] = useState(0);
  const mediaRequest = useAdminRequest('模型提供商加载失败');
  const languageRequest = useAdminRequest('语言供应商加载失败');
  const configRequest = useAdminRequest('默认生图模型加载失败');
  const defaultSave = useAdminRequest('默认生图模型保存失败');
  const languageDefaultSave = useAdminRequest('默认语言模型保存失败');

  const loadMedia = () => mediaRequest.run(getAdminProviders, setProviders);
  const loadLanguage = () => languageRequest.run(getAdminLanguageProviders, setCatalog);
  const loadConfig = () => configRequest.run(getSiteConfig, setConfig);
  const languageVisited = visited.has('language');
  useEffect(() => { void loadMedia(); void loadConfig(); }, []);
  useEffect(() => { if (languageVisited) void loadLanguage(); }, [languageVisited]);

  const saveProvider = async (provider: ProviderRow) => {
    if (provider.kind === 'custom') {
      const payload = {
        displayName: provider.displayName || '', apiKey: provider.apiKey, isActive: provider.isActive,
        ...(provider.clearApiKey === undefined ? {} : { clearApiKey: provider.clearApiKey }),
        models: provider.models, capabilities: provider.capabilities || {}, baseUrl: provider.baseUrl || '',
        apiProtocol: provider.apiProtocol || 'openai-images', proxyUrl: provider.proxyUrl, clearProxyUrl: provider.clearProxyUrl,
        ...(provider.imagePresets === undefined ? {} : { imagePresets: provider.imagePresets }),
      };
      if (provider.provider) await updateCustomProvider(provider.provider, payload);
      else await createCustomProvider(payload);
    } else {
      await upsertProvider(provider.provider, {
        apiKey: provider.apiKey, isActive: provider.isActive, models: provider.models, baseUrl: provider.baseUrl,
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
  const refreshGroup = (target: ProviderGroup) => {
    if (target === 'language') void loadLanguage();
    else void loadMedia();
    notifyProviderCatalogUpdated();
  };
  const saved = (target: ProviderGroup, wasDraft: boolean) => {
    if (wasDraft) setDrafts(current => { const next = { ...current }; delete next[target]; return next; });
    refreshGroup(target);
  };
  const imported = (target: ProviderGroup) => {
    refreshGroup(target);
    if (target === 'language') setLegacyRevision(value => value + 1);
  };
  const toggleDraft = (target: ProviderGroup) => setDrafts(current => ({
    ...current,
    [target]: current[target] ? undefined : {
      provider: '', displayName: '', kind: 'custom', apiKey: '', isActive: true,
      models: [], capabilities: {}, baseUrl: '', apiProtocol: defaultApiProtocol(target),
    },
  }));
  const editor = (provider: ProviderRow, target: ProviderGroup, wasDraft = false) => (
    <ProviderEditor
      key={provider.provider || `new-${target}`}
      initial={provider}
      group={target}
      onSave={saveProvider}
      onDelete={removeProvider}
      onSaved={() => saved(target, wasDraft)}
    />
  );

  const defaultProviders = providers
    .map(provider => ({ ...provider, models: provider.models.filter(model => provider.capabilities?.[model]?.textToImage !== false) }))
    .filter(provider => provider.isActive && provider.models.length);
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

  return <motion.div initial={false} className="space-y-5">
    <div className="admin-page-heading admin-provider-heading">
      <div><h2>API 配置</h2><p>管理供应商、调用协议和模型，让团队直接使用已配置的模型。</p></div>
      <div className="admin-segmented grid w-full grid-cols-2 items-center gap-1 rounded-md border p-1 sm:flex sm:w-auto">
        {(['sub2api', 'language', 'image', 'video'] as const).map(value => (
          <button key={value} type="button" aria-pressed={group === value} onClick={() => { setGroup(value); setVisited(current => new Set([...current, value])); }}
            className={`admin-segment rounded-md px-3 py-1.5 text-xs ${group === value ? 'active' : ''}`}>
            {sectionLabels[value]}
          </button>
        ))}
      </div>
    </div>


    {visited.has('sub2api') && <div hidden={group !== 'sub2api'}><Sub2ApiSection onImported={imported} /></div>}

    {languageVisited && <div hidden={group !== 'language'} className="space-y-4">
      <RequestFeedback request={languageRequest} label="语言供应商" onRetry={() => void loadLanguage()} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h3 className="text-lg font-semibold">语言模型供应商</h3><p className="mt-1 text-xs">每个供应商独立保存 API Key、Base URL、协议和模型；同名模型可来自不同供应商。</p></div>
        <button type="button" onClick={() => toggleDraft('language')} className="btn-ghost flex items-center gap-2 px-4 py-2 text-sm"><Plus size={14} />新增语言供应商</button>
      </div>
      <section className="card space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><span className="text-sm font-medium">全局默认语言模型</span><p className="mt-1 text-xs">工作台、产品分析和文案默认使用此模型，可直接选择供应商及其模型。</p></div>
          <button type="button" disabled={languageDefaultSave.loading || languageRequest.loading || !!languageRequest.error}
            onClick={() => void saveLanguageDefault()} className="btn-primary flex items-center gap-1.5 px-3 py-1.5 text-xs"><Save size={13} />保存默认模型</button>
        </div>
        <select className="input-field w-full text-sm" value={catalog.defaultModel} onChange={event => setCatalog(current => ({ ...current, defaultModel: event.target.value }))}>
          <option value="">自动选择第一个可用模型</option>
          {catalog.models.map(model => <option key={model} value={model}>{catalog.labels[model] || model}</option>)}
        </select>
        <RequestFeedback request={languageDefaultSave} label="默认语言模型" onRetry={() => void saveLanguageDefault()} />
      </section>
      {drafts.language && editor(drafts.language, 'language', true)}
      {catalog.providers.map(provider => editor(provider, 'language'))}
      {!catalog.providers.length && !languageRequest.loading && <div className="card p-8 text-center"><Key size={36} className="mx-auto mb-3" /><p>暂无新语言供应商，可新增或从 Sub2API 导入。</p></div>}
      <LegacyLanguageSection revision={legacyRevision} onSaved={() => refreshGroup('language')} />
    </div>}

    {/* Keep each media editor mounted, so switching sections cannot lose a pending save or draft. */}
    {(['image', 'video'] as const).filter(target => visited.has(target)).map(target => {
      const mediaProviders = providers.filter(provider => providerBelongsToGroup(provider, target));
      return <div key={target} hidden={group !== target} className="space-y-4">
        <RequestFeedback request={mediaRequest} label="模型供应商" onRetry={() => void loadMedia()} />
        <div className="flex justify-end">
          <button type="button" onClick={() => toggleDraft(target)} className="btn-ghost flex items-center gap-2 px-4 py-2 text-sm"><Plus size={14} />新增{target === 'image' ? '绘图' : '视频'} API 供应商</button>
        </div>
        {target === 'image' && <section className="card space-y-3 p-4">
          <div className="flex items-center justify-between gap-3">
            <div><h3 className="text-sm font-medium">默认生图模型</h3><p className="mt-1 text-[11px]">设置用户进入工作台时默认选中的供应商和绘图模型。</p></div>
            <button type="button" disabled={defaultSave.loading || configRequest.loading || !!configRequest.error || mediaRequest.loading || !!mediaRequest.error}
              onClick={() => void saveDefault()} className="btn-primary flex items-center gap-1.5 px-3 py-1.5 text-xs"><Save size={13} />保存默认模型</button>
          </div>
          <RequestFeedback request={configRequest} label="默认生图配置" onRetry={() => void loadConfig()} />
          <div className="grid gap-3 sm:grid-cols-2">
            <label><span className="mb-1 block text-xs">提供商</span>
              <select className="input-field w-full text-sm" value={config.default_provider ?? ''} onChange={event => {
                const name = event.target.value;
                setConfig(current => ({ ...current, default_provider: name, default_model: defaultProviders.find(item => item.provider === name)?.models[0] || '' }));
              }}>
                <option value="">不设置默认模型</option>
                {defaultProviders.map(provider => <option key={provider.provider} value={provider.provider}>{provider.displayName || provider.provider}</option>)}
              </select>
            </label>
            <label><span className="mb-1 block text-xs">模型</span>
              <select className="input-field w-full text-sm" value={config.default_model ?? ''} disabled={!config.default_provider} onChange={event => setConfig(current => ({ ...current, default_model: event.target.value }))}>
                {!config.default_provider && <option value="">先选择提供商</option>}
                {defaultProviders.find(item => item.provider === config.default_provider)?.models.map(model => <option key={model} value={model}>{model}</option>)}
              </select>
            </label>
          </div>
          <RequestFeedback request={defaultSave} label="默认生图模型" onRetry={() => void saveDefault()} />
        </section>}
        {drafts[target] && editor(drafts[target]!, target, true)}
        {mediaProviders.map(provider => editor(provider, target))}
        {!mediaProviders.length && !mediaRequest.loading && <div className="card p-10 text-center"><Key size={48} className="mx-auto mb-4" /><p>暂无{target === 'image' ? '绘图' : '视频'}模型提供商，点击上方按钮添加</p></div>}
      </div>;
    })}
  </motion.div>;
}
