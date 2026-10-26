import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/es/locale/zh_CN';
import { Bookmark, BookmarkCheck, Brush, ClipboardPaste, Download, ImagePlus, LoaderCircle, Upload } from 'lucide-react';
import toast from 'react-hot-toast';
import { getCurrentUser, getGenerateStatus, getImageModelProviders, getPublicSiteConfig, keepGeneratedImage, providerModelLabel, type PublicProvider } from '../api';
import { useThemeStore, useUserStore } from '../store';
import { ImageMaskEditor, type CanvasImageMaskEditPayload } from '../infinite-canvas/components/canvas/canvas-node-mask-edit-dialog';
import { appAntTheme } from '../theme/antTheme';
import { isAcceptedReferenceType, toReferenceDataUrl } from '../services/referenceImages';
import { ImageLightbox } from '../components/common/ImageLightbox';
import { PageToolbar } from '../components/layout/PageToolbar';
import { ParamSelect } from '../components/workspace/ParamSelect';
import { ProgressiveImage } from '../components/common/ProgressiveImage';
import { createIdempotencyKey, submitGenerationWithIdempotency } from '../services/generationSubmission';
import { subscribeProviderCatalogUpdates } from '../providerCatalogEvents';
import { maskEditingProviders, maskEditAspectRatio, readMaskEditHistory, writeMaskEditHistory, takeMaskEditHandoff, type MaskEditHandoff, type MaskEditTask } from '../services/maskEdit';

const pending = (task: Pick<MaskEditTask, 'status'>) => task.status === 'pending' || task.status === 'running';
const message = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
const isMissingTask = (error: unknown) => {
  if (!error || typeof error !== 'object') return false;
  const status = (error as { response?: { status?: number } }).response?.status;
  return status === 404 || status === 410;
};

export function MaskEditPage() {
  const owner = useUserStore(state => state.userId);
  return owner ? <MaskEditWorkspace key={owner} owner={owner} /> : null;
}

function MaskEditWorkspace({ owner }: { owner: string }) {
  const mode = useThemeStore(state => state.mode);
  const theme = useThemeStore(state => state.theme);
  const [source, setSource] = useState<MaskEditHandoff | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [providers, setProviders] = useState<PublicProvider[]>([]);
  const [model, setModel] = useState('');
  const [loadingModels, setLoadingModels] = useState(true);
  const [modelsError, setModelsError] = useState('');
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [tasks, setTasks] = useState<MaskEditTask[]>(() => readMaskEditHistory(owner));
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [pollError, setPollError] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const sourceVersion = useRef(0);
  const sending = useRef(false);
  const incoming = useRef<MaskEditHandoff | null>(null);
  const lastRequest = useRef<{ signature: string; key: string } | null>(null);
  const activeCount = tasks.filter(pending).length;
  const busy = submitting || activeCount > 0;
  const ownsPage = useCallback(() => mounted.current && useUserStore.getState().userId === owner, [owner]);
  const options = useMemo(() => providers.flatMap(provider => provider.models.map(id => ({
    value: JSON.stringify([provider.provider, id]), provider: provider.provider, model: id,
    label: providerModelLabel(provider, id) + ' · ' + (provider.label || provider.provider),
    ratios: provider.aspectRatios?.[id] || [],
  }))), [providers]);
  const selected = options.find(option => option.value === model);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; sourceVersion.current += 1; }; }, []);
  useEffect(() => { writeMaskEditHistory(owner, tasks); }, [owner, tasks]);
  useEffect(() => subscribeProviderCatalogUpdates(() => setCatalogRevision(value => value + 1)), []);
  useEffect(() => {
    let cancelled = false;
    setLoadingModels(true); setModelsError('');
    Promise.all([getImageModelProviders(), getPublicSiteConfig().catch(() => ({} as Record<string, string>))]).then(([all, defaults]) => {
      if (cancelled) return;
      const available = maskEditingProviders(all);
      setProviders(available);
      const values = available.flatMap(provider => provider.models.map(id => JSON.stringify([provider.provider, id])));
      const preferred = JSON.stringify([defaults.default_provider, defaults.default_model]);
      setModel(current => values.includes(current) ? current : values.includes(preferred) ? preferred : values[0] || '');
    }).catch(error => { if (!cancelled) setModelsError(message(error, '模型读取失败')); })
      .finally(() => { if (!cancelled) setLoadingModels(false); });
    return () => { cancelled = true; };
  }, [catalogRevision]);

  const loadSource = useCallback(async (input: Blob | string, title: string, canvasId?: string) => {
    const version = ++sourceVersion.current;
    setLoadingImage(true); setSubmitError('');
    try {
      const dataUrl = await toReferenceDataUrl(input, { normalizeOrientation: true });
      if (!ownsPage() || version !== sourceVersion.current) return;
      setSource({ dataUrl, title, canvasId });
      lastRequest.current = null;
    } catch (error) { if (ownsPage() && version === sourceVersion.current) toast.error(message(error, '图片读取失败')); }
    finally { if (ownsPage() && version === sourceVersion.current) setLoadingImage(false); }
  }, [ownsPage]);
  useEffect(() => {
    incoming.current ??= takeMaskEditHandoff(owner);
    if (incoming.current) void loadSource(incoming.current.dataUrl, incoming.current.title, incoming.current.canvasId);
  }, [owner, loadSource]);

  const addFile = (file?: File) => {
    if (!file || busy || loadingImage) return;
    if (!isAcceptedReferenceType(file.type)) { toast.error('请选择 PNG、JPEG 或 WebP 图片'); return; }
    void loadSource(file, file.name);
  };
  const paste = async () => {
    if (busy || loadingImage) return;
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find(isAcceptedReferenceType);
        if (type) { await loadSource(await item.getType(type), '粘贴的图片'); return; }
      }
      toast.error('剪贴板中没有图片');
    } catch { toast.error('无法读取剪贴板，也可以直接按 Ctrl / Cmd + V 粘贴图片'); }
  };
  const pendingIds = tasks.filter(pending).map(task => task.id).join(',');
  useEffect(() => {
    if (!pendingIds) { setPollError(false); return; }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const ids = pendingIds.split(',');
      const results = await Promise.allSettled(ids.map(id => getGenerateStatus(id)));
      if (cancelled || !ownsPage()) return;
      const statuses = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
      const missingIds = new Set(ids.filter((_, index) => {
        const result = results[index];
        return result.status === 'rejected' && isMissingTask(result.reason);
      }));
      setPollError(results.some(result => result.status === 'rejected' && !isMissingTask(result.reason)));
      setTasks(current => current.map(task => {
        if (missingIds.has(task.id)) return { ...task, status: 'failed', error: '该改图任务已失效或被删除，请重新提交。' };
        const status = statuses.find(item => item.id === task.id);
        return status ? { ...task, status: status.status, imageUrl: status.imageUrl || task.imageUrl, thumbnailUrl: status.thumbnailUrl || task.thumbnailUrl, error: status.error || '' } : task;
      }));
      if (statuses.some(status => status.status === 'completed' || status.status === 'failed')) {
        const token = useUserStore.getState().token;
        if (token) void getCurrentUser().then(profile => useUserStore.getState().applyProfile(token, profile)).catch(() => undefined);
      }
      if (results.some(result => result.status === 'rejected' ? !isMissingTask(result.reason) : pending(result.value))) {
        timer = setTimeout(() => void poll(), 2000);
      }
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [pendingIds, ownsPage]);

  const confirm = async (edit: CanvasImageMaskEditPayload) => {
    if (!source || loadingImage || sending.current || busy) return;
    if (!edit.generate) return;
    if (!selected) { setSubmitError('请先选择支持图片编辑的模型'); return; }
    const signature = JSON.stringify([source.dataUrl, edit.inpaintMaskDataUrl, edit.prompt, selected.value]);
    if (lastRequest.current?.signature !== signature) lastRequest.current = { signature, key: createIdempotencyKey() };
    const version = sourceVersion.current;
    sending.current = true; setSubmitting(true); setSubmitError('');
    try {
      const result = await submitGenerationWithIdempotency({
        provider: selected.provider, model: selected.model,
        prompt: '只修改蒙版指定的区域，保留其余画面的主体、构图和光影，不添加蒙版颜色。修改要求：' + edit.prompt,
        sourceImage: source.dataUrl, mask: edit.inpaintMaskDataUrl, maskMode: 'guided',
        ...maskEditAspectRatio(edit.width, edit.height, selected.ratios),
      }, lastRequest.current.key);
      if (!ownsPage()) return;
      setTasks(current => [{ id: result.id, prompt: edit.prompt, sourceName: source.title,
        status: result.pending ? 'pending' : 'completed', imageUrl: result.imageUrl || '', createdAt: new Date().toISOString() } as MaskEditTask,
        ...current.filter(task => task.id !== result.id)].slice(0, 20));
      lastRequest.current = null;
      toast.success('蒙版改图已提交');
    } catch (error) { if (ownsPage() && version === sourceVersion.current) setSubmitError(message(error, '提交失败，请重试')); }
    finally { sending.current = false; if (ownsPage()) setSubmitting(false); }
  };
  const keep = async (task: MaskEditTask) => {
    if (saving) return;
    setSaving(task.id);
    try {
      const response = await keepGeneratedImage(task.id, !task.kept);
      if (ownsPage()) setTasks(current => current.map(item => item.id === task.id ? { ...item, kept: response.kept } : item));
    } catch (error) { toast.error(message(error, '保存失败')); }
    finally { if (ownsPage()) setSaving(null); }
  };

  return <ConfigProvider locale={zhCN} theme={appAntTheme(theme, mode)}>
    <div className="page mask-page" onPaste={event => {
      const file = Array.from(event.clipboardData.files).find(file => isAcceptedReferenceType(file.type));
      if (file && !busy && !loadingImage) { event.preventDefault(); addFile(file); }
    }} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); addFile(event.dataTransfer.files[0]); } }}>
      <PageToolbar>
        <div className="toolbar-actions">
          <button className="btn-ghost btn-sm" type="button" disabled={busy || loadingImage} onClick={() => void paste()}><ClipboardPaste size={14} />粘贴图片</button>
          <button className="btn-primary btn-sm" type="button" disabled={busy || loadingImage} onClick={() => fileInput.current?.click()}>{loadingImage ? <LoaderCircle size={14} className="animate-spin" /> : <Upload size={14} />}{source ? '更换图片' : '上传图片'}</button>
        </div>
      </PageToolbar>
      <input type="file" ref={fileInput} hidden accept="image/png,image/jpeg,image/webp" onChange={event => { addFile(event.target.files?.[0]); event.target.value = ''; }} />
      <section className="mask-edit-editor panel" aria-label="局部遮罩编辑器">
        <ImageMaskEditor allowExport={false} dataUrl={source?.dataUrl || ''} busy={busy || loadingImage} generateDisabled={!selected || loadingModels || Boolean(modelsError)} onConfirm={edit => void confirm(edit)}
          emptyState={<button type="button" className="mask-edit-upload-empty" disabled={loadingImage} onClick={() => fileInput.current?.click()}>
            <span className="dropzone-icon">{loadingImage ? <LoaderCircle size={20} className="animate-spin" /> : <ImagePlus size={20} />}</span>
            <strong>{loadingImage ? '正在读取图片…' : '上传一张需要修改的图片'}</strong><small>点击、拖入或粘贴 PNG / JPEG / WebP</small></button>}
          controls={<div className="mask-edit-model-settings">
            <label className="field"><span className="field-label">图片模型</span>
              <ParamSelect block ariaLabel="蒙版编辑模型" value={model} disabled={busy || !options.length} onChange={setModel}>
                {!options.length && <option value="">{loadingModels ? '正在加载模型…' : '暂无可用的改图模型'}</option>}{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </ParamSelect>
            </label>
            <p className="field-hint">按涂抹区域局部修改，未涂抹区域保留原图，输出尺寸与原图一致。</p>
            {source && <p className="mask-edit-source-name" title={source.title}>{source.title}</p>}
            {!loadingModels && !options.length && !modelsError && <p role="status" className="alert alert-warning">请管理员启用支持图片编辑的模型。</p>}
            {modelsError && <p role="alert" className="alert alert-danger">{modelsError} <button type="button" className="text-link" onClick={() => setCatalogRevision(value => value + 1)}>重新加载</button></p>}
            {submitError && <p role="alert" className="field-error">{submitError}</p>}
          </div>} />
      </section>
      {tasks.length > 0 && <section className="mask-edit-results" aria-label="改图结果">
        <div className="section-heading">
          <h2 className="page-section-title">改图结果</h2>
          {activeCount > 0 && <span className="badge badge-accent"><LoaderCircle size={12} className="animate-spin" />正在生成</span>}
        </div>
        {pollError && <p role="status" className="alert alert-warning">结果暂时读取失败，正在自动重试；已提交任务会继续执行。</p>}
        <div className="mask-edit-results-grid">{tasks.map(task => <article key={task.id} className="mask-edit-result">
          {task.status === 'completed' && task.imageUrl ? <button type="button" className="mask-edit-result-preview" aria-label={'查看改图结果：' + task.prompt} onClick={() => setPreview(task.imageUrl)}><ProgressiveImage src={task.imageUrl} placeholder={task.thumbnailUrl} alt={task.prompt} /></button>
            : <div className={'mask-edit-result-placeholder' + (pending(task) ? '' : ' is-failed')}>{pending(task) ? <><span className="spinner h-6 w-6" /><span>正在修改图片…</span></> : <><Brush size={20} /><span>{task.error || '这次改图没有完成，请重新提交'}</span></>}</div>}
          <div className="mask-edit-result-body">
            <p className="mask-edit-result-prompt" title={task.prompt}>{task.prompt}</p>
            {task.status === 'completed' && task.imageUrl && <div className="mask-edit-result-actions">
              <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void loadSource(task.imageUrl, task.sourceName || '改图结果')}><Brush size={13} />继续改图</button>
              <button type="button" className="btn-quiet btn-sm" disabled={saving === task.id} onClick={() => void keep(task)}>{task.kept ? <BookmarkCheck size={13} /> : <Bookmark size={13} />}{task.kept ? '已保存' : '保存作品'}</button>
              <a className="icon-btn icon-btn-sm ml-auto" href={task.imageUrl} download aria-label="下载改图结果" title="下载"><Download size={15} /></a>
            </div>}
          </div>
        </article>)}</div>
      </section>}
      <ImageLightbox src={preview} alt="蒙版改图结果" label="改图结果" downloadName="mask-edit.png" onClose={() => setPreview(null)} />
    </div>
  </ConfigProvider>;
}
