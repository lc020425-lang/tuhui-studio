import { useEffect, useId, useRef, useState } from 'react';
import { Eye, EyeOff, Plus, RefreshCw, Save, Trash2, Wifi } from 'lucide-react';
import toast from 'react-hot-toast';
import { CustomApiProtocol, IMAGE_ASPECT_RATIOS, ImageAspectRatio, ImageModelPreset, ImageOutputQuality, ImageOutputResolution, ModelCapabilities, testCustomProviderConnection, testNewCustomProviderConnection, testProviderConnection } from '../../api';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import { IMAGE_PRESET_QUALITIES, IMAGE_SCALE_OPTIONS, MAX_PROVIDER_MODELS, ProviderGroup, ProviderRow, allowedImageAspectRatios, apiProtocolOptions, defaultApiProtocol, defaultCapabilities, defaultImagePreset, imagePresetsForSave, imageScaleFromSizes, imageSizesForScale, inferImageScale, modelNameMatchesGroup, modelSupportsGroup, toggleProviderModel, uniqueModels } from './providerModels';

function ImagePresetFields({ provider, model, onChange }: {
  provider: ProviderRow; model: string;
  onChange: (update: (preset: ImageModelPreset) => ImageModelPreset) => void;
}) {
  const preset = provider.imagePresets?.[model] ?? defaultImagePreset(provider, model);
  const scale = preset.resolution ?? imageScaleFromSizes(preset.sizes);
  const resolutions = preset.resolutions ?? [];
  const qualities = preset.qualities ?? [];
  const setResolution = (value: ImageOutputResolution, checked: boolean) => onChange(current => {
    const enabled = IMAGE_SCALE_OPTIONS.map(option => option.value).filter(item => item === value ? checked : current.resolutions?.includes(item));
    const previous = current.resolution ?? imageScaleFromSizes(current.sizes);
    const selected = previous && enabled.includes(previous) ? previous : enabled[0];
    return { ...current, resolutions: enabled, ...(selected ? {
      resolution: selected,
      sizes: selected === previous ? current.sizes : imageSizesForScale(selected, Object.keys(current.sizes) as ImageAspectRatio[]),
    } : {}) };
  });
  const setQuality = (value: ImageOutputQuality, checked: boolean) => onChange(current => {
    const enabled = IMAGE_PRESET_QUALITIES.map(option => option.value).filter(item => item === value ? checked : current.qualities?.includes(item));
    return { ...current, qualities: enabled, ...(enabled.length ? { quality: enabled.includes(current.quality) ? current.quality : enabled[0], applyQuality: true } : {}) };
  });
  return <fieldset aria-label={model + ' 出图预设'} className="image-default-settings">
    <legend>模型出图参数</legend>
    <div className="grid gap-3">
      <div role="group" aria-label={model + ' 用户可选清晰度'}>
        <p className="mb-1.5">用户可选清晰度（多选）</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2">{IMAGE_SCALE_OPTIONS.map(option => <label key={option.value} className="flex min-h-9 items-center gap-1.5">
          <input type="checkbox" aria-label={model + ' 开放清晰度 ' + option.value.toUpperCase()} checked={resolutions.includes(option.value)} disabled={provider.provider === 'grok' && option.value === '4k' && !resolutions.includes(option.value)} onChange={event => setResolution(option.value, event.target.checked)} />{option.value.toUpperCase()}
        </label>)}</div>
      </div>
      <div role="group" aria-label={model + ' 用户可选画质'}>
        <p className="mb-1.5">用户可选画质（多选）</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2">{IMAGE_PRESET_QUALITIES.map(option => <label key={option.value} className="flex min-h-9 items-center gap-1.5">
          <input type="checkbox" aria-label={model + ' 开放画质 ' + option.value} checked={qualities.includes(option.value)} disabled={provider.provider === 'grok' && !model.toLowerCase().includes('2.0') && !qualities.includes(option.value)} onChange={event => setQuality(option.value, event.target.checked)} />{option.label}
        </label>)}</div>
      </div>
    </div>
    <div className="image-default-options">
      <label><span>默认清晰度</span><select aria-label={model + ' 默认清晰度'} className="input-field" value={scale ?? 'existing'}
        onChange={event => { const value = event.target.value; if (value !== '1k' && value !== '2k' && value !== '4k') return;
          onChange(current => ({ ...current, resolution: value, sizes: imageSizesForScale(value, Object.keys(current.sizes) as ImageAspectRatio[]) })); }}>
        {scale === null && <option value="existing">沿用当前配置</option>}
        {IMAGE_SCALE_OPTIONS.filter(option => !resolutions.length || resolutions.includes(option.value)).map(option => <option key={option.value} value={option.value}>{option.value.toUpperCase()}</option>)}
      </select></label>
      <label><span>默认画质</span><select aria-label={model + ' 默认画质'} className="input-field" value={preset.quality}
        onChange={event => { const value = event.target.value as ImageOutputQuality; onChange(current => ({ ...current, quality: value, applyQuality: true })); }}>
        {IMAGE_PRESET_QUALITIES.filter(option => !qualities.length || qualities.includes(option.value)).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select></label>
    </div>
    <p>勾选并保存后，用户才能选择对应参数；未勾选时只允许模型默认。默认值须在已开放选项内，请按模型实际支持能力配置。</p>
  </fieldset>;
}

function providerKeyDraft(initial: ProviderRow): ProviderRow {
  // Older APIs return a mask without metadata; keep that out of the editable field.
  return { ...initial, apiKey: initial.apiKeyConfigured === undefined ? '' : initial.apiKey, apiKeyConfigured: initial.apiKeyConfigured ?? Boolean(initial.apiKey), apiKeyHint: initial.apiKeyHint ?? initial.apiKey };
}

export function ProviderEditor({ initial, group, onSave, onDelete, onSaved }: {
  initial: ProviderRow; group: ProviderGroup;
  onSave: (provider: ProviderRow) => Promise<void>;
  onDelete: (provider: ProviderRow) => Promise<void>;
  onSaved: () => void;
}) {
  const [provider, setProvider] = useState(() => providerKeyDraft(initial));
  const [showKey, setShowKey] = useState(false);
  const [showProxy, setShowProxy] = useState(false);
  const [manualModel, setManualModel] = useState('');
  const [knownModels, setKnownModels] = useState(() => uniqueModels(initial.models));
  const [discovered, setDiscovered] = useState<string[] | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const dirty = useRef(false);
  const discovery = useAdminRequest('连接测试失败');
  const saving = useAdminRequest('保存供应商失败');
  const removal = useAdminRequest('删除供应商失败');
  const custom = provider.kind === 'custom';
  const gemini = !custom && provider.provider === 'gemini';
  const protocol = apiProtocolOptions(group).some(option => option.value === provider.apiProtocol) ? provider.apiProtocol! : defaultApiProtocol(group);
  const userImageKeys = custom && group === 'image' && protocol === 'openai-images';
  const selectedModels = provider.models.filter(model => !custom || group === 'language' || modelSupportsGroup(provider.capabilities?.[model], group));
  const selectable = knownModels.filter(model => !selectedModels.includes(model));
  const busy = saving.loading || removal.loading;
  const resetDiscovery = () => { discovery.invalidate(); setDiscovered(null); setSelection([]); };
  useEffect(() => {
    if (dirty.current) return;
    setProvider(providerKeyDraft(initial)); setKnownModels(current => uniqueModels([...current, ...initial.models])); setManualModel(''); resetDiscovery();
  }, [initial, group]);
  const updateDraft = (patch: Partial<ProviderRow>) => { dirty.current = true; setProvider(current => ({ ...current, ...patch })); };
  const updateConnection = (patch: Partial<ProviderRow>) => { updateDraft(patch); resetDiscovery(); };
  const updateImagePreset = (model: string, update: (preset: ImageModelPreset) => ImageModelPreset) => {
    dirty.current = true;
    setProvider(current => ({ ...current, imagePresets: {
      ...current.imagePresets, [model]: update(current.imagePresets?.[model] ?? defaultImagePreset(current, model)),
    } }));
  };
  const toggle = (model: string) => {
    if (!provider.models.includes(model) && provider.models.length >= MAX_PROVIDER_MODELS) { toast.error(`每个提供商最多选择 ${MAX_PROVIDER_MODELS} 个模型`); return; }
    dirty.current = true;
    setProvider(current => toggleProviderModel(current, model, group));
  };
  const addManual = () => {
    const model = manualModel.trim();
    if (!model) return;
    setKnownModels(current => uniqueModels([...current, model]));
    if (!selectedModels.includes(model)) toggle(model);
    setManualModel('');
  };
  const clearModels = () => {
    if (!selectedModels.length || !window.confirm(`清空「${provider.displayName || provider.provider || '当前供应商'}」已选择的 ${selectedModels.length} 个模型？API Key 和连接配置会保留。`)) return;
    dirty.current = true;
    setProvider(current => {
      const next = selectedModels.reduce((result, model) => toggleProviderModel(result, model, group), current);
      return { ...next, isActive: next.models.length ? next.isActive : false };
    });
    setSelection([]); toast.success('已清空当前供应商模型，保存后生效');
  };
  const capability = (model: string, field: keyof ModelCapabilities, value: boolean) => {
    dirty.current = true;
    setProvider(current => {
      const previous = current.capabilities?.[model] || defaultCapabilities(group);
      return { ...current, capabilities: { ...current.capabilities, [model]: {
        ...previous,
        ...(group === 'image' ? { maskEditing: previous.maskEditing ?? (previous.imageToImage && protocol === 'openai-images') } : {}),
        [field]: value,
        ...(field === 'imageToImage' && !value ? { strength: false, maskEditing: false } : {}),
        ...(field === 'imageToVideo' && !value ? { keyframes: false } : {}),
      } } };
    });
  };
  const test = () => discovery.run(async () => {
    if (custom && !provider.baseUrl?.trim()) throw new Error('请填写 Base URL');
    if (custom && !provider.apiKey.trim() && !provider.provider) throw new Error('请填写 API Key');
    const connection = { apiKey: provider.apiKey, baseUrl: provider.baseUrl, apiProtocol: protocol };
    return custom ? provider.provider ? testCustomProviderConnection(provider.provider, connection) : testNewCustomProviderConnection(connection)
      : testProviderConnection(provider.provider, { apiKey: provider.apiKey, baseUrl: provider.baseUrl, ...(gemini ? { proxyUrl: provider.proxyUrl, clearProxyUrl: provider.clearProxyUrl } : {}) });
  }, result => {
    const raw = uniqueModels((Array.isArray(result.models) ? result.models : []).filter((model): model is string => typeof model === 'string' && !!model.trim()).map(model => model.trim()));
    const models = raw.filter(model => modelNameMatchesGroup(model, group));
    setDiscovered(models); setKnownModels(uniqueModels([...provider.models, ...models])); setSelection([]);
    toast.success(`连接成功：上游返回 ${raw.length} 个模型，已筛出 ${models.length} 个${group === 'language' ? '语言' : group === 'image' ? '生图' : '视频'}模型`);
  });
  const save = () => saving.run(async () => {
    if (gemini && provider.isActive && !provider.proxyUrl?.trim() && (!provider.proxyConfigured || provider.clearProxyUrl)) throw new Error('启用 Gemini 前请配置 HTTP 代理');
    if (custom) {
      if (!provider.displayName?.trim()) throw new Error('请填写供应商名称');
      if (provider.isActive && !provider.baseUrl?.trim()) throw new Error('启用供应商前请填写 Base URL');
      if (provider.isActive && !provider.apiKey.trim() && !provider.provider && !userImageKeys) throw new Error('启用供应商前请填写 API Key');
      if (provider.isActive && !provider.models.length) throw new Error('启用供应商前请至少选择一个模型，或先将供应商设为禁用');
    }
    const capabilities = group === 'language'
      ? Object.fromEntries(provider.models.map(model => [model, {
        ...defaultCapabilities('language'),
        ...provider.capabilities?.[model],
        text: provider.capabilities?.[model]?.text !== false,
        multimodal: provider.capabilities?.[model]?.multimodal !== false,
      }]))
      : provider.capabilities;
    const imagePresets = imagePresetsForSave(provider, group);
    // Keep a legacy API's masked value until the API is deployed with blank-field preservation.
    const apiKey = !provider.apiKey && !provider.clearApiKey && initial.apiKeyConfigured === undefined ? initial.apiKey : provider.apiKey;
    const draft = { ...provider, apiKey, ...(imagePresets === undefined ? {} : { imagePresets }) };
    await onSave(custom ? { ...draft, capabilities, apiProtocol: protocol } : draft);
  }, () => { dirty.current = false; toast.success(group === 'language' ? '语言供应商已保存' : '已保存'); onSaved(); });
  const remove = () => {
    if (provider.provider && !window.confirm(`确定删除 ${provider.displayName || provider.provider}？`)) return;
    void removal.run(() => onDelete(provider), () => { toast.success('已删除'); onSaved(); });
  };
  const fields: Array<{ key: keyof ModelCapabilities; label: string; requires?: keyof ModelCapabilities }> = group === 'language'
    ? [{ key: 'text', label: '文本' }, { key: 'multimodal', label: '看图' }]
    : group === 'video' ? [{ key: 'textToVideo', label: '文生视频' }, { key: 'imageToVideo', label: '图生视频' }, { key: 'keyframes', label: '关键帧', requires: 'imageToVideo' }]
      : [{ key: 'imageToImage', label: '图生图' }, { key: 'strength', label: '强度（需图生图）', requires: 'imageToImage' }, { key: 'maskEditing', label: '蒙版（需图生图 + OpenAI Images 协议）', requires: 'imageToImage' }];

  return <section className="card space-y-4 p-5">
    <header className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0"><h3 className="truncate font-semibold text-[var(--theme-text)]">{provider.displayName || provider.provider || '自定义供应商'}</h3>{custom && provider.provider && <span className="font-mono text-[10px]">{provider.provider}</span>}</div><div className="flex items-center gap-2"><button type="button" disabled={busy} onClick={() => updateDraft({ isActive: !provider.isActive })} className={`rounded-lg border px-3 py-1 text-xs ${provider.isActive ? 'border-emerald-500/30 text-emerald-500' : 'border-red-500/30 text-red-500'}`}>{provider.isActive ? '已启用' : '已禁用'}</button><button type="button" disabled={busy} onClick={remove} className="p-1.5 text-red-400" aria-label={`删除 ${provider.displayName || provider.provider} 配置`}><Trash2 size={14} /></button></div></header>
    <fieldset disabled={busy} className="space-y-4">
      {custom && <div className="grid gap-3 md:grid-cols-2"><label className="block"><span className="mb-1 block text-xs">供应商名称</span><input className="input-field text-sm" value={provider.displayName || ''} onChange={event => updateDraft({ displayName: event.target.value })} maxLength={80} placeholder="例如：公司模型网关" /></label><label className="block"><span className="mb-1 block text-xs">API 协议</span><select className="input-field w-full text-sm" value={protocol} onChange={event => {
          const apiProtocol = event.target.value as CustomApiProtocol;
          updateConnection({ apiProtocol, ...(group === 'image' && apiProtocol !== 'openai-images' ? { capabilities: Object.fromEntries(Object.entries(provider.capabilities || {}).map(([model, caps]) => [model, { ...caps, maskEditing: false }])) } : {}) });
        }}>{apiProtocolOptions(group).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label></div>}
      <label className="block"><span className="mb-1 block text-xs">{userImageKeys ? '共享 API Key（选填）' : 'API Key'}</span><div className="relative"><input type={showKey ? 'text' : 'password'} className="input-field pr-10 font-mono text-sm" aria-label="API Key" name={`provider-api-key-${provider.provider || 'new'}`} autoComplete="new-password" data-lpignore="true" data-1p-ignore="true" value={provider.apiKey} onChange={event => updateConnection({ apiKey: event.target.value, clearApiKey: false })} placeholder={provider.apiKeyConfigured ? '已配置（' + provider.apiKeyHint + '），留空保持不变' : 'sk-...'} /><button type="button" onClick={() => setShowKey(value => !value)} className="absolute right-3 top-1/2 -translate-y-1/2" aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}>{showKey ? <EyeOff size={14} /> : <Eye size={14} />}</button></div></label>
      {userImageKeys && <p className="text-xs">用户专用 Key 在账户消耗中配置</p>}
      {provider.apiKeyConfigured && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={provider.clearApiKey === true} onChange={event => updateConnection({ clearApiKey: event.target.checked, apiKey: '' })} />清除已保存的 API Key</label>}
      <label className="block"><span className="mb-1 block text-xs">Base URL {custom ? '(必填)' : '(可选)'}</span><input className="input-field text-sm" name={`provider-base-url-${provider.provider || 'new'}`} autoComplete="url" value={provider.baseUrl || ''} onChange={event => updateConnection({ baseUrl: event.target.value })} placeholder="https://api.example.com/v1" /></label>
      {(gemini || custom && group !== 'language') && <div><div className="mb-1 flex items-center justify-between text-xs"><span>{gemini ? 'HTTP 代理（必填）' : '下载代理（可选，Grok 外链需要）'}</span><span>{provider.proxyConfigured && !provider.clearProxyUrl ? '已配置' : '待配置'}</span></div><div className="relative"><input type={showProxy ? 'text' : 'password'} className="input-field pr-10 font-mono text-sm" autoComplete="new-password" data-lpignore="true" data-1p-ignore="true" value={provider.proxyUrl || ''} onChange={event => updateConnection({ proxyUrl: event.target.value, clearProxyUrl: false })} placeholder={provider.proxyConfigured ? '留空保持现有代理' : 'http://user:password@host:port 或 socks5://host:port'} /><button type="button" onClick={() => setShowProxy(value => !value)} className="absolute right-3 top-1/2 -translate-y-1/2" aria-label={showProxy ? '隐藏代理' : '显示代理'}>{showProxy ? <EyeOff size={14} /> : <Eye size={14} />}</button></div>{provider.proxyConfigured && <label className="mt-2 flex items-center gap-2 text-xs"><input type="checkbox" checked={provider.clearProxyUrl === true} onChange={event => updateConnection({ clearProxyUrl: event.target.checked, proxyUrl: '' })} />清除已保存的代理</label>}</div>}
      <div className="space-y-3 border-t border-surface-border/60 pt-3"><div className="flex flex-wrap items-center justify-between gap-2 text-xs"><span>本组 {selectedModels.length} 个 · 总计 {provider.models.length}/{MAX_PROVIDER_MODELS}{discovered && ` · 本次发现 ${discovered.length} 个`}</span><button type="button" disabled={!selectedModels.length} onClick={clearModels} className="text-red-400">一键清空模型</button></div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs"><span>连接测试后可勾选多个模型批量导入</span><div className="flex gap-3"><button type="button" disabled={!selectable.length} onClick={() => setSelection(selectable.slice(0, Math.max(0, MAX_PROVIDER_MODELS - provider.models.length)))}>全选可导入</button><button type="button" onClick={() => setSelection([])}>取消全选</button></div></div>
        <div className="model-import-list max-h-56 overflow-y-auto rounded-md border border-surface-border/60 p-2">{selectable.map(model => <label key={model} className="flex items-center gap-2 px-2 py-2 text-xs"><input type="checkbox" checked={selection.includes(model)} onChange={event => setSelection(current => event.target.checked ? [...current, model] : current.filter(item => item !== model))} disabled={provider.models.length + selection.length >= MAX_PROVIDER_MODELS && !selection.includes(model) && !provider.models.includes(model)} /><span className="min-w-0 flex-1 break-all font-mono">{model}</span>{discovered && !discovered.includes(model) && <span>已配置</span>}</label>)}{!selectable.length && <p className="px-2 py-3 text-xs">{knownModels.length ? '可导入模型已全部添加或达到上限' : '请先测试连接获取模型'}</p>}</div>
        <button type="button" disabled={!selection.length} onClick={() => { dirty.current = true; setProvider(current => selection.reduce((result, model) => toggleProviderModel(result, model, group), current)); setSelection([]); }} className="btn-ghost flex items-center gap-1.5 px-3 py-1.5 text-xs"><Plus size={13} />导入已勾选模型 ({selection.length})</button>
        <div className="flex gap-2"><input className="input-field min-w-0 flex-1 py-1.5 font-mono text-xs" value={manualModel} onChange={event => setManualModel(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addManual(); } }} placeholder="手动添加模型 ID（保留完整前缀）" maxLength={128} /><button type="button" onClick={addManual} className="btn-ghost px-3" aria-label="添加模型"><Plus size={14} /></button></div>
        {!!selectedModels.length && <div className="space-y-2 border-t border-surface-border/60 pt-3"><span className="text-xs">已选模型{custom && fields.length > 0 ? '与能力（仅在上游真实支持图片输入时勾选）' : ''}</span>{selectedModels.map(model => {
          const saved = provider.capabilities?.[model];
          const caps = { ...defaultCapabilities(group), ...saved, ...(group === 'image' ? { maskEditing: saved?.maskEditing ?? (saved?.imageToImage === true && protocol === 'openai-images') } : {}) };
          return <div key={model} className="space-y-1 rounded-md border border-surface-border/55 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-3"><span className="min-w-0 flex-1 break-all font-mono">{model}</span>{custom && fields.map(field => <label key={field.key} className="flex min-h-11 items-center gap-1.5"><input type="checkbox" checked={caps[field.key] === true} disabled={!!field.requires && !caps[field.requires] || field.key === 'maskEditing' && protocol !== 'openai-images'} onChange={event => capability(model, field.key, event.target.checked)} />{field.label}</label>)}<button type="button" onClick={() => toggle(model)} className="flex min-h-11 min-w-11 items-center justify-center text-red-400" aria-label={`移除模型 ${model}`}><Trash2 size={13} /></button></div>
            {custom && group === 'image' && (caps.imageToImage || caps.maskEditing) && <p className="text-amber-500">仅在确认上游支持 /v1/images/edits 时开启；开启后工作台参考图、蒙版改图会使用该模型</p>}
            {group === 'image' && <ImagePresetFields provider={provider} model={model} onChange={update => updateImagePreset(model, update)} />}
          </div>;
        })}</div>}
      </div>
    </fieldset>
    <RequestFeedback request={discovery} label="连接测试" onRetry={() => void test()} /><RequestFeedback request={saving} label="供应商保存" onRetry={() => void save()} /><RequestFeedback request={removal} label="供应商删除" onRetry={remove} />
    <footer className="flex flex-wrap gap-2"><button type="button" disabled={discovery.loading || busy} onClick={() => void test()} className="admin-secondary-action flex items-center gap-2 rounded-md border px-4 py-2 text-sm">{discovery.loading ? <RefreshCw size={14} className="animate-spin" /> : <Wifi size={14} />}{discovery.loading ? '正在测试' : '测试连接'}</button><button type="button" disabled={busy || discovery.loading} onClick={() => void save()} className="btn-primary flex items-center gap-2 px-4 py-2 text-sm"><Save size={14} />保存配置</button></footer>
  </section>;
}
