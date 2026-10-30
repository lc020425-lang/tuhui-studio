import type { CapabilityVerification, ModelCapabilities } from '../../api';

const FLAGS = [
  ['text', '文本'], ['multimodal', '多模态'], ['streaming', '流式输出'],
  ['structuredOutput', '结构化输出'], ['nativeWebSearch', '原生联网搜索'],
] as const;
export function verifiedWebSearch(capability?: ModelCapabilities, verification?: CapabilityVerification, protocol?: string): boolean {
  return capability?.nativeWebSearch === true && verification?.status === 'verified'
    && Boolean(verification.verifiedAt) && verification.checkedActions.includes('web_search') && (!protocol || verification.protocol === protocol);
}
export function ModelCapabilityFields({ model, capability, verification, protocol, onChange, onVerify, verifying = false, verifyDisabled = false }: {
  model: string; capability: ModelCapabilities; verification?: CapabilityVerification; protocol: string;
  onChange: (patch: Partial<ModelCapabilities>) => void;
  onVerify?: () => void; verifying?: boolean; verifyDisabled?: boolean;
}) {
  const current = verification?.protocol === protocol ? verification : undefined;
  const verified = current?.status === 'verified' && Boolean(current.verifiedAt);
  const label = verified ? '已验证记录' : current?.status === 'unsupported' ? '明确不支持' : '未验证';
  return <fieldset className="grid gap-3 border-t border-[var(--line)] p-3" aria-label={model + ' 能力矩阵'}>
    <legend className="px-1 text-xs">模型能力矩阵</legend>
    <div className="flex flex-wrap gap-x-4 gap-y-2">{FLAGS.map(([key, title]) => <label key={key} className="flex min-h-9 items-center gap-1.5 text-xs"><input type="checkbox" aria-label={model + ' ' + title} checked={capability[key] === true} onChange={event => onChange({ [key]: event.target.checked })} />{title}</label>)}</div>
    <label className="field"><span className="field-label">最大工具调用次数（可选）</span><input type="number" min={1} step={1} value={capability.maxToolCalls ?? ''} aria-label={model + ' 最大工具调用次数'} className="input-field" placeholder="不配置时不发送" onChange={event => onChange({ maxToolCalls: event.target.value === '' ? null : Number(event.target.value) })} /></label>
    <div className="grid gap-1 text-xs text-[var(--fg-muted)]" aria-label={model + ' 能力验证记录'}>
      <p><span className={'badge ' + (verified ? 'badge-success' : current?.status === 'unsupported' ? 'badge-danger' : '')}>{label}</span><span className="ml-2">协议：{protocol}</span></p>
      <p>验证时间：{current?.verifiedAt ? new Date(current.verifiedAt).toLocaleString() : '无实际验证记录'}</p>
      <p className="break-words">已验证动作：{current?.checkedActions.length ? current.checkedActions.join('、') : '无'}</p>
      {current?.errorCode && <p>最近错误：{current.errorCode}</p>}
      <p>{verifiedWebSearch(capability, current, protocol) ? '原生联网已配置且存在 web_search 验证记录；实际联网以本轮来源事件为准。' : '当前不能自动启用原生联网：需配置支持、已验证且动作包含 web_search。'}</p>
      <p>连接测试仅获取模型列表。保存配置后可单独验证原生联网；验证会实际调用模型与搜索工具，可能产生供应商费用。</p>
      {onVerify && capability.nativeWebSearch === true && ['openai-messages', 'openai-responses'].includes(protocol) &&
        <button type="button" className="btn-ghost justify-self-start" disabled={verifyDisabled} aria-label={model + ' 验证原生联网'} onClick={onVerify}>
          {verifying ? '正在验证原生联网…' : '验证原生联网'}
        </button>}
    </div>
  </fieldset>;
}
