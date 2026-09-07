import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, Input, StudioUiScope } from '../../components/studio-ui';
import { useAdminStore, useUserStore } from '../../store';
import { useCreationDialogDirty } from '../creation/dirtyRegistry';
import { responseStatus } from '../assets/validation';
import { adminTaskIdentity, useAdminTaskEpoch, useAdminTaskScope } from './adminSession';
import { getImageTaskConfig, saveImageTaskContract } from './api';
import type { ImageTaskConfig, ImageTaskContract, ImageTaskProvider, SampleQuality } from './types';
import { actualSize, SampleField, SampleNotice } from './ui';
import styles from './samples.module.css';

const declaredSizes = ['1024x1024', '2048x2048', '4096x4096', '1536x1024', '1024x1536', '1536x864', '864x1536'];
const qualities: SampleQuality[] = ['low', 'medium', 'high'];
type Draft = Omit<ImageTaskContract, 'maxReferences'> & { maxReferences: string };
const draftOf = (contract: ImageTaskContract | null): Draft => ({ sizes: [...(contract?.sizes ?? ['1024x1024'])], qualities: [...(contract?.qualities ?? ['medium'])], maxReferences: String(contract?.maxReferences ?? 1) });
const signature = (draft: Draft) => JSON.stringify({ ...draft, sizes: [...draft.sizes].sort(), qualities: [...draft.qualities].sort() });

/** Mounted only in the image group. Does not edit provider activation, credentials or capabilities. */
export function ImageTaskContractEditor({ deferRead = false }: { deferRead?: boolean } = {}) {
  const [opened, setOpened] = useState(!deferRead);
  const token = useAdminStore(state => state.token);
  const roles = useUserStore(state => state.roles);
  const epoch = useAdminTaskEpoch();
  if (!token || (roles.length > 0 && !roles.includes('admin'))) return <StudioUiScope className={styles.panel}><h2>图片任务参数契约</h2><SampleNotice>请使用有权限的管理员账号读取契约。</SampleNotice></StudioUiScope>;
  if (!opened) return <StudioUiScope className={styles.panel}>
    <h2>图片任务参数契约</h2><p className={styles.muted}>为持久图片试样明确实际尺寸、质量和参考图上限。与现有供应商编辑独立，打开后才读取配置，不测试模型或调用提供商。</p>
    <Button variant="secondary" onClick={() => setOpened(true)}>打开图片任务契约</Button>
  </StudioUiScope>;
  const identity = adminTaskIdentity();
  return <ContractSession key={`${identity}:${epoch}`} identity={identity} />;
}
function ContractSession({ identity }: { identity: string }) {
  const scope = useAdminTaskScope(identity);
  const [config, setConfig] = useState<ImageTaskConfig | null>(null);
  const [providerId, setProviderId] = useState(''); const [modelId, setModelId] = useState('');
  const [draft, setDraft] = useState<Draft>(draftOf(null)); const baseline = useRef(signature(draftOf(null)));
  const [busy, setBusy] = useState<'read' | 'save' | ''>(''); const active = useRef<ReturnType<typeof scope.begin> | null>(null);
  const [stale, setStale] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);
  const provider = config?.providers.find(provider => provider.provider === providerId);
  const model = provider?.models.find(model => model.model === modelId);
  const dirty = signature(draft) !== baseline.current;
  useCreationDialogDirty(dirty, scope);
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (scope.isCurrent() && dirtyRef.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload); return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [scope]);
  const resetDraft = (provider: ImageTaskProvider | undefined, modelId?: string) => {
    const selected = provider?.models.find(model => model.model === modelId) ?? provider?.models[0];
    const next = draftOf(selected?.contract ?? null);
    setProviderId(provider?.provider ?? ''); setModelId(selected?.model ?? ''); baseline.current = signature(next); setDraft(next);
  };
  const apply = (data: ImageTaskConfig) => {
    setConfig(data); resetDraft(data.providers.find(provider => provider.provider === providerId) ?? data.providers[0], modelId); setStale(false);
  };
  const begin = (phase: 'read' | 'save') => {
    if (!scope.isCurrent() || active.current) return null;
    const request = scope.begin(); active.current = request; setBusy(phase); setError(''); setNotice(''); return request;
  };
  const finish = (request: ReturnType<typeof scope.begin>) => {
    request.finish(); if (active.current === request) { active.current = null; if (request.current()) setBusy(''); }
  };
  const failure = (e: unknown) => {
    setStale(true);
    setError([409, 412].includes(responseStatus(e) ?? 0) ? '版本冲突：已保留未保存的契约，请重新读取并核对后保存。' : '契约读取或保存未确认；保留现有声明与输入，不会自动写入或重试。');
    if ([401, 403].includes(responseStatus(e) ?? 0)) { setConfig(null); setDiscardAction(null); }
  };
  const read = async () => {
    const request = begin('read'); if (!request) return;
    try { const data = await getImageTaskConfig(request.signal); if (request.current()) apply(data); }
    catch (e) { if (request.current()) failure(e); }
    finally { finish(request); }
  };
  useEffect(() => { void read(); return () => { active.current?.abort(); active.current = null; }; }, [scope]);
  const guard = (action: () => void) => { if (dirty) setDiscardAction(() => action); else action(); };
  const supported = provider?.apiProtocol === 'openai-images' && model?.hasImageInput === true;
  const maxReferences = Number(draft.maxReferences);
  const valid = draft.sizes.length > 0 && draft.sizes.every(size => /^\d+x\d+$/.test(size)) && draft.qualities.length > 0 && draft.qualities.every(quality => qualities.includes(quality))
    && Number.isInteger(maxReferences) && maxReferences >= 1 && maxReferences <= 8;
  const editable = !!config && !busy && !stale;
  const canSave = editable && supported && valid && (dirty || !model?.contract);
  const save = async () => {
    if (!canSave || !config || !provider || !model) return;
    const request = begin('save'); if (!request) return;
    try {
      const data = await saveImageTaskContract({ revision: config.revision, provider: provider.provider, model: model.model, contract: { sizes: [...draft.sizes], qualities: qualities.filter(quality => draft.qualities.includes(quality)), maxReferences } }, request.signal);
      if (request.current()) { apply(data); setNotice('契约已保存。这仍是人工声明，不代表已实测模型能力，也不会自动配置 Key 或启用供应商。'); }
    } catch (e) { if (request.current()) failure(e); }
    finally { finish(request); }
  };
  const sizes = [...new Set([...declaredSizes, ...(model?.contract?.sizes ?? [])])];
  return <StudioUiScope className={styles.panel} aria-label="图片任务参数契约">
    <div className={styles.header}><h2>图片任务参数契约</h2><Button variant="secondary" disabled={!!busy} onClick={() => guard(() => void read())}>重新读取契约</Button></div>
    <SampleNotice>仅支持明确的 OpenAI Images edits 契约，必须有 imageToImage 图片输入能力。这里是人工声明，不是实测能力；不会根据模型名称开启能力，也不执行连接测试或生成请求。</SampleNotice>
    <div className={styles.stack}>
      <p className={styles.muted}>本轮任务协议：OpenAI Images edits 多参考图 Multipart；尺寸原样传递，质量仅 low / medium / high，不转换为其他质量名。</p>
      <p className={styles.muted}>接口必须返回 Base64 PNG 图片数据，由后端解码并私有持久保存；方案 JSON 只引用私有资产，不保存图片字节。</p>
      <p className={styles.muted}>URL-only 结果不会自动跟随或下载。未实测任何供应商能力，不保证绝对保真；请结合生成时产品图进行人工对比。</p>
    </div>
    <p className={styles.muted}>没有契约、未配置 Key 或未启用的供应商／模型不会进入可调用目录。请在现有供应商编辑器明确配置，随后重新读取这里的契约。</p>
    {busy === 'read' && <p role="status">正在读取图片任务契约…</p>}
    {stale && <SampleNotice error>已知契约已过期，保留的输入仅供核对。请主动重新读取，不会自动覆盖其他管理员修改。</SampleNotice>}
    {error && <SampleNotice error>{error}</SampleNotice>}{notice && <SampleNotice>{notice}</SampleNotice>}
    {config && !config.providers.length && <SampleNotice>尚无图片供应商，请先配置明确支持图片输入的 OpenAI Images 供应商。</SampleNotice>}
    {config && <>
      <div className={styles.fields}>
        <SampleField label="契约供应商" value={providerId} disabled={!editable || !config.providers.length} onChange={event => { const next = event.target.value; guard(() => { resetDraft(config.providers.find(provider => provider.provider === next)); setNotice(''); }); }}>
          {!config.providers.length && <option value="">暂无供应商</option>}{config.providers.map(provider => <option key={provider.provider} value={provider.provider}>{provider.label}</option>)}
        </SampleField>
        <SampleField label="契约模型" value={modelId} disabled={!editable || !provider?.models.length} onChange={event => { const next = event.target.value; guard(() => { resetDraft(provider, next); setNotice(''); }); }}>
          {!provider?.models.length && <option value="">暂无模型</option>}{provider?.models.map(model => <option key={model.model} value={model.model}>{model.model}</option>)}
        </SampleField>
      </div>
      {provider && <p className={styles.muted}>供应商状态：{provider.active ? '已启用' : '未启用'} · {provider.apiKeyConfigured ? '已配置 Key（不回显）' : '未配置 Key'} · 协议 {provider.apiProtocol}</p>}
      {model && !model.hasImageInput && <SampleNotice error>必须先在供应商编辑器明确声明 imageToImage 能力；模型名称不是能力证明。</SampleNotice>}
      {model && !model.contract && <SampleNotice>尚未保存契约。1024 × 1024 / medium / 1 张仅是草稿默认值，必须主动保存才会生效。</SampleNotice>}
      {model && <>
        <fieldset className={styles.options} disabled={!editable || !supported}><legend>允许的实际输出尺寸</legend>{sizes.map(size => <label key={size} className={styles.check}><input type="checkbox" checked={draft.sizes.includes(size)} onChange={event => setDraft({ ...draft, sizes: event.target.checked ? [...draft.sizes, size] : draft.sizes.filter(value => value !== size) })} />{actualSize(size)}</label>)}</fieldset>
        <fieldset className={styles.options} disabled={!editable || !supported}><legend>允许的质量（原样传递）</legend>{qualities.map(quality => <label key={quality} className={styles.check}><input type="checkbox" checked={draft.qualities.includes(quality)} onChange={event => setDraft({ ...draft, qualities: event.target.checked ? [...draft.qualities, quality] : draft.qualities.filter(value => value !== quality) })} />{quality}</label>)}</fieldset>
        <Input label="最多参考图数量" type="number" min={1} max={8} step={1} value={draft.maxReferences} disabled={!editable || !supported} onChange={event => setDraft({ ...draft, maxReferences: event.target.value })} description="明确声明 1–8 张；保存不会修改或开启任何模型能力。" />
        {!valid && <SampleNotice error>请至少选择一种实际尺寸和质量，参考图上限必须为 1–8 的整数。</SampleNotice>}
      </>}
    </>}
    <div className={styles.actions}><Button disabled={!canSave} loading={busy === 'save'} onClick={() => void save()}>保存图片任务契约</Button><span className={styles.muted}>{dirty ? '契约有未保存修改' : config ? `配置修订 ${config.revision}` : '尚未取得契约'}</span></div>
    <Dialog open={!!discardAction} onOpenChange={open => { if (!open) setDiscardAction(null); }} title="放弃未保存的契约修改？" description="只丢弃本编辑器的契约草稿，不会更改其他供应商编辑器。" footer={<><Button variant="secondary" onClick={() => setDiscardAction(null)}>继续编辑契约</Button><Button variant="danger" onClick={() => { const action = discardAction; setDiscardAction(null); action?.(); }}>放弃契约修改并继续</Button></>}><p>切换供应商、模型或重新读取会替换当前契约草稿。</p></Dialog>
  </StudioUiScope>;
}
