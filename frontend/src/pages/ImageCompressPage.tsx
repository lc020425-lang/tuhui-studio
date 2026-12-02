import { nanoid } from 'nanoid';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Download, FileImage, LoaderCircle, Minimize2, Plus, ShieldCheck, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { saveAs } from 'file-saver';
import toast from 'react-hot-toast';
import { readCompressionPreferences, writeCompressionPreferences } from '../utils/imageCompressionPreferences';
import { compressImage, formatBytes, imageMime, COMPRESSION_MAX_EDGES } from '../utils/imageCompression';
import type { CompressedImage, CompressionOptions } from '../utils/imageCompression';
import { useUserStore } from '../store';
import { PageToolbar } from '../components/layout/PageToolbar';
import { takeAssetDraft } from '../services/assetHandoff';
import { subscribeTrayInject } from '../services/assetTray';
import { toReferenceDataUrl } from '../services/referenceImages';

const ECOMMERCE_COMPRESS_PRESETS: Array<{
  id: string;
  label: string;
  tag: string;
  patch: Partial<CompressionOptions>;
}> = [
  { id: 'tb-main', label: '淘宝/天猫主图', tag: '800px · JPG 85%', patch: { format: 'image/jpeg', maxEdge: 800, quality: 85 } },
  { id: 'jd-hd', label: '京东/拼多多高清', tag: '1200px · JPG 88%', patch: { format: 'image/jpeg', maxEdge: 1200, quality: 88 } },
  { id: 'web-fast', label: '独立站极速 WebP', tag: '1600px · WebP 82%', patch: { format: 'image/webp', maxEdge: 1600, quality: 82 } },
  { id: '4k-archive', label: '4K 原尺寸瘦身', tag: '原尺寸 · WebP 90%', patch: { format: 'image/webp', maxEdge: 0, quality: 90 } },
];

async function dataUrlOrRemoteToFile(source: string, index: number): Promise<File> {
  const dataUrl = source.startsWith('data:image/') ? source : await toReferenceDataUrl(source, { maxEdge: Infinity });
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/jpeg' ? 'jpg' : 'png';
  return new File([blob], `studio-asset-${index + 1}.${ext}`, { type: blob.type || 'image/png' });
}

const MAX_FILES = 30;
const MAX_FILE_SIZE = 30 * 1024 ** 2;

type ImageItem = {
  id: string;
  file: File;
  preview: string;
  result?: CompressedImage & { url: string };
  error?: string;
};

export function ImageCompressPage() {
  const userId = useUserStore(state => state.userId);
  return <ImageCompressWorkspace key={userId || 'signed-out'} userId={userId} />;
}

function ImageCompressWorkspace({ userId }: { userId: string | null }) {
  const [items, setItems] = useState<ImageItem[]>([]);
  const [options, setOptions] = useState<CompressionOptions>(() => readCompressionPreferences(userId));
  const [processing, setProcessing] = useState(false);
  const [zipping, setZipping] = useState(false);
  const [processed, setProcessed] = useState(0);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const urls = useRef(new Set<string>());
  const batch = useRef(0);
  const busy = processing || zipping;
  const completed = items.filter((item): item is ImageItem & { result: NonNullable<ImageItem['result']> } => Boolean(item.result));
  const failed = items.filter(item => item.error).length;
  const pending = items.length - completed.length - failed;
  const originalSize = completed.reduce((total, item) => total + item.file.size, 0);
  const outputSize = completed.reduce((total, item) => total + item.result.blob.size, 0);
  const savings = originalSize ? Math.min(99.9, Math.round((1 - outputSize / originalSize) * 1000) / 10) : 0;

  useEffect(() => { writeCompressionPreferences(userId, options); }, [userId, options]);

  useEffect(() => () => {
    batch.current++;
    urls.current.forEach(url => URL.revokeObjectURL(url));
    urls.current.clear();
  }, []);

  const createUrl = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    urls.current.add(url);
    return url;
  };
  const releaseUrl = (url: string) => {
    if (urls.current.delete(url)) URL.revokeObjectURL(url);
  };
  const clearResults = () => {
    items.forEach(item => { if (item.result && item.result.url !== item.preview) releaseUrl(item.result.url); });
    setItems(current => current.map(({ result: _result, error: _error, ...item }) => item));
    setProcessed(0);
  };
  const updateOptions = (patch: Partial<CompressionOptions>) => {
    setOptions(current => ({ ...current, ...patch }));
    clearResults();
  };
  const addFiles = useCallback((files: FileList | File[] | null) => {
    if (!files || busy) return;
    const next: ImageItem[] = [];
    const problems = new Set<string>();
    for (const file of Array.from(files)) {
      if (!imageMime(file)) { problems.add('仅支持 JPG、PNG 和 WebP 图片'); continue; }
      if (!file.size) { problems.add(`${file.name} 是空文件`); continue; }
      if (file.size > MAX_FILE_SIZE) { problems.add(`${file.name} 超过单张 30 MB 的限制`); continue; }
      if (items.length + next.length >= MAX_FILES) { problems.add(`一次最多处理 ${MAX_FILES} 张图片`); break; }
      next.push({ id: nanoid(), file, preview: createUrl(file) });
    }
    setItems(current => [...current, ...next]);
    setError([...problems].join('；'));
  }, [busy, items.length]);

  useEffect(() => {
    if (!userId) return;
    const draft = takeAssetDraft(userId, 'compress');
    if (!draft) return;
    const sources = (draft.imageDataUrls?.length ? draft.imageDataUrls : [draft.imageDataUrl]).filter(Boolean);
    if (!sources.length) return;
    void Promise.all(sources.map((src, idx) => dataUrlOrRemoteToFile(src, idx)))
      .then(files => {
        addFiles(files);
        toast.success(`已接收 ${files.length} 张工坊作品，可选择电商规格一键瘦身`);
      })
      .catch(() => toast.error('读取跨工坊图片失败，请手动上传'));
  }, [addFiles, userId]);

  useEffect(
    () =>
      subscribeTrayInject(injected => {
        const imgs = injected.filter(entry => entry.kind === 'image');
        if (!imgs.length) return;
        void Promise.all(imgs.map((entry, idx) => dataUrlOrRemoteToFile(entry.url, idx)))
          .then(files => addFiles(files))
          .catch(() => toast.error('托盘图片读取失败'));
      }),
    [addFiles],
  );
  const removeItem = (item: ImageItem) => {
    releaseUrl(item.preview);
    if (item.result) releaseUrl(item.result.url);
    setItems(current => current.filter(entry => entry.id !== item.id));
  };
  const clearAll = () => {
    batch.current++;
    urls.current.forEach(url => URL.revokeObjectURL(url));
    urls.current.clear();
    setItems([]);
    setError('');
    setProcessed(0);
    setProcessing(false);
  };
  const run = async () => {
    if (busy || !items.length) return;
    const runId = ++batch.current;
    clearResults();
    setError('');
    setProcessing(true);
    for (const [index, item] of items.entries()) {
      if (runId !== batch.current) return;
      try {
        const result = await compressImage(item.file, options);
        if (runId !== batch.current) return;
        const url = result.keptOriginal ? item.preview : createUrl(result.blob);
        setItems(current => current.map(entry => entry.id === item.id ? { ...entry, result: { ...result, url } } : entry));
      } catch (cause) {
        if (runId !== batch.current) return;
        setItems(current => current.map(entry => entry.id === item.id ? { ...entry, error: cause instanceof Error ? cause.message : '图片压缩失败，请重试' } : entry));
      }
      setProcessed(index + 1);
    }
    if (runId === batch.current) setProcessing(false);
  };
  const downloadAll = async () => {
    if (busy || !completed.length) return;
    const runId = batch.current;
    setZipping(true);
    setError('');
    try {
      const { createZip } = await import('../lib/zip');
      const zip = await createZip(completed.map((item, index) => ({ name: `${String(index + 1).padStart(2, '0')}-${item.result.name}`, data: item.result.blob })));
      if (runId === batch.current) saveAs(zip, 'compressed-images.zip');
    } catch {
      if (runId === batch.current) setError('打包下载失败，请尝试单张下载');
    } finally {
      if (runId === batch.current) setZipping(false);
    }
  };

  return (
    <div className="page compress-page">
      <PageToolbar>
        <span className="toolbar-note"><ShieldCheck size={14} />图片仅在本机处理，不上传、不消耗生图额度</span>
      </PageToolbar>
      <div className="compress-layout">
        <section className="compress-main" aria-label="待压缩图片">
          <input ref={input} type="file" multiple accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" aria-label="选择压缩图片" hidden onChange={event => { addFiles(event.target.files); event.target.value = ''; }} />
          <button
            type="button"
            disabled={busy}
            onClick={() => input.current?.click()}
            onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => { event.preventDefault(); setDragging(false); addFiles(event.dataTransfer.files); }}
            className={'dropzone compress-drop' + (items.length ? ' is-compact' : '') + (dragging ? ' is-dragging' : '')}
            aria-label="选择图片或拖拽图片到这里"
          >
            <span className="dropzone-icon"><Upload size={20} /></span>
            <strong>{items.length ? '添加更多图片' : '拖拽图片到这里'}</strong>
            <small>JPG、PNG、WebP · 最多 {MAX_FILES} 张 · 单张不超过 30 MB</small>
            {!items.length && <span className="btn-ghost btn-sm pointer-events-none mt-2 rounded-full px-4"><Plus size={14} />选择图片</span>}
          </button>
          {error && <p role="alert" className="alert alert-danger break-words">{error}</p>}
          {!!items.length && (
            <>
              <div className="compress-list-header">
                <span>已选择 <strong className="tabular">{items.length}</strong> 张 · {formatBytes(items.reduce((total, item) => total + item.file.size, 0))}</span>
                <button type="button" onClick={clearAll} disabled={zipping} className="btn-quiet btn-sm"><Trash2 size={14} />{processing ? '停止并清空' : '清空列表'}</button>
              </div>
              <div className="compress-list">
                {items.map(item => {
                  const change = item.result ? Math.round((1 - item.result.blob.size / item.file.size) * 1000) / 10 : 0;
                  return (
                    <article key={item.id} className="compress-item">
                      {item.error
                        ? <span className="compress-thumb is-empty"><FileImage size={20} /></span>
                        : <img src={item.result?.url || item.preview} alt={item.file.name} loading="lazy" className="compress-thumb" />}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium" title={item.file.name}>{item.file.name}</p>
                        <p className="compress-sizes">
                          {formatBytes(item.file.size)}
                          {item.result && <> → <strong>{formatBytes(item.result.blob.size)}</strong>
                            <span className={'badge ' + (item.result.keptOriginal ? '' : item.result.blob.size <= item.file.size ? 'badge-success' : 'badge-warning')}>{item.result.keptOriginal ? '原图已足够小' : item.result.blob.size <= item.file.size ? `减小 ${Math.min(99.9, change)}%` : `增加 ${Math.round((item.result.blob.size / item.file.size - 1) * 1000) / 10}%`}</span></>}
                        </p>
                        {item.result && <p className="compress-dims">{item.result.originalWidth} × {item.result.originalHeight} → {item.result.width} × {item.result.height} · {item.result.name.split('.').pop()?.toUpperCase()}</p>}
                        {item.error && <p role="alert" className="field-error mt-1">{item.error}</p>}
                        {processing && !item.result && !item.error && <p className="compress-dims">等待压缩…</p>}
                      </div>
                      <div className="flex flex-none items-center gap-1">
                        {item.result && <a href={item.result.url} download={item.result.name} aria-label={`下载 ${item.result.name}`} className="btn-ghost btn-sm"><Download size={14} /><span className="hidden sm:inline">下载</span></a>}
                        <button type="button" onClick={() => removeItem(item)} disabled={busy} aria-label={`移除 ${item.file.name}`} className="icon-btn icon-btn-sm"><X size={15} /></button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}
          {!items.length && <p className="flex items-center justify-center gap-2 text-xs text-[var(--fg-subtle)]"><FileImage size={14} />选择图片后，可查看每张图片的压缩结果。</p>}
        </section>

        <aside className="compress-settings panel" aria-label="压缩设置">
          <div className="panel-header"><h2 className="panel-title">压缩设置</h2></div>
          <fieldset disabled={busy} className="panel-body grid gap-5 disabled:opacity-60">
            <div className="field">
              <span className="field-label">
                <span className="inline-flex items-center gap-1"><Sparkles size={12.5} />电商上架一键规格</span>
                <small>点击预设</small>
              </span>
              <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="电商压缩预设">
                {ECOMMERCE_COMPRESS_PRESETS.map(preset => {
                  const active =
                    options.format === preset.patch.format
                    && options.maxEdge === preset.patch.maxEdge
                    && options.quality === preset.patch.quality;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => updateOptions(preset.patch)}
                      className={'gpt-scene-pill text-left' + (active ? ' is-active' : '')}
                    >
                      <strong className="block text-xs">{preset.label}</strong>
                      <small className="block text-[10.5px] opacity-75">{preset.tag}</small>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="field">
              <label htmlFor="compress-quality" className="field-label">
                <span>图片质量</span>
                <span className="inline-flex items-center rounded-full border border-[var(--line)] bg-[var(--bg-inset)] px-2 py-0.5 text-[11px] font-semibold tabular text-[var(--fg)]">{options.format === 'image/png' ? '无损' : options.quality + '%'}</span>
              </label>
              <input id="compress-quality" aria-label="图片质量" type="range" min={10} max={100} step={1} disabled={options.format === 'image/png'} value={options.quality} onChange={event => updateOptions({ quality: Number(event.target.value) })} className="w-full disabled:opacity-50" />
              <p className="field-hint">{options.format === 'image/png' ? 'PNG 使用无损编码，不适用质量滑块。可以缩小尺寸来减小体积。' : '质量越低，文件通常越小。建议从 80% 开始。'}</p>
            </div>
            <div className="field">
              <label htmlFor="compress-format" className="field-label">输出格式</label>
              <span className="select-wrap is-block">
                <select id="compress-format" value={options.format} onChange={event => updateOptions({ format: event.target.value as CompressionOptions['format'] })}>
                  <option value="auto">自动 · 推荐</option><option value="image/jpeg">JPG</option><option value="image/png">PNG</option><option value="image/webp">WebP</option>
                </select>
                <ChevronDown size={14} aria-hidden="true" />
              </span>
              <p className="field-hint">{options.format === 'image/jpeg' ? '透明区域会填充为白色。转换格式后，文件体积可能增加。' : options.format === 'image/png' ? '保留透明背景，适合图形和文字。转换后文件体积可能增加。' : options.format === 'image/webp' ? '支持透明背景，适合网页使用。' : 'JPG 保持原格式，PNG 和 WebP 优先压缩为 WebP；原尺寸下体积没有减小时保留原图。'}</p>
            </div>
            <div className="field">
              <label htmlFor="compress-size" className="field-label">最长边</label>
              <span className="select-wrap is-block">
                <select id="compress-size" value={options.maxEdge} onChange={event => updateOptions({ maxEdge: Number(event.target.value) })}>
                  {COMPRESSION_MAX_EDGES.map(edge => <option key={edge} value={edge}>{edge ? edge + ' px' : '保持原始尺寸'}</option>)}
                </select>
                <ChevronDown size={14} aria-hidden="true" />
              </span>
              <p className="field-hint">等比例缩小，不会放大小图。</p>
            </div>
          </fieldset>
          <div className="compress-settings-footer">
            <button type="button" onClick={() => void run()} disabled={busy || !items.length} className="btn-primary btn-lg btn-block">
              {processing ? <LoaderCircle size={16} className="animate-spin" /> : <Minimize2 size={16} />}{processing ? `压缩中 ${processed}/${items.length}` : completed.length ? '重新压缩' : '开始压缩'}
            </button>
            {processing && <div className="progress"><span style={{ width: `${items.length ? (processed / items.length) * 100 : 0}%` }} /></div>}
            <p role="status" aria-live="polite" className="text-center text-xs text-[var(--fg-subtle)]">{processing ? `正在处理 ${Math.min(processed + 1, items.length)} / ${items.length} 张` : completed.length || failed ? `已压缩 ${completed.length} 张${failed ? `，${failed} 张失败` : ''}${pending ? `，${pending} 张待处理` : ''}` : '图片无需上传，不消耗生图额度'}</p>
            {!!completed.length && (
              <div className="compress-summary">
                <div><span>已处理原图</span><span className="tabular">{formatBytes(originalSize)}</span></div>
                <div><span>压缩后</span><strong className="tabular">{formatBytes(outputSize)}</strong></div>
                <div><span>{savings >= 0 ? '节省体积' : '体积增加'}</span><strong className={'tabular ' + (savings >= 0 ? 'text-[var(--status-success)]' : 'text-[var(--status-warning)]')}>{Math.abs(savings)}%</strong></div>
                <button type="button" onClick={() => void downloadAll()} disabled={busy} className="btn-ghost btn-block">{zipping ? <LoaderCircle size={15} className="animate-spin" /> : <Download size={15} />}{zipping ? '正在打包…' : `打包下载 ${completed.length} 张`}</button>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
