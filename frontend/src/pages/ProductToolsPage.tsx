import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Check,
  ChevronDown,
  Copy,
  FileText,
  ImageIcon,
  Lightbulb,
  LoaderCircle,
  PackageSearch,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { StudioPageHeader } from '../components/layout/StudioPageHeader';
import {
  analyzeProductImageWithMultimodal,
  generateProductCopyWithMultimodal,
  getMultimodalPromptModels,
  type ProductCopyOptions,
  type ProductCopyResult,
  type ProductImageAnalysisResult,
} from '../api';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const PLATFORMS: Array<{ value: NonNullable<ProductCopyOptions['platform']>; label: string }> = [
  { value: 'general', label: '通用电商' },
  { value: 'taobao', label: '淘宝 / 天猫' },
  { value: 'jd', label: '京东' },
  { value: 'douyin', label: '抖音电商' },
  { value: 'xiaohongshu', label: '小红书' },
];

const TONES: Array<{ value: NonNullable<ProductCopyOptions['tone']>; label: string }> = [
  { value: 'professional', label: '专业可信' },
  { value: 'concise', label: '简洁有力' },
  { value: 'lifestyle', label: '生活方式感' },
];

function ToolHeader({
  icon: Icon,
  step,
  title,
  action,
}: {
  icon: typeof ScanSearch;
  step: string;
  title: string;
  action?: React.ReactNode;
}) {
  return (
    <header className="studio-panel-head flex items-center gap-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border text-warm-gold" style={{ borderColor: 'color-mix(in srgb, var(--theme-primary) 32%, transparent)', background: 'color-mix(in srgb, var(--theme-primary) 10%, transparent)' }}>
        <Icon size={17} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[10px] font-semibold uppercase" style={{ color: 'var(--theme-text-subtle)' }}>{step}</p>
        <h2 className="truncate text-sm font-semibold sm:text-base" style={{ color: 'var(--theme-text)' }}>{title}</h2>
      </div>
      {action}
    </header>
  );
}

function EmptyResult({ icon: Icon, label }: { icon: typeof ScanSearch; label: string }) {
  return (
    <div className="flex min-h-56 flex-1 flex-col items-center justify-center gap-3 px-6 text-center 2xl:min-h-0">
      <span className="flex h-12 w-12 items-center justify-center rounded-full border border-surface-border/70 bg-black/10" style={{ color: 'var(--theme-text-subtle)' }}>
        <Icon size={21} />
      </span>
      <p className="text-sm" style={{ color: 'var(--theme-text-subtle)' }}>{label}</p>
    </div>
  );
}

function LoadingResult({ label }: { label: string }) {
  return (
    <div className="flex min-h-56 flex-1 flex-col items-center justify-center gap-3 px-6 text-center 2xl:min-h-0" aria-live="polite">
      <LoaderCircle size={28} className="animate-spin" style={{ color: 'var(--theme-primary-soft)' }} />
      <p className="text-sm font-medium" style={{ color: 'var(--theme-text-soft)' }}>{label}</p>
      <div className="h-1 w-36 overflow-hidden rounded-full bg-black/25">
        <motion.div
          className="h-full w-1/2 rounded-full bg-primary-light"
          animate={{ x: ['-100%', '200%'] }}
          transition={{ repeat: Infinity, duration: 1.35, ease: 'easeInOut' }}
        />
      </div>
    </div>
  );
}

function scoreColor(score: number): string {
  if (score >= 85) return '#67d7c4';
  if (score >= 70) return '#e8c37a';
  return '#ef9b72';
}

function ScoreResult({ result }: { result: ProductImageAnalysisResult }) {
  const overallColor = scoreColor(result.overallScore);
  return (
    <div className="px-4 py-5 sm:px-5">
      <div className="flex items-center gap-4 border-b border-surface-border/60 pb-5">
        <div
          className="relative flex h-24 w-24 shrink-0 items-center justify-center rounded-full"
          style={{ background: `conic-gradient(${overallColor} ${result.overallScore}%, color-mix(in srgb, var(--theme-border) 75%, transparent) 0)` }}
          aria-label={`综合评分 ${result.overallScore} 分`}
        >
          <span className="absolute inset-[7px] rounded-full bg-[var(--theme-panel-strong)]" />
          <span className="relative text-center">
            <strong className="block text-3xl font-semibold leading-none" style={{ color: overallColor }}>{result.overallScore}</strong>
            <span className="mt-1 block text-[10px]" style={{ color: 'var(--theme-text-subtle)' }}>综合评分</span>
          </span>
        </div>
        <div className="min-w-0">
          <span className="inline-flex rounded-full border border-[rgba(103,215,196,0.24)] bg-[rgba(103,215,196,0.08)] px-2 py-1 text-[11px] text-[#67d7c4]">
            {result.category}
          </span>
          <h3 className="mt-2 truncate text-base font-semibold" style={{ color: 'var(--theme-text)' }}>{result.productName}</h3>
          <p className="mt-1 text-xs leading-5" style={{ color: 'var(--theme-text-muted)' }}>{result.visualSummary}</p>
        </div>
      </div>

      <div className="space-y-4 py-5">
        {result.dimensions.map(dimension => {
          const color = scoreColor(dimension.score);
          return (
            <div key={dimension.key}>
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <span className="text-xs font-medium" style={{ color: 'var(--theme-text-soft)' }}>{dimension.label}</span>
                <span className="text-xs font-semibold tabular-nums" style={{ color }}>{dimension.score}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-black/25">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${dimension.score}%` }}
                  transition={{ duration: 0.55, ease: 'easeOut' }}
                  className="h-full rounded-full"
                  style={{ background: color }}
                />
              </div>
              <p className="mt-1.5 text-[11px] leading-4" style={{ color: 'var(--theme-text-subtle)' }}>{dimension.comment}</p>
            </div>
          );
        })}
      </div>

      <div className="grid gap-4 border-t border-surface-border/60 pt-5 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
        <div>
          <h3 className="flex items-center gap-2 text-xs font-semibold text-[#67d7c4]"><ShieldCheck size={14} />表现优势</h3>
          <ul className="mt-2 space-y-2">
            {result.strengths.map((item, index) => (
              <li key={`${item}-${index}`} className="flex gap-2 text-xs leading-5" style={{ color: 'var(--theme-text-muted)' }}>
                <Check size={12} className="mt-1 shrink-0 text-[#67d7c4]" />{item}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="flex items-center gap-2 text-xs font-semibold text-[#e8c37a]"><Lightbulb size={14} />优化建议</h3>
          <ul className="mt-2 space-y-2">
            {result.improvements.map((item, index) => (
              <li key={`${item}-${index}`} className="flex gap-2 text-xs leading-5" style={{ color: 'var(--theme-text-muted)' }}>
                <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#e8c37a]" />{item}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

async function copyText(value: string, successMessage: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(successMessage);
  } catch {
    toast.error('复制失败');
  }
}

function CopyResult({
  result,
  onChange,
}: {
  result: ProductCopyResult;
  onChange: (result: ProductCopyResult) => void;
}) {
  const copyAll = () => {
    const text = [
      '标题方案',
      ...result.titles.map((title, index) => `${index + 1}. ${title}`),
      '',
      '商品描述',
      result.description,
      '',
      `核心卖点：${result.sellingPoints.join('；')}`,
      `描述词：${result.keywords.join('、')}`,
      `目标人群：${result.audience}`,
    ].join('\n');
    void copyText(text, '全部文案已复制');
  };

  return (
    <div className="px-4 py-5 sm:px-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-xs font-semibold" style={{ color: 'var(--theme-text-soft)' }}>标题方案</h3>
        <button type="button" onClick={copyAll} className="btn-ghost flex items-center gap-1.5 px-2.5 py-1.5 text-xs">
          <Copy size={12} />复制全部
        </button>
      </div>
      <div className="mt-3 divide-y divide-surface-border/60 border-y border-surface-border/60">
        {result.titles.map((title, index) => (
          <div key={index} className="flex items-start gap-2 py-3">
            <span className="mt-2 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] text-warm-gold" style={{ background: 'color-mix(in srgb, var(--theme-primary) 12%, transparent)' }}>{index + 1}</span>
            <textarea
              value={title}
              rows={2}
              onChange={event => onChange({
                ...result,
                titles: result.titles.map((item, itemIndex) => itemIndex === index ? event.target.value : item),
              })}
              className="min-h-12 min-w-0 flex-1 resize-none bg-transparent text-sm leading-6 outline-none"
              style={{ color: 'var(--theme-text)' }}
              aria-label={`标题方案 ${index + 1}`}
            />
            <button
              type="button"
              onClick={() => void copyText(title, `标题 ${index + 1} 已复制`)}
              className="mt-1 rounded-md p-2 text-[var(--theme-text-subtle)] transition-colors hover:bg-white/5 hover:text-warm-ivory"
              aria-label={`复制标题方案 ${index + 1}`}
              title="复制标题"
            >
              <Copy size={14} />
            </button>
          </div>
        ))}
      </div>

      <label className="mt-5 block">
        <span className="mb-2 block text-xs font-semibold" style={{ color: 'var(--theme-text-soft)' }}>商品描述</span>
        <textarea
          value={result.description}
          onChange={event => onChange({ ...result, description: event.target.value })}
          className="input-field min-h-32 resize-y text-sm leading-6"
        />
      </label>

      <div className="mt-5 border-t border-surface-border/60 pt-5">
        <h3 className="text-xs font-semibold" style={{ color: 'var(--theme-text-soft)' }}>核心卖点</h3>
        <div className="mt-3 space-y-2">
          {result.sellingPoints.map((point, index) => (
            <div key={`${point}-${index}`} className="flex items-start gap-2 text-xs leading-5" style={{ color: 'var(--theme-text-muted)' }}>
              <Sparkles size={12} className="mt-1 shrink-0 text-primary-light" />{point}
            </div>
          ))}
        </div>
      </div>

      <div className="mt-5 border-t border-surface-border/60 pt-5">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-xs font-semibold" style={{ color: 'var(--theme-text-soft)' }}>产品描述词</h3>
          <button
            type="button"
            onClick={() => void copyText(result.keywords.join('、'), '描述词已复制')}
            className="rounded-md p-1.5 text-[var(--theme-text-subtle)] hover:bg-white/5 hover:text-warm-ivory"
            aria-label="复制产品描述词"
            title="复制描述词"
          >
            <Copy size={13} />
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {result.keywords.map(keyword => (
            <span key={keyword} className="rounded-full border px-2.5 py-1 text-xs" style={{ borderColor: 'color-mix(in srgb, var(--theme-primary) 22%, transparent)', background: 'color-mix(in srgb, var(--theme-primary) 6%, transparent)', color: 'var(--theme-primary-soft)' }}>
              {keyword}
            </span>
          ))}
        </div>
        <p className="mt-4 text-xs leading-5" style={{ color: 'var(--theme-text-subtle)' }}>
          <span style={{ color: 'var(--theme-text-muted)' }}>目标人群：</span>{result.audience}
        </p>
      </div>
    </div>
  );
}

export function ProductToolsPage() {
  const inputRef = useRef<HTMLInputElement>(null);
  const imageReadVersion = useRef(0);
  const analysisRequestVersion = useRef(0);
  const copyRequestVersion = useRef(0);
  const [productImage, setProductImage] = useState('');
  const [dragging, setDragging] = useState(false);
  const [productName, setProductName] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [modelLabels, setModelLabels] = useState<Record<string, string>>({});
  const [modelsLoading, setModelsLoading] = useState(true);
  const [platform, setPlatform] = useState<NonNullable<ProductCopyOptions['platform']>>('general');
  const [tone, setTone] = useState<NonNullable<ProductCopyOptions['tone']>>('professional');
  const [extra, setExtra] = useState('');
  const [analysis, setAnalysis] = useState<ProductImageAnalysisResult | null>(null);
  const [copyResult, setCopyResult] = useState<ProductCopyResult | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [copyLoading, setCopyLoading] = useState(false);
  const analysisInputRef = useRef(productImage);
  const productNameRef = useRef(productName);
  const copyInputSnapshot = useMemo(() => ({
    productImage,
    productName,
    platform,
    tone,
    extra,
    model,
  }), [extra, model, platform, productImage, productName, tone]);
  const copyInputRef = useRef(copyInputSnapshot);

  analysisInputRef.current = productImage;
  productNameRef.current = productName;
  copyInputRef.current = copyInputSnapshot;

  useEffect(() => {
    let active = true;
    setModelsLoading(true);
    getMultimodalPromptModels()
      .then(data => {
        if (!active) return;
        setModels(data.models);
        setModelLabels(data.labels || {});
        setModel(current => current && data.models.includes(current) ? current : data.defaultModel || data.models[0] || '');
      })
      .catch(() => {
        if (active) toast.error('加载语言模型失败，请联系管理员检查配置');
      })
      .finally(() => {
        if (active) setModelsLoading(false);
      });
    return () => { active = false; };
  }, []);

  const invalidateCopyRequest = useCallback(() => {
    copyRequestVersion.current += 1;
    setCopyLoading(false);
    setCopyResult(null);
  }, []);

  const setImage = useCallback((value: string) => {
    imageReadVersion.current += 1;
    analysisRequestVersion.current += 1;
    copyRequestVersion.current += 1;
    setAnalysisLoading(false);
    setCopyLoading(false);
    setProductImage(value);
    setAnalysis(null);
    setCopyResult(null);
  }, []);

  const changeProductName = useCallback((value: string) => {
    invalidateCopyRequest();
    productNameRef.current = value;
    setProductName(value);
  }, [invalidateCopyRequest]);

  const changePlatform = useCallback((value: NonNullable<ProductCopyOptions['platform']>) => {
    invalidateCopyRequest();
    setPlatform(value);
  }, [invalidateCopyRequest]);

  const changeTone = useCallback((value: NonNullable<ProductCopyOptions['tone']>) => {
    invalidateCopyRequest();
    setTone(value);
  }, [invalidateCopyRequest]);

  const changeExtra = useCallback((value: string) => {
    invalidateCopyRequest();
    setExtra(value);
  }, [invalidateCopyRequest]);

  const changeModel = useCallback((value: string) => {
    analysisRequestVersion.current += 1;
    copyRequestVersion.current += 1;
    setAnalysisLoading(false);
    setCopyLoading(false);
    setAnalysis(null);
    setCopyResult(null);
    setModel(value);
  }, []);

  const readFile = useCallback((file: File) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      toast.error('请选择 PNG、JPG 或 WebP 图片');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      toast.error('产品图不能超过 5MB');
      return;
    }
    const version = ++imageReadVersion.current;
    const reader = new FileReader();
    reader.onload = event => {
      if (version !== imageReadVersion.current) return;
      setImage(typeof event.target?.result === 'string' ? event.target.result : '');
    };
    reader.onerror = () => {
      if (version === imageReadVersion.current) toast.error('产品图读取失败');
    };
    reader.readAsDataURL(file);
  }, [setImage]);

  const handleAnalyse = async () => {
    if (!productImage) {
      toast.error('请先上传产品图');
      inputRef.current?.click();
      return;
    }
    if (!model) {
      toast.error('请先选择语言模型');
      return;
    }
    const requestVersion = ++analysisRequestVersion.current;
    const requestedImage = productImage;
    const requestedModel = model;
    setAnalysisLoading(true);
    setAnalysis(null);
    try {
      const result = await analyzeProductImageWithMultimodal({ productImage: requestedImage, model: requestedModel });
      if (requestVersion !== analysisRequestVersion.current || analysisInputRef.current !== requestedImage) return;
      setAnalysis(result);
      if (!productNameRef.current.trim()) changeProductName(result.productName);
    } catch (error) {
      if (requestVersion !== analysisRequestVersion.current || analysisInputRef.current !== requestedImage) return;
      toast.error(error instanceof Error ? error.message : '产品图解析失败');
    } finally {
      if (requestVersion === analysisRequestVersion.current) setAnalysisLoading(false);
    }
  };

  const handleGenerateCopy = async () => {
    if (!productImage) {
      toast.error('请先上传产品图');
      inputRef.current?.click();
      return;
    }
    if (!model) {
      toast.error('请先选择语言模型');
      return;
    }
    const requestVersion = ++copyRequestVersion.current;
    const requestedInput = copyInputRef.current;
    setCopyLoading(true);
    setCopyResult(null);
    try {
      const result = await generateProductCopyWithMultimodal({
        productImage,
        productName: productName.trim() || undefined,
        platform,
        tone,
        extra: extra.trim() || undefined,
        model,
      });
      if (requestVersion !== copyRequestVersion.current || copyInputRef.current !== requestedInput) return;
      setCopyResult(result);
    } catch (error) {
      if (requestVersion !== copyRequestVersion.current || copyInputRef.current !== requestedInput) return;
      toast.error(error instanceof Error ? error.message : '电商文案生成失败');
    } finally {
      if (requestVersion === copyRequestVersion.current) setCopyLoading(false);
    }
  };

  return (
    <div className="product-surface product-tools-surface">
      <StudioPageHeader
        eyebrow="Product Intelligence"
        title="产品图智能工具"
        description="上传产品图后，解析评分和电商文案在同一视觉基线上展开。"
        action={(
          <span className="flex items-center gap-2 text-xs" style={{ color: productImage ? 'var(--status-success)' : 'var(--theme-text-subtle)' }}>
            <span className="h-2 w-2 rounded-full" style={{ background: productImage ? 'var(--status-success)' : 'var(--theme-text-faint)' }} />
            {productImage ? '产品图已就绪' : '等待产品图'}
          </span>
        )}
      />

      <div className="studio-split-grid product-tools-grid">
        <aside className="glass studio-panel min-w-0 overflow-hidden xl:sticky xl:top-4 xl:row-span-2 2xl:row-span-1">
          <ToolHeader icon={ImageIcon} step="SOURCE 01" title="产品图与商品信息" />
          <div className="studio-panel-body space-y-5">
            {productImage ? (
              <div className="group relative overflow-hidden rounded-md border bg-black/20" style={{ borderColor: 'color-mix(in srgb, var(--theme-primary) 28%, transparent)' }}>
                <img src={productImage} alt="待分析产品图" className="aspect-square w-full object-contain" />
                <div className="absolute inset-x-0 bottom-0 flex justify-end gap-2 bg-gradient-to-t from-black/80 to-transparent p-3 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                  <button type="button" onClick={() => inputRef.current?.click()} className="btn-ghost bg-black/50 px-3 py-1.5 text-xs">更换</button>
                  <button
                    type="button"
                    onClick={() => setImage('')}
                    className="rounded-md border border-red-400/30 bg-black/50 p-1.5 text-red-300 hover:bg-red-500/15"
                    aria-label="移除产品图"
                    title="移除产品图"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ) : (
              <motion.button
                type="button"
                onClick={() => inputRef.current?.click()}
                onDragOver={event => { event.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={event => {
                  event.preventDefault();
                  setDragging(false);
                  const file = event.dataTransfer.files?.[0];
                  if (file) readFile(file);
                }}
                animate={{ scale: dragging ? 1.01 : 1 }}
                style={{ borderColor: dragging ? 'var(--theme-primary-soft)' : 'color-mix(in srgb, var(--theme-primary) 35%, transparent)' }}
                className="flex aspect-square w-full flex-col items-center justify-center gap-3 rounded-md border-2 border-dashed bg-black/10 transition-colors hover:bg-white/[0.03]"
              >
                <span className="flex h-11 w-11 items-center justify-center rounded-full text-warm-gold" style={{ background: 'color-mix(in srgb, var(--theme-primary) 12%, transparent)' }}>
                  <UploadCloud size={20} />
                </span>
                <span className="text-sm font-medium" style={{ color: 'var(--theme-text-soft)' }}>上传产品图</span>
                <span className="text-[11px]" style={{ color: 'var(--theme-text-faint)' }}>PNG / JPG / WebP · 最大 5MB</span>
              </motion.button>
            )}
            <input
              ref={inputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={event => {
                const file = event.target.files?.[0];
                if (file) readFile(file);
                event.target.value = '';
              }}
            />

            <label className="block">
              <span className="mb-1.5 block text-xs" style={{ color: 'var(--theme-text-subtle)' }}>语言模型</span>
              <span className="relative block">
                <select
                  value={model}
                  onChange={event => changeModel(event.target.value)}
                  disabled={modelsLoading || models.length === 0}
                  className="input-field cursor-pointer appearance-none py-2.5 pr-8 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                  aria-label="语言模型"
                >
                  {modelsLoading && <option value="">正在加载模型</option>}
                  {!modelsLoading && models.length === 0 && <option value="">暂无可用模型</option>}
{models.map(item => <option key={item} value={item}>{modelLabels[item] || item}</option>)}
                  </select>
                <ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--theme-text-subtle)' }} />
              </span>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs" style={{ color: 'var(--theme-text-subtle)' }}>商品名称 / 品类</span>
              <input
                value={productName}
                onChange={event => changeProductName(event.target.value)}
                maxLength={100}
                className="input-field py-2.5 text-sm"
                placeholder="可选，解析后自动识别"
              />
            </label>

            <div className="grid grid-cols-2 gap-3 xl:grid-cols-1">
              <label className="block min-w-0">
                <span className="mb-1.5 block text-xs" style={{ color: 'var(--theme-text-subtle)' }}>目标平台</span>
                <span className="relative block">
                  <select value={platform} onChange={event => changePlatform(event.target.value as typeof platform)} className="input-field cursor-pointer appearance-none py-2.5 pr-8 text-sm">
                    {PLATFORMS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                  </select>
                  <ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--theme-text-subtle)' }} />
                </span>
              </label>
              <label className="block min-w-0">
                <span className="mb-1.5 block text-xs" style={{ color: 'var(--theme-text-subtle)' }}>文案语气</span>
                <span className="relative block">
                  <select value={tone} onChange={event => changeTone(event.target.value as typeof tone)} className="input-field cursor-pointer appearance-none py-2.5 pr-8 text-sm">
                    {TONES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                  </select>
                  <ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--theme-text-subtle)' }} />
                </span>
              </label>
            </div>

            <label className="block">
              <span className="mb-1.5 block text-xs" style={{ color: 'var(--theme-text-subtle)' }}>已确认商品信息</span>
              <textarea
                value={extra}
                onChange={event => changeExtra(event.target.value)}
                maxLength={300}
                className="input-field min-h-24 resize-y text-sm leading-5"
                placeholder="如材质、规格、适用场景"
              />
            </label>
          </div>
        </aside>

        <section className="glass studio-panel min-w-0 overflow-hidden 2xl:flex 2xl:flex-col">
          <ToolHeader
            icon={ScanSearch}
            step="ANALYSE 02"
            title="产品图解析评分"
            action={(
              <button
                type="button"
                onClick={() => void handleAnalyse()}
                disabled={analysisLoading || copyLoading || modelsLoading || !model}
                className="btn-primary flex min-h-9 items-center gap-2 px-3 py-2 text-xs disabled:cursor-not-allowed"
                aria-label={analysisLoading ? '正在解析产品图' : analysis ? '重新解析产品图' : '开始解析产品图'}
                title={analysisLoading ? '正在解析产品图' : analysis ? '重新解析产品图' : '开始解析产品图'}
              >
                {analysisLoading ? <LoaderCircle size={14} className="animate-spin" /> : <ScanSearch size={14} />}
                <span className="hidden sm:inline">{analysisLoading ? '解析中' : analysis ? '重新解析' : '开始解析'}</span>
              </button>
            )}
          />
          <div className="studio-panel-body flex-1">
            {analysisLoading
              ? <LoadingResult label="正在评估画面质量" />
              : analysis
                ? <ScoreResult result={analysis} />
                : <EmptyResult icon={PackageSearch} label="上传产品图后开始评分" />}
          </div>
        </section>

        <section className="glass studio-panel min-w-0 overflow-hidden 2xl:flex 2xl:flex-col">
          <ToolHeader
            icon={FileText}
            step="COPY 03"
            title="电商标题与描述词"
            action={(
              <button
                type="button"
                onClick={() => void handleGenerateCopy()}
                disabled={copyLoading || analysisLoading || modelsLoading || !model}
                className="btn-primary flex min-h-9 items-center gap-2 px-3 py-2 text-xs disabled:cursor-not-allowed"
                aria-label={copyLoading ? '正在生成电商文案' : copyResult ? '重新生成电商文案' : '生成电商文案'}
                title={copyLoading ? '正在生成电商文案' : copyResult ? '重新生成电商文案' : '生成电商文案'}
              >
                {copyLoading ? <LoaderCircle size={14} className="animate-spin" /> : <Sparkles size={14} />}
                <span className="hidden sm:inline">{copyLoading ? '生成中' : copyResult ? '重新生成' : '生成文案'}</span>
              </button>
            )}
          />
          <div className="studio-panel-body flex-1">
            {copyLoading
              ? <LoadingResult label="正在生成电商文案" />
              : copyResult
                ? <CopyResult result={copyResult} onChange={setCopyResult} />
                : <EmptyResult icon={FileText} label="选择平台后生成标题与描述词" />}
          </div>
        </section>
      </div>
    </div>
  );
}
