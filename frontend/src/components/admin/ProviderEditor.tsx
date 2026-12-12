import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Eye, EyeOff, Plus, RefreshCw, Save, Trash2, Wifi } from 'lucide-react';
import toast from 'react-hot-toast';
import { CustomApiProtocol, ImageAspectRatio, ImageModelPreset, ImageOutputQuality, ImageOutputResolution, isOpenAIImageModel, testCustomProviderConnection, testNewCustomProviderConnection, testProviderConnection, verifyProviderWebSearch } from '../../api';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import type { ModelCapabilities } from '../../api';
import { ModelCapabilityFields } from './ModelCapabilityFields';
import { IMAGE_PRESET_QUALITIES, IMAGE_SCALE_OPTIONS, IMAGE_SCALE_SIZES, MAX_PROVIDER_MODELS, PROVIDER_GROUP_LABELS, ProviderGroup, ProviderRow, allowedImageAspectRatios, allowedPresetQualityOptions, apiProtocolOptions, capabilitiesForProtocol, defaultApiProtocol, defaultImagePreset, imagePresetSummary, imagePresetsForSave, imageScaleFromSizes, imageSizesForScale, inferImageScale, isGrokImageModel, modelNameMatchesGroup, modelSupportsGroup, protocolCapabilityLabels, toggleProviderModel, uniqueModels, videoModelProtocolCheck, videoModelSpecSummary, videoProtocolMeta } from './providerModels';

function ImagePresetFields({ provider, model, onChange }: {
  provider: ProviderRow; model: string;
  onChange: (update: (preset: ImageModelPreset) => ImageModelPreset) => void;
}) {
  const preset = provider.imagePresets?.[model] ?? defaultImagePreset(provider, model);
  const scale = preset.resolution ?? imageScaleFromSizes(preset.sizes);
  const resolutions = preset.resolutions ?? [];
  const qualities = preset.qualities ?? [];
  const grokModel = isGrokImageModel(provider, model);
  const allowedRatios = allowedImageAspectRatios(provider, model);
  const enabledRatios = allowedRatios.filter(ratio => preset.sizes[ratio] !== undefined);
  const modelQualities = allowedPresetQualityOptions(model);
  const qualityCheckboxOptions = IMAGE_PRESET_QUALITIES.filter(
    option => modelQualities.some(item => item.value === option.value) || qualities.includes(option.value),
  );
  const defaultQualityOptions = IMAGE_PRESET_QUALITIES.filter(option => {
    if (qualities.length) return qualities.includes(option.value) || option.value === preset.quality;
    return modelQualities.some(item => item.value === option.value) || option.value === preset.quality;
  });
  const defaultScaleOptions = IMAGE_SCALE_OPTIONS.filter(option => {
    if (grokModel && option.value === '4k' && scale !== '4k') return false;
    return !resolutions.length || resolutions.includes(option.value);
  });

  const setAspectRatio = (ratio: ImageAspectRatio, checked: boolean) => onChange(current => {
    const active = allowedRatios.filter(item => current.sizes[item] !== undefined);
    if (!checked && active.length <= 1) return current;
    const nextRatios = allowedRatios.filter(item => (item === ratio ? checked : current.sizes[item] !== undefined));
    if (!nextRatios.length) return current;
    const activeScale = current.resolution ?? imageScaleFromSizes(current.sizes) ?? inferImageScale(model);
    const nextSizes: ImageModelPreset['sizes'] = Object.fromEntries(
      nextRatios.map(item => [item, current.sizes[item] ?? { ...IMAGE_SCALE_SIZES[activeScale][item] }]),
    );
    return { ...current, sizes: nextSizes };
  });
  const setResolution = (value: ImageOutputResolution, checked: boolean) => onChange(current => {
    const enabled = IMAGE_SCALE_OPTIONS.map(option => option.value).filter(item => item === value ? checked : current.resolutions?.includes(item));
    const previous = current.resolution ?? imageScaleFromSizes(current.sizes);
    const selected = previous && enabled.includes(previous) ? previous : enabled[0];
    if (!enabled.length) {
      const { resolution: _cleared, ...rest } = current;
      return { ...rest, resolutions: [] };
    }
    return {
      ...current,
      resolutions: enabled,
      resolution: selected,
      sizes: selected === previous ? current.sizes : imageSizesForScale(selected, Object.keys(current.sizes) as ImageAspectRatio[]),
    };
  });
  const setQuality = (value: ImageModelPreset['quality'], checked: boolean) => onChange(current => {
    const enabled = qualityCheckboxOptions.map(option => option.value).filter(item => item === value ? checked : current.qualities?.includes(item));
    return { ...current, qualities: enabled, ...(enabled.length ? { quality: enabled.includes(current.quality) ? current.quality : enabled[0], applyQuality: true } : {}) };
  });
  return <fieldset aria-label={model + ' 出图预设'} className="image-default-settings">
    <legend>模型出图参数</legend>
    <div className="grid gap-3">
      <div role="group" aria-label={model + ' 开放出图比例'}>
        <p className="mb-1.5">开放出图比例（多选，至少保留 1 项）</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2">{allowedRatios.map(ratio => {
          const checked = preset.sizes[ratio] !== undefined;
          return <label key={ratio} className="flex min-h-9 items-center gap-1.5">
            <input
              type="checkbox"
              aria-label={model + ' 开放比例 ' + ratio}
              checked={checked}
              disabled={checked && enabledRatios.length <= 1}
              onChange={event => setAspectRatio(ratio, event.target.checked)}
            />
            {ratio}
          </label>;
        })}</div>
      </div>
      <div role="group" aria-label={model + ' 用户可选清晰度'}>
        <p className="mb-1.5">用户可选清晰度（多选）</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2">{IMAGE_SCALE_OPTIONS.map(option => <label key={option.value} className="flex min-h-9 items-center gap-1.5">
          <input type="checkbox" aria-label={model + ' 开放清晰度 ' + option.value.toUpperCase()} checked={resolutions.includes(option.value)} disabled={grokModel && option.value === '4k' && !resolutions.includes(option.value)} onChange={event => setResolution(option.value, event.target.checked)} />{option.value.toUpperCase()}
        </label>)}</div>
      </div>
      <div role="group" aria-label={model + ' 用户可选画质'}>
        <p className="mb-1.5">用户可选画质（多选）</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2">{qualityCheckboxOptions.map(option => <label key={option.value} className="flex min-h-9 items-center gap-1.5">
          <input type="checkbox" aria-label={model + ' 开放画质 ' + option.value} checked={qualities.includes(option.value)} disabled={grokModel && !model.toLowerCase().includes('2.0') && !qualities.includes(option.value)} onChange={event => setQuality(option.value, event.target.checked)} />{option.label}
        </label>)}</div>
        {qualities.length
          ? <p className="field-hint">已收窄为 {qualities.length} 档，用户只能从中选择。<button type="button" className="text-link" onClick={() => onChange(current => ({ ...current, qualities: [] }))}>清空（改为不限制）</button></p>
          : <p className="field-hint">{isOpenAIImageModel(model) ? '不限制（按模型能力）：用户可选择该模型支持的全部画质。' : '未开放画质：用户只能使用模型默认画质。'}</p>}
      </div>
    </div>
    <div className="image-default-options">
      <label><span>默认清晰度</span><select aria-label={model + ' 默认清晰度'} className="input-field settings-pill-input" value={scale ?? 'existing'}
        onChange={event => { const value = event.target.value; if (value !== '1k' && value !== '2k' && value !== '4k') return;
          onChange(current => ({ ...current, resolution: value, sizes: imageSizesForScale(value, Object.keys(current.sizes) as ImageAspectRatio[]) })); }}>
        {scale === null && <option value="existing">沿用当前配置</option>}
        {defaultScaleOptions.map(option => <option key={option.value} value={option.value}>{option.value.toUpperCase()}</option>)}
      </select></label>
      <label><span>默认画质</span><select aria-label={model + ' 默认画质'} className="input-field settings-pill-input" value={preset.quality}
        onChange={event => { const value = event.target.value as ImageOutputQuality; onChange(current => ({ ...current, quality: value, applyQuality: true })); }}>
        {defaultQualityOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select></label>
    </div>
    <p>勾选并保存后，用户才能选择对应参数；未勾选时只允许模型默认。默认值须在已开放选项内，请按模型实际支持能力配置。</p>
  </fieldset>;
}

function providerKeyDraft(initial: ProviderRow): ProviderRow {
  return { ...initial, apiKey: '', apiKeyConfigured: initial.apiKeyConfigured ?? false, apiKeyHint: initial.apiKeyHint ?? '' };
}

export function ProviderEditor({ initial, group, onSave, onDelete, onSaved, onClose, onDirtyChange }: {
  initial: ProviderRow; group: ProviderGroup;
  onSave: (provider: ProviderRow) => Promise<void>;
  onDelete: (provider: ProviderRow) => Promise<void>;
  onSaved: () => void;
  onClose?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const headingId = useId();
  const [provider, setProvider] = useState(() => providerKeyDraft(initial));
  const [showKey, setShowKey] = useState(false);
  const [showProxy, setShowProxy] = useState(false);
  const [manualModel, setManualModel] = useState('');
  const [knownModels, setKnownModels] = useState(() => uniqueModels(initial.models));
  const [discovered, setDiscovered] = useState<string[] | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [expandedModels, setExpandedModels] = useState<Set<string>>(() => new Set());
  const [dirtyFlag, setDirtyFlag] = useState(false);
  const dirty = useRef(false);
  const discovery = useAdminRequest('连接测试失败');
  const saving = useAdminRequest('保存供应商失败');
  const removal = useAdminRequest('删除供应商失败');
  const nativeSearch = useAdminRequest('原生联网验证失败');
  const [verifyingModel, setVerifyingModel] = useState('');
  const custom = provider.kind === 'custom';
  const gemini = !custom && provider.provider === 'gemini';
  const protocol = apiProtocolOptions(group).some(option => option.value === provider.apiProtocol) ? provider.apiProtocol! : defaultApiProtocol(group);
  const selectedModels = provider.models.filter(model => !custom || group === 'language' || modelSupportsGroup(provider.capabilities?.[model], group));
  const selectable = knownModels.filter(model => !selectedModels.includes(model));
  const busy = saving.loading || removal.loading || nativeSearch.loading;
  const protocolLabel = apiProtocolOptions(group).find(option => option.value === protocol)?.label || protocol;
  const displayName = provider.displayName || provider.provider || '自定义供应商';
  const { invalidate: invalidateDiscovery } = discovery;
  const resetDiscovery = useCallback(() => { invalidateDiscovery(); setDiscovered(null); setSelection([]); }, [invalidateDiscovery]);
  useEffect(() => {
    if (dirty.current) return;
    setProvider(providerKeyDraft(initial)); setKnownModels(current => uniqueModels([...current, ...initial.models])); setManualModel(''); resetDiscovery();
  }, [initial, group, resetDiscovery]);
  const markDirty = () => {
    nativeSearch.invalidate();
    dirty.current = true;
    setDirtyFlag(true);
    onDirtyChange?.(true);
  };
  const clearDirty = () => {
    dirty.current = false;
    setDirtyFlag(false);
    onDirtyChange?.(false);
  };
  const updateDraft = (patch: Partial<ProviderRow>) => { markDirty(); setProvider(current => ({ ...current, ...patch })); };
  const updateConnection = (patch: Partial<ProviderRow>) => {
    const capabilityVerification = Object.fromEntries(provider.models.map(model => [model, { status: 'unverified' as const, verifiedAt: null, checkedActions: [], protocol: patch.apiProtocol || protocol, errorCode: null }]));
    updateDraft({ ...patch, capabilityVerification }); resetDiscovery();
  };
  const updateCapability = (model: string, patch: Partial<ModelCapabilities>) => {
    markDirty();
    setProvider(current => ({ ...current,
      capabilities: { ...current.capabilities, [model]: { ...capabilitiesForProtocol(protocol, group), ...current.capabilities?.[model], ...patch } },
      capabilityVerification: { ...current.capabilityVerification, [model]: { status: 'unverified', verifiedAt: null, checkedActions: [], protocol, errorCode: null } },
    }));
  };
  const updateImagePreset = (model: string, update: (preset: ImageModelPreset) => ImageModelPreset) => {
    markDirty();
    setProvider(current => ({ ...current, imagePresets: {
      ...current.imagePresets, [model]: update(current.imagePresets?.[model] ?? defaultImagePreset(current, model)),
    } }));
  };
  const toggle = (model: string) => {
    if (!provider.models.includes(model) && provider.models.length >= MAX_PROVIDER_MODELS) { toast.error(`每个提供商最多选择 ${MAX_PROVIDER_MODELS} 个模型`); return; }
    markDirty();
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
    if (!selectedModels.length || !window.confirm(`清空「${displayName}」已选择的 ${selectedModels.length} 个模型？API Key 和连接配置会保留。`)) return;
    markDirty();
    setProvider(current => {
      const next = selectedModels.reduce((result, model) => toggleProviderModel(result, model, group), current);
      return { ...next, isActive: next.models.length ? next.isActive : false };
    });
    setSelection([]); toast.success('已清空当前供应商模型，保存后生效');
  };
  const toggleExpanded = (model: string) => setExpandedModels(current => {
    const next = new Set(current);
    if (next.has(model)) next.delete(model); else next.add(model);
    return next;
  });
  const verifySearch = (model: string) => {
    setVerifyingModel(model);
    void nativeSearch.run(() => verifyProviderWebSearch(provider.provider, model), result => {
      setProvider(current => ({ ...current, capabilityVerification: { ...current.capabilityVerification, [model]: result.verification } }));
      toast.success('原生联网验证成功，已保存实际调用记录');
      onSaved();
    });
  };
  const test = () => discovery.run(async () => {
    if (custom && !provider.baseUrl?.trim()) throw new Error('请填写 Base URL');
    if (custom && !provider.apiKey.trim() && !provider.provider) throw new Error('请填写 API Key');
    const connection = {
      apiKey: provider.apiKey,
      baseUrl: provider.baseUrl,
      apiProtocol: protocol,
      ...(provider.proxyUrl?.trim() ? { proxyUrl: provider.proxyUrl.trim() } : {}),
      ...(provider.provider && provider.clearProxyUrl ? { clearProxyUrl: true } : {}),
    };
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
      if (provider.isActive && !provider.apiKey.trim() && !provider.provider) throw new Error('启用供应商前请填写 API Key');
      if (provider.isActive && !provider.models.length) throw new Error('启用供应商前请至少选择一个模型，或先将供应商设为禁用');
    }
    const capabilities = Object.fromEntries(provider.models.map(model => {
      const saved = provider.capabilities?.[model];
      const flags = group === 'language' ? { ...capabilitiesForProtocol(protocol, group), streaming: false, structuredOutput: false, nativeWebSearch: false, ...saved } : { ...saved, ...capabilitiesForProtocol(protocol, group) };
      if (flags.maxToolCalls !== undefined && flags.maxToolCalls !== null && (!Number.isSafeInteger(flags.maxToolCalls) || flags.maxToolCalls <= 0)) throw new Error(`${model}：最大工具调用次数必须为正整数或留空`);
      return [model, flags];
    }));
    const capabilityVerification = Object.fromEntries(Object.entries(provider.capabilityVerification || {}).filter(([model]) => provider.models.includes(model)));
    const imagePresets = imagePresetsForSave(provider, group);
    const draft = { ...provider, capabilities, capabilityVerification, ...(imagePresets === undefined ? {} : { imagePresets }) };
    await onSave(custom ? { ...draft, apiProtocol: protocol } : draft);
  }, () => { clearDirty(); toast.success(group === 'language' ? '语言供应商已保存' : '已保存'); onSaved(); });
  const remove = () => {
    if (provider.provider && !window.confirm(`确定删除 ${displayName}？`)) return;
    void removal.run(() => onDelete(provider), () => { toast.success('已删除'); onSaved(); });
  };
  const protocolCapabilities = protocolCapabilityLabels(protocol, group);

  return <section className="admin-provider-editor" aria-labelledby={headingId}>
    <header className="admin-provider-editor-head">
      <div className="admin-provider-editor-identity">
        <h3 id={headingId} className="admin-provider-editor-title">{displayName}</h3>
        <p className="admin-provider-editor-meta">
          <span>{custom ? '自定义通道' : '内置通道'}</span>
          <span aria-hidden="true">·</span>
          <span>{PROVIDER_GROUP_LABELS[group]}能力</span>
          <span aria-hidden="true">·</span>
          <span>{custom ? protocolLabel : '内置接口'}</span>
        </p>
      </div>
      <div className="admin-provider-editor-status">
        <button type="button" disabled={busy} onClick={() => updateDraft({ isActive: !provider.isActive })} className={`admin-status-toggle${provider.isActive ? ' is-on' : ''}`} aria-pressed={provider.isActive}>
          <span aria-hidden="true" className="admin-status-dot" />{provider.isActive ? '已启用' : '已停用'}
        </button>
      </div>
    </header>

    <div className="admin-provider-editor-body">
      <fieldset disabled={busy} className="admin-provider-fields">
        {custom && <section className="admin-provider-section">
          <div className="admin-provider-section-head">
            <div><h4>基本信息</h4><p>列表里显示的名称，以及上游使用的调用协议。</p></div>
          </div>
          <div className="admin-field-grid">
            <label className="admin-field"><span>供应商名称</span><input className="input-field settings-pill-input text-sm" value={provider.displayName || ''} onChange={event => updateDraft({ displayName: event.target.value })} maxLength={80} placeholder="例如：公司模型网关" /></label>
            <label className="admin-field"><span>API 协议</span><select className="input-field settings-pill-input w-full text-sm" value={protocol} onChange={event => {
              const apiProtocol = event.target.value as CustomApiProtocol;
              updateConnection({ apiProtocol, ...(group === 'image' && apiProtocol !== 'openai-images' ? { capabilities: Object.fromEntries(Object.entries(provider.capabilities || {}).map(([model, caps]) => [model, { ...caps, maskEditing: false }])) } : {}) });
            }}>{apiProtocolOptions(group).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
          </div>
          {group === 'video' && (() => {
            const meta = videoProtocolMeta(protocol);
            return (
              <div className="mt-3 rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)]/70 p-3 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--fg)]">{meta.shortLabel}</span>
                  <code className="rounded bg-[var(--bg-panel)] px-2 py-0.5 font-mono text-[11px] text-[var(--fg-muted)]">{meta.endpoint}</code>
                </div>
                <p className="text-[var(--fg-muted)] leading-5">适用模型：{meta.modelsHint}</p>
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {meta.modes.map(modeLabel => (
                    <span key={modeLabel} className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-text)]">
                      {modeLabel}
                    </span>
                  ))}
                </div>
                <p className="text-[11px] text-[var(--fg-subtle)]">{meta.note}</p>
              </div>
            );
          })()}
        </section>}

        <section className="admin-provider-section">
          <div className="admin-provider-section-head">
            <div><h4>连接</h4><p>凭据只保存在服务器；列表只显示是否已配置。</p></div>
          </div>
          <label className="admin-field"><span>API Key</span><div className="relative"><input type={showKey ? 'text' : 'password'} className="input-field settings-pill-input pr-10 font-mono text-sm" aria-label="API Key" name={`provider-api-key-${provider.provider || 'new'}`} autoComplete="new-password" data-lpignore="true" data-1p-ignore="true" value={provider.apiKey} onChange={event => updateConnection({ apiKey: event.target.value, clearApiKey: false })} placeholder={provider.apiKeyConfigured ? '已配置（' + provider.apiKeyHint + '），留空保持不变' : 'sk-...'} /><button type="button" onClick={() => setShowKey(value => !value)} className="admin-field-affix" aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}>{showKey ? <EyeOff size={14} /> : <Eye size={14} />}</button></div></label>
          {provider.apiKeyConfigured && <label className="admin-check"><input type="checkbox" checked={provider.clearApiKey === true} onChange={event => updateConnection({ clearApiKey: event.target.checked, apiKey: '' })} />清除已保存的 API Key</label>}
          <label className="admin-field"><span>Base URL {custom ? '(必填)' : '(可选)'}</span><input className="input-field settings-pill-input text-sm" name={`provider-base-url-${provider.provider || 'new'}`} autoComplete="url" value={provider.baseUrl || ''} onChange={event => updateConnection({ baseUrl: event.target.value })} placeholder="https://api.example.com/v1" /></label>
          <p className="field-hint text-xs text-[var(--fg-subtle)]">
            OpenAI 兼容网关与 ChatGPT2API 请保留 <code>/v1</code> 后缀（如 <code>http://host.docker.internal:8000/v1</code>）；ChatGPT2API 的绘图模型（OpenAI Images 协议）与语言/识图模型（如 <code>gpt-5.6</code>、<code>auto</code>）需分别新建独立的「绘图」与「语言」通道。
          </p>
          {(gemini || custom && group !== 'language') && <div className="admin-field"><span>{gemini ? 'HTTP 代理（必填）' : '下载代理（可选，Grok 外链需要）'}<em className="admin-field-note">{provider.proxyConfigured && !provider.clearProxyUrl ? '已配置' : '未配置'}</em></span><div className="relative"><input type={showProxy ? 'text' : 'password'} className="input-field settings-pill-input pr-10 font-mono text-sm" autoComplete="new-password" data-lpignore="true" data-1p-ignore="true" value={provider.proxyUrl || ''} onChange={event => updateConnection({ proxyUrl: event.target.value, clearProxyUrl: false })} placeholder={provider.proxyConfigured ? '留空保持现有代理' : 'http://user:password@host:port 或 socks5://host:port'} /><button type="button" onClick={() => setShowProxy(value => !value)} className="admin-field-affix" aria-label={showProxy ? '隐藏代理' : '显示代理'}>{showProxy ? <EyeOff size={14} /> : <Eye size={14} />}</button></div>{provider.proxyConfigured && <label className="admin-check"><input type="checkbox" checked={provider.clearProxyUrl === true} onChange={event => updateConnection({ clearProxyUrl: event.target.checked, proxyUrl: '' })} />清除已保存的代理</label>}</div>}
          <div className="admin-connection-test">
            <button type="button" disabled={discovery.loading || busy} onClick={() => void test()} className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs">{discovery.loading ? <RefreshCw size={13} className="animate-spin" /> : <Wifi size={13} />}{discovery.loading ? '正在测试' : '测试连接'}</button>
            <span className="admin-connection-hint">{discovered ? `已发现 ${discovered.length} 个可导入模型` : '测试通过后可以批量导入上游模型'}</span>
          </div>
          <RequestFeedback request={discovery} label="连接测试" onRetry={() => void test()} />
        </section>

        <section className="admin-provider-section">
          <div className="admin-provider-section-head">
            <div><h4>模型</h4><p>本组 {selectedModels.length} 个 · 总计 {provider.models.length}/{MAX_PROVIDER_MODELS}{discovered ? ` · 本次发现 ${discovered.length} 个` : ''}</p></div>
            <button type="button" disabled={!selectedModels.length} onClick={clearModels} className="admin-text-action is-danger">一键清空模型</button>
          </div>
          <div className="admin-model-add">
            <input className="input-field settings-pill-input min-w-0 flex-1 py-1.5 font-mono text-xs" value={manualModel} onChange={event => setManualModel(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addManual(); } }} placeholder="手动添加模型 ID（保留完整前缀）" maxLength={128} />
            <button type="button" onClick={addManual} className="btn-ghost inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full p-0" aria-label="添加模型"><Plus size={14} /></button>
          </div>
          {!!selectable.length && <div className="admin-model-import">
            <div className="admin-model-import-head">
              <span>可导入 {selectable.length} 个</span>
              <div className="flex gap-3">
                {group === 'video' && (
                  <button
                    type="button"
                    onClick={() => {
                      const compatible = selectable.filter(model => videoModelProtocolCheck(model, protocol).matched);
                      setSelection(compatible.slice(0, Math.max(0, MAX_PROVIDER_MODELS - provider.models.length)));
                    }}
                    className="admin-text-action"
                  >
                    仅选适配当前协议
                  </button>
                )}
                <button type="button" onClick={() => setSelection(selectable.slice(0, Math.max(0, MAX_PROVIDER_MODELS - provider.models.length)))} className="admin-text-action">全选可导入</button>
                <button type="button" onClick={() => setSelection([])} className="admin-text-action">取消全选</button>
              </div>
            </div>
            <div className="model-import-list max-h-52 overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--bg-panel)] p-2">{selectable.map(model => {
              const check = group === 'video' ? videoModelProtocolCheck(model, protocol) : null;
              return (
                <label key={model} className="flex items-center gap-2 rounded-lg px-2 py-2 text-xs hover:bg-[var(--bg-subtle)]">
                  <input type="checkbox" checked={selection.includes(model)} onChange={event => setSelection(current => event.target.checked ? [...current, model] : current.filter(item => item !== model))} disabled={provider.models.length + selection.length >= MAX_PROVIDER_MODELS && !selection.includes(model) && !provider.models.includes(model)} />
                  <span className="min-w-0 flex-1 break-all font-mono">{model}</span>
                  {check && (
                    check.matched
                      ? <span className="shrink-0 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">适配</span>
                      : <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 dark:text-amber-300">建议 {check.recommendedLabel}</span>
                  )}
                  {discovered && !discovered.includes(model) && <span className="admin-model-known">已配置</span>}
                </label>
              );
            })}</div>
            <button type="button" disabled={!selection.length} onClick={() => { markDirty(); setProvider(current => selection.reduce((result, model) => toggleProviderModel(result, model, group), current)); setSelection([]); }} className="btn-ghost inline-flex h-8 w-fit items-center gap-1.5 rounded-full px-3.5 text-xs"><Plus size={13} />导入已勾选模型 ({selection.length})</button>
          </div>}
          <p className="admin-model-protocol-note">{group === 'language' ? '每个模型独立配置能力；未知与未验证能力不会自动启用联网。' : custom
            ? `图像与视频动作受 API 协议约束${protocolCapabilities.length ? `：${protocolCapabilities.join(' · ')}` : ''}`
            : '内置通道的图像与视频动作由服务端固定'}</p>
          {!!selectedModels.length ? <div className="admin-model-list"><p className="admin-model-list-title">已选模型</p>{selectedModels.map(model => {
            const expanded = expandedModels.has(model);
            const presetAvailable = group === 'image';
            return <div key={model} className={'admin-model-row' + (expanded ? ' is-open' : '')}>
              <div className="admin-model-row-head">
                {presetAvailable
                  ? <button type="button" className="admin-model-toggle" aria-expanded={expanded} aria-label={`${expanded ? '收起' : '展开'} ${model} 出图参数`} onClick={() => toggleExpanded(model)}><ChevronRight size={14} aria-hidden="true" /></button>
                  : <span className="admin-model-toggle is-static" aria-hidden="true" />}
                <span className="admin-model-id">{model}</span>
                {!expanded && presetAvailable && <span className="admin-model-summary">{imagePresetSummary(provider, model)}</span>}
                {group === 'video' && (() => {
                  const check = videoModelProtocolCheck(model, protocol);
                  return check.matched ? (
                    <span className="admin-model-summary">{videoModelSpecSummary(model, protocol)}</span>
                  ) : (
                    <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 dark:text-amber-300" title={`该模型更适合 ${check.recommendedLabel} 协议`}>
                      协议不匹配 · 建议 {check.recommendedLabel}
                    </span>
                  );
                })()}
                <button type="button" onClick={() => toggle(model)} className="admin-model-remove" aria-label={`移除模型 ${model}`}><Trash2 size={13} /></button>
              </div>
              {group === 'language' && <ModelCapabilityFields model={model} protocol={protocol} capability={{ ...capabilitiesForProtocol(protocol, group), ...provider.capabilities?.[model] }} verification={provider.capabilityVerification?.[model]} onChange={patch => updateCapability(model, patch)} onVerify={custom ? () => verifySearch(model) : undefined} verifyDisabled={busy || dirtyFlag || !provider.provider || !provider.isActive} verifying={nativeSearch.loading && verifyingModel === model} />}
              {expanded && presetAvailable && <ImagePresetFields provider={provider} model={model} onChange={update => updateImagePreset(model, update)} />}
            </div>;
          })}</div> : <p className="admin-model-empty">还没有选择模型。可以手动添加模型 ID，或先测试连接后批量导入。</p>}
        </section>

        <RequestFeedback request={nativeSearch} label="原生联网验证" />
        <section className="admin-provider-section admin-provider-section-danger">
          <div className="admin-provider-section-head">
            <div><h4>高级</h4><p>删除通道只移除这里的配置，已生成的图片与记录会保留。</p></div>
          </div>
          <RequestFeedback request={removal} label="供应商删除" onRetry={remove} />
          <button type="button" disabled={busy} onClick={remove} className="admin-danger-action" aria-label={`删除 ${displayName} 配置`}><Trash2 size={14} />删除通道</button>
        </section>
      </fieldset>
      <RequestFeedback request={saving} label="供应商保存" onRetry={() => void save()} />
    </div>

    <footer className="admin-provider-editor-foot">
      <span className="admin-provider-dirty">{dirtyFlag ? '有未保存的修改' : '修改会先校验再保存'}</span>
      <div className="flex items-center gap-2">
        {onClose && <button type="button" className="btn-ghost h-8 rounded-full px-4 text-xs" disabled={busy} onClick={onClose}>取消</button>}
        <button type="button" disabled={busy || discovery.loading} onClick={() => void save()} className="btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-xs font-semibold"><Save size={13} />保存配置</button>
      </div>
    </footer>
  </section>;
}
