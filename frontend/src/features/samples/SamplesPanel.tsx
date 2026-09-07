import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, Input, StudioUiScope, Textarea } from '../../components/studio-ui';
import { useUserStore } from '../../store';
import { sessionIdentity, useSessionEpoch } from '../creation/scope';
import { useCreationDialogDirty } from '../creation/dirtyRegistry';
import { SamplePreview, resultKey } from './SamplePreview';
import { SamplesComparison } from './SamplesComparison';
import { useSamples } from './useSamples';
import type { SampleJob, SampleQuality } from './types';
import { actualSize, blockerLabel, sampleJobHint, SampleField, SampleNotice } from './ui';
import styles from './samples.module.css';

export interface SamplesPanelProps {
  schemeId: string; identity: string; revision: number; inputRevision: number;
  parentBlocked: { dirty: boolean; busy: boolean; needsRefresh: boolean; read: boolean };
  onWorkspaceChanged: () => void | Promise<unknown>;
}
const statusLabels: Record<SampleJob['status'], string> = { queued: '排队中', generating: '生成中', saving: '保存中', succeeded: '已成功', failed: '失败', interrupted: '已中断／结果待核对' };
/** A new mounted lifetime for every project/scheme/session transition, including A→B→A. */
export function SamplesPanel(props: SamplesPanelProps) {
  const epoch = useSessionEpoch();
  if (props.identity !== sessionIdentity()) return <StudioUiScope className={styles.panel}><h2>持久图片试样</h2><SampleNotice error>身份或权限已变化，请重新读取工作区。</SampleNotice><Button disabled>提交新一轮试样</Button></StudioUiScope>;
  return <SessionSamples key={JSON.stringify([props.schemeId, props.identity, epoch])} {...props} />;
}
function SessionSamples(props: SamplesPanelProps) {
  const samples = useSamples(props);
  const isAdmin = useUserStore(state => state.roles.includes('admin'));
  const { view, scope, attempt } = samples;
  const [params, setParams] = useState({ model: '', size: '', quality: '' });
  const [count, setCount] = useState('2'); const [parametersDirty, setParametersDirty] = useState(false);
  useCreationDialogDirty(parametersDirty, scope);
  const [accessible, setAccessible] = useState<Record<string, boolean>>({});
  const availability = useCallback((key: string, available: boolean) => setAccessible(previous => previous[key] === available ? previous : { ...previous, [key]: available }), []);
  const [reconcileJob, setReconcileJob] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false); const [note, setNote] = useState('');
  const [localError, setLocalError] = useState('');
  const [comparison, setComparison] = useState<{ batchId: string; jobId: string } | null>(null);
  const comparisonBatch = view?.batches.find(batch => batch.id === comparison?.batchId);
  const comparisonJob = comparisonBatch?.jobs.find(job => job.id === comparison?.jobId);
  const models = (view?.models ?? []).filter(model => model.sizes.length > 0 && model.qualities.length > 0);
  const model = models.find(model => model.selection === params.model) ?? models[0];
  const size = model?.sizes.find(size => size.value === params.size)?.value ?? model?.sizes[0]?.value ?? '';
  const quality = model?.qualities.find(quality => quality === params.quality) ?? (model?.qualities.includes('medium') ? 'medium' : model?.qualities[0]) ?? '';
  // Persist normalization too: a temporarily removed value must not revive when another contract arrives.
  useEffect(() => { setParams(previous => previous.model === (model?.selection ?? '') && previous.size === size && previous.quality === quality ? previous : { model: model?.selection ?? '', size, quality }); }, [model?.selection, size, quality]);
  const blocked = samples.blocked || !!attempt;
  const countValid = Number.isInteger(Number(count)) && Number(count) >= 1 && Number(count) <= 4;
  const ready = !blocked && !!view?.directionChoiceId && view.inputRevision > 0 && !view.blockers.length && !!model && !!size && !!quality
    && countValid;
  const submit = () => {
    if (!ready || !view || !model) return;
    let requestKey: string;
    try { requestKey = crypto.randomUUID(); } catch { setLocalError('浏览器无法生成安全的 UUID；没有发送图片任务，请在本机或安全连接环境重试。'); return; }
    setLocalError(''); setParametersDirty(false);
    void samples.submit({ revision: view.revision, inputRevision: view.inputRevision, requestKey, modelSelection: model.selection, size, quality: quality as SampleQuality, count: Number(count) });
  };
  const blockedByParent = Object.values(props.parentBlocked).some(Boolean);
  return <StudioUiScope className={styles.panel} aria-label="持久图片试样">
    <div className={styles.header}><div className={styles.stack}><h2>持久图片试样</h2><p className={styles.muted}>逐张保存到私有素材，轮次和状态由服务器记录。重新提交是新轮次，不覆盖旧结果。</p></div><Button variant="secondary" disabled={samples.reading || !!samples.phase} onClick={() => void samples.read()}>刷新试样记录</Button></div>
    {samples.reading && <p role="status">正在读取试样记录…</p>}
    {samples.stale && view && <SampleNotice error>已知结果已过期，保留的图片和记录仅供核对；刷新成功后才能继续操作。</SampleNotice>}
    {(samples.error || localError) && <SampleNotice error>{samples.error || localError}</SampleNotice>}
    {samples.notice && <SampleNotice>{samples.notice}</SampleNotice>}
    {blockedByParent && <SampleNotice>工作区有未保存输入、正在读写或需要刷新。试样记录仍可查看，请先完成工作区处理再提交或采用。</SampleNotice>}
    {view && view.inputRevision !== props.inputRevision && <SampleNotice error>工作区输入版本已变化，请先刷新工作区核对；不会自动覆盖输入。</SampleNotice>}
    {view && !view.directionChoiceId && <SampleNotice>请先采用当前输入版本的文字方向。</SampleNotice>}
    {view && models.length === 0 && <SampleNotice>尚无可调用的图片模型。请管理员明确 imageToImage 能力、保存 OpenAI Images edits 参数契约、配置 Key 并启用供应商；缺契约、未配置 Key 或未启用均不能调用。</SampleNotice>}
    {view?.blockers.filter(code => (code !== 'direction_required' || view.directionChoiceId) && (code !== 'image_task_model_unavailable' || models.length > 0)).map((code, index) => <SampleNotice key={`${index}:${code}`}>{blockerLabel(code)}</SampleNotice>)}
    <div className={styles.fields}>
      <SampleField label="图片任务模型" value={model?.selection ?? ''} disabled={blocked || !model} onChange={event => { setParametersDirty(true); setParams({ model: event.target.value, size: '', quality: '' }); }}>
        {!model && <option value="">暂无可调用模型</option>}{models.map(model => <option key={model.selection} value={model.selection}>{model.label}</option>)}
      </SampleField>
      <SampleField label="实际输出尺寸" value={size} disabled={blocked || !model} description="按契约发送实际像素，不会把 3:2 暗改为 16:9。" onChange={event => { setParametersDirty(true); setParams({ ...params, size: event.target.value }); }}>
        {!size && <option value="">暂无尺寸契约</option>}{model?.sizes.map(size => <option key={size.value} value={size.value}>{size.label}</option>)}
      </SampleField>
      <SampleField label="图片质量" value={quality} disabled={blocked || !model} onChange={event => { setParametersDirty(true); setParams({ ...params, quality: event.target.value }); }}>
        {!quality && <option value="">暂无质量契约</option>}{model?.qualities.map(quality => <option key={quality} value={quality}>{quality}</option>)}
      </SampleField>
      <Input label="试样数量" type="number" min={1} max={4} step={1} value={count} error={!countValid ? '请输入 1–4 的整数，再提交试样。' : undefined} disabled={blocked} onChange={event => { setParametersDirty(true); setCount(event.target.value); }} description="每轮 1–4 张，逐张成功即可预览。" />
    </div>
    {model && <p className={styles.muted}>当前人工声明：最多 {model.maxReferences} 张参考图。仅使用已保存的正式引用，不会改动或删除产品基准图。</p>}
    <div className={styles.actions}><Button disabled={!ready} loading={samples.phase === 'submit'} onClick={submit}>提交新一轮试样</Button></div>
    {attempt && <SampleNotice><div className={styles.stack}><p>本次原请求标识：<code className={styles.code}>{attempt.requestKey}</code></p><p className={styles.code}>{attempt.modelSelection} · {actualSize(attempt.size)} · {attempt.quality} · {attempt.count} 张 · 修订 {attempt.revision} / 输入 {attempt.inputRevision}</p><p>查询只读取服务端记录。未知提交不会自动重发；同键重试使用原始参数，不使用当前控件值。切换页面后可从服务器历史恢复。</p><div className={styles.actions}><Button variant="secondary" disabled={!!samples.phase || blockedByParent || samples.denied} onClick={() => void samples.lookup()}>查询提交结果</Button><Button variant="secondary" disabled={!!samples.phase || blockedByParent || samples.denied} onClick={() => void samples.submit(attempt, true)}>以原请求标识重试</Button></div></div></SampleNotice>}
    {view?.selectedSample && <section className={styles.stack} aria-label="已采用试样"><h3>已采用试样</h3><SamplePreview key={resultKey(view.selectedSample)} result={view.selectedSample} scope={scope} label="已采用试样" /><SampleNotice>仅解锁 configuration（整套配置准备）。整套生成尚未实现，不会发起整套任务。</SampleNotice></section>}
    {view && !view.batches.length && <p className={styles.muted}>尚无试样记录。准备好方向和图片任务契约后，可提交第一轮。</p>}
    {view?.batches.map(batch => {
      const old = batch.stale || batch.inputRevision !== props.inputRevision || batch.inputRevision !== view.inputRevision;
      return <section key={batch.id} className={styles.stack} aria-label={`试样轮次 ${batch.id}`}>
        <div><h3>轮次 <span className={styles.code}>{batch.id}</span>{old ? ' · 旧输入／仅供查看' : ' · 当前输入'}</h3><p className={styles.muted}>{batch.createdAt} · 输入 {batch.inputRevision} · {batch.modelSelection} · {actualSize(batch.size)} · {batch.quality}</p></div>
        <div className={styles.grid}>{batch.jobs.map(job => {
          const chosen = view.selectedSample?.jobId === job.id;
          const selectable = !blocked && !old && !!view.directionChoiceId && job.status === 'succeeded' && !!job.result && accessible[resultKey(job.result)] && !chosen;
          const canReconcile = isAdmin && view.canReconcile && job.status !== 'succeeded' && (job.status === 'interrupted' || /unknown|uncertain/i.test(job.errorCode ?? ''));
          return <article key={job.id} className={styles.card} aria-label={`试样 ${job.ordinal}`}><h3>试样 {job.ordinal} · {statusLabels[job.status]}</h3>
            {job.status === 'succeeded' && job.result && <SamplePreview key={resultKey(job.result)} result={job.result} scope={scope} label={`试样 ${job.ordinal}`} onAvailability={availability} />}
            {job.status === 'succeeded' && !job.result && <SampleNotice error>任务已完成，但试样文件当前不可访问。请刷新记录并核对素材权限；不会使用其他图片代替，也不能采用此结果。</SampleNotice>}
            {job.status === 'succeeded' && job.result && <Button variant="secondary" onClick={() => setComparison({ batchId: batch.id, jobId: job.id })}>与生成时产品图对比</Button>}
            <p className={styles.muted}>模型尝试 {job.modelAttempts} 次 · 存储尝试 {job.storageAttempts} 次</p>
            {job.errorCode && <><p className={styles.muted}>{sampleJobHint(job.errorCode)}</p><p className={styles.code}>错误代码：{job.errorCode}</p></>}
            <p className={styles.muted}>创建：{job.createdAt}{job.finishedAt ? ` · 结束：${job.finishedAt}` : ''}</p>
            <Button variant={chosen ? 'secondary' : 'primary'} disabled={!selectable} onClick={() => { if (selectable) void samples.select(job); }}>{chosen ? `已采用试样 ${job.ordinal}` : `采用试样 ${job.ordinal}`}</Button>
            {canReconcile && <Button variant="secondary" disabled={blocked} onClick={() => { setReconcileJob(job.id); setConfirmed(false); setNote(''); }}>已在提供商核对后释放未知占位</Button>}
          </article>;
        })}</div>
      </section>;
    })}
    {view?.hasMore && <Button variant="secondary" disabled={samples.reading || !!samples.phase || samples.stale || samples.denied} onClick={() => void samples.read(view.page + 1)}>加载更早轮次</Button>}
    {comparisonBatch && comparisonJob && <SamplesComparison batch={comparisonBatch} job={comparisonJob} scope={scope} onClose={() => setComparison(null)} />}
    <Dialog open={!!reconcileJob && isAdmin && !!view?.canReconcile} onOpenChange={open => { if (!open && samples.phase !== 'reconcile') setReconcileJob(null); }} title="释放已核对的未知占位" description="仅记录管理员已完成的提供商核对，不会重新请求模型。" footer={<><Button variant="secondary" disabled={samples.phase === 'reconcile'} onClick={() => setReconcileJob(null)}>取消</Button><Button disabled={!confirmed || [...note.trim()].length < 12 || samples.blocked} loading={samples.phase === 'reconcile'} onClick={async () => { if (reconcileJob && confirmed && await samples.reconcile(reconcileJob, note)) setReconcileJob(null); }}>确认释放占位</Button></>}>
      <div className={styles.stack}><SampleNotice>请先在提供商后台确认本次请求的真实结果。勿输入 API Key、令牌或其他凭据。</SampleNotice><label className={styles.check}><input type="checkbox" checked={confirmed} disabled={!!samples.phase} onChange={event => setConfirmed(event.target.checked)} />我已在提供商核对，不需要再次请求模型</label><Textarea label="核对说明" value={note} disabled={!!samples.phase} onChange={event => setNote(event.target.value)} description="至少 12 个字符，仅记录核对结论，不要粘贴 Key。" /></div>
    </Dialog>
  </StudioUiScope>;
}
