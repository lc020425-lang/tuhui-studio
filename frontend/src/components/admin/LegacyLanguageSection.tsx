import { useCallback, useEffect, useState } from 'react';
import { Plus, Save, Trash2, Wifi } from 'lucide-react';
import toast from 'react-hot-toast';
import { AdminLanguageModelConfig, LanguageApiProtocol, discoverAdminLanguageModels, getAdminLanguageModel, updateAdminLanguageModel } from '../../api';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import { LANGUAGE_API_PROTOCOL_OPTIONS, uniqueModels } from './providerModels';

export function LegacyLanguageSection({ revision, onSaved }: { revision: number; onSaved: () => void }) {
  const [config, setConfig] = useState<AdminLanguageModelConfig>({ group: 'language', apiKey: '', apiKeyConfigured: false, model: '', models: [], baseUrl: '', apiProtocol: 'openai-messages', protocols: {} });
  const [known, setKnown] = useState<string[]>([]);
  const [manual, setManual] = useState('');
  const request = useAdminRequest('旧语言配置加载失败');
  const discovery = useAdminRequest('获取语言模型失败');
  const saving = useAdminRequest('保存旧语言配置失败');
  const { run: runLoad } = request;
  const load = useCallback(() => runLoad(() => getAdminLanguageModel('language'), result => { setConfig({ ...result, apiProtocol: result.apiProtocol || 'openai-messages', protocols: result.protocols || {} }); setKnown(uniqueModels([result.model, ...result.models].filter(Boolean))); }), [runLoad]);
  useEffect(() => { void load(); }, [load, revision]);
  const selected = uniqueModels([config.model, ...config.models].filter(Boolean));
  const update = (patch: Partial<AdminLanguageModelConfig>) => setConfig(current => ({ ...current, ...patch }));
  const updateConnection = (patch: Partial<AdminLanguageModelConfig>) => { discovery.invalidate(); update(patch); };
  const add = (value: string) => {
    const model = value.trim();
    if (!model) return;
    if (model.length > 128) { toast.error('模型 ID 最多 128 个字符'); return; }
    if (!selected.includes(model) && selected.length >= 500) { toast.error('每个模型组最多添加 500 个模型'); return; }
    setKnown(current => uniqueModels([...current, model])); setManual('');
    update({ model: config.model || model, models: uniqueModels([...selected, model]), protocols: { ...config.protocols, [model]: config.protocols[model] || config.apiProtocol } });
  };
  const remove = (model: string) => { const models = selected.filter(item => item !== model); const protocols = { ...config.protocols }; delete protocols[model]; update({ model: config.model === model ? models[0] || '' : config.model, models, protocols }); };
  const clear = () => { if (selected.length && window.confirm(`清空语言模型组已添加的 ${selected.length} 个模型？API Key 和 Base URL 会保留。`)) { update({ model: '', models: [], protocols: {} }); toast.success('已清空当前模型列表，保存后生效'); } };
  const discover = () => discovery.run(async () => {
    if (!config.baseUrl.trim()) throw new Error('请先填写 Base URL');
    if (!config.apiKey.trim() && (!config.apiKeyConfigured || config.clearApiKey)) throw new Error('请先填写 API Key');
    return discoverAdminLanguageModels('language', { apiKey: config.apiKey, baseUrl: config.baseUrl.trim(), apiProtocol: config.apiProtocol });
  }, result => { const models = result.models.filter(model => typeof model === 'string' && model.trim()).map(model => model.trim()); setKnown(current => uniqueModels([...current, ...models])); toast.success(`发现 ${models.length} 个模型`); });
  const save = () => saving.run(async () => {
    if (!config.baseUrl.trim()) throw new Error('请填写 Base URL');
    if (selected.length && !config.model.trim()) throw new Error('请选择默认模型');
    return updateAdminLanguageModel('language', { apiKey: config.apiKey, clearApiKey: !config.apiKey.trim() && config.clearApiKey === true, model: config.model.trim(), models: selected, baseUrl: config.baseUrl.trim(), apiProtocol: config.apiProtocol, protocols: config.protocols });
  }, () => { toast.success('语言模型配置已保存'); void load(); onSaved(); });
  return <div>
    <RequestFeedback request={request} label="旧语言配置" onRetry={() => void load()} />
    {(config.models.length > 0 || config.apiKeyConfigured || config.baseUrl) && <details className="card p-4"><summary className="cursor-pointer text-sm font-medium">旧语言配置兼容区</summary><p className="my-3 text-xs">旧文本/多模态配置会继续作为独立兼容供应商运行。建议新供应商验证成功后再清理旧模型。</p>
      <fieldset disabled={saving.loading || request.loading} className="space-y-4"><div className="flex items-center justify-between"><h3 className="font-semibold text-white">语言模型</h3><button type="button" onClick={clear} disabled={!selected.length} className="text-xs text-red-400">一键清空模型</button></div>
        <label className="block"><span className="mb-1.5 block text-xs">API Key</span><input className="input-field font-mono text-sm" type="password" autoComplete="new-password" placeholder={config.apiKeyConfigured ? '留空保持现有密钥' : '输入 API Key'} value={config.apiKey} onChange={event => updateConnection({ apiKey: event.target.value, ...(event.target.value.trim() ? { clearApiKey: false } : {}) })} /></label>
        <div className="grid gap-4 sm:grid-cols-2"><label><span className="mb-1.5 block text-xs">Base URL</span><input className="input-field text-sm" value={config.baseUrl} onChange={event => updateConnection({ baseUrl: event.target.value })} /></label><label><span className="mb-1.5 block text-xs">默认调用协议</span><select className="input-field w-full text-sm" value={config.apiProtocol} onChange={event => updateConnection({ apiProtocol: event.target.value as LanguageApiProtocol })}>{LANGUAGE_API_PROTOCOL_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label></div>
        <div className="flex items-center justify-between text-xs"><span>语言模型选择 · 已添加 {selected.length}/500 个</span><button type="button" disabled={discovery.loading} onClick={() => void discover()} className="btn-ghost flex items-center gap-2 px-3 py-2"><Wifi size={12} />获取模型</button></div>
        <div className="grid gap-3 sm:grid-cols-2"><label><span className="mb-1.5 block text-xs">添加模型</span><select className="input-field w-full text-sm" value="" onChange={event => add(event.target.value)} disabled={selected.length >= 500}><option value="">选择要添加的模型</option>{known.filter(model => !selected.includes(model)).map(model => <option key={model} value={model}>{model}</option>)}</select></label><label><span className="mb-1.5 block text-xs">默认模型</span><select className="input-field w-full text-sm" value={config.model} onChange={event => update({ model: event.target.value })} disabled={!selected.length}>{!selected.length && <option value="">请先添加模型</option>}{selected.map(model => <option key={model} value={model}>{model}</option>)}</select></label></div>
        <div className="flex gap-2"><input className="input-field min-w-0 flex-1 font-mono text-xs" value={manual} onChange={event => setManual(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add(manual); } }} placeholder="手动添加模型 ID" maxLength={128} /><button type="button" onClick={() => add(manual)} className="btn-ghost px-3" aria-label="添加旧语言模型"><Plus size={14} /></button></div>
        <div className="space-y-2">{selected.map(model => <div key={model} className="flex flex-wrap items-center gap-3 rounded-md border border-surface-border/55 px-3 py-2 text-xs"><span className="min-w-0 flex-1 break-all font-mono">{model}</span>{config.model === model && <span>默认</span>}<select className="input-field h-8 w-[210px] text-xs" value={config.protocols[model] || config.apiProtocol} onChange={event => update({ protocols: { ...config.protocols, [model]: event.target.value as LanguageApiProtocol } })}>{LANGUAGE_API_PROTOCOL_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select><button type="button" onClick={() => remove(model)} className="text-red-400" aria-label={`移除模型 ${model}`}><Trash2 size={13} /></button></div>)}</div>
        <div className="flex items-center justify-between border-t border-surface-border/60 pt-4">{config.apiKeyConfigured && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={config.clearApiKey === true} onChange={event => updateConnection({ clearApiKey: event.target.checked })} />清除已保存密钥</label>}<button type="button" onClick={() => void save()} className="btn-primary flex items-center gap-2 px-4 py-2 text-sm"><Save size={14} />保存配置</button></div>
      </fieldset><RequestFeedback request={discovery} label="语言模型发现" onRetry={() => void discover()} /><RequestFeedback request={saving} label="旧语言保存" onRetry={() => void save()} />
    </details>}
  </div>;
}
