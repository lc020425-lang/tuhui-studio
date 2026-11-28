import { useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Sparkles, ChevronDown, ChevronUp, RefreshCw, Copy, Check,
  ImageIcon, Upload, X, Wand2,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  generateMultimodalImg2ImgPrompt,
  generateTextPrompt,
  getPromptOptions,
  getTextPromptModels,
  Img2ImgPromptResult,
  PromptDropdownOptions,
} from '../../api';

interface Props {
  productImage?: string;
  onApply: (prompt: string, negativePrompt?: string) => void;
  onRequestProductImage: () => void;
}

const EMPTY_OPTIONS: PromptDropdownOptions = { scenes: {}, categories: {}, styles: {} };
const MAX_REFERENCE_IMAGE_BYTES = 5 * 1024 * 1024;

const CONTROL_STYLE = {
  borderRadius: '6px',
  background: 'color-mix(in srgb, var(--theme-panel-strong) 76%, var(--theme-panel))',
  color: 'var(--theme-text)',
};

const PRIMARY_BUTTON_STYLE = {
  borderRadius: '6px',
  border: '1px solid var(--theme-primary)',
  background: 'var(--theme-primary)',
  boxShadow: 'none',
  color: '#fff',
};

const SECONDARY_BUTTON_STYLE = {
  borderRadius: '6px',
  boxShadow: 'none',
};

function AnalysisItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>{label}</p>
      <p className="mt-0.5 break-words text-xs leading-5" style={{ color: 'var(--theme-text-soft)' }}>{value || '未提炼到'}</p>
    </div>
  );
}

export function PromptGenerator({ productImage, onApply, onRequestProductImage }: Props) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<PromptDropdownOptions>(EMPTY_OPTIONS);
  const [product, setProduct] = useState('');
  const [scene, setScene] = useState('');
  const [category, setCategory] = useState('');
  const [style, setStyle] = useState('');
  const [extra, setExtra] = useState('');
  const [result, setResult] = useState('');
  const [loading, setLoading] = useState(false);
  const [textModels, setTextModels] = useState<string[]>([]);
  const [textModelLabels, setTextModelLabels] = useState<Record<string, string>>({});
  const [textModel, setTextModel] = useState('');
  const [textModelsSettled, setTextModelsSettled] = useState(false);
  const textModelsLoading = open && !textModelsSettled && textModels.length === 0;
  const [copied, setCopied] = useState(false);
  const [referenceImage, setReferenceImage] = useState('');
  const [visionResult, setVisionResult] = useState<Img2ImgPromptResult | null>(null);
  const [visionPrompt, setVisionPrompt] = useState('');
  const [visionNegativePrompt, setVisionNegativePrompt] = useState('');
  const [visionLoading, setVisionLoading] = useState(false);
  const referenceInputRef = useRef<HTMLInputElement>(null);
  const referenceReadVersion = useRef(0);
  const textRequestVersion = useRef(0);
  const visionRequestVersion = useRef(0);
  const textInputSnapshot = useMemo(() => ({
    product,
    textModel,
    scene,
    category,
    style,
    extra,
  }), [category, extra, product, scene, style, textModel]);
  const visionInputSnapshot = useMemo(() => ({
    product,
    scene,
    category,
    style,
    extra,
    productImage,
    referenceImage,
  }), [category, extra, product, productImage, referenceImage, scene, style]);
  const currentTextInput = useRef(textInputSnapshot);
  const currentVisionInput = useRef(visionInputSnapshot);
  const previousTextInput = useRef(textInputSnapshot);
  const previousVisionInput = useRef(visionInputSnapshot);

  useLayoutEffect(() => {
    currentTextInput.current = textInputSnapshot;
    currentVisionInput.current = visionInputSnapshot;
  }, [textInputSnapshot, visionInputSnapshot]);

  useEffect(() => {
    if (previousTextInput.current === textInputSnapshot) return;
    previousTextInput.current = textInputSnapshot;
    textRequestVersion.current += 1;
    setLoading(false);
    setResult('');
  }, [textInputSnapshot]);

  useEffect(() => {
    if (previousVisionInput.current === visionInputSnapshot) return;
    previousVisionInput.current = visionInputSnapshot;
    visionRequestVersion.current += 1;
    setVisionLoading(false);
    setVisionResult(null);
    setVisionPrompt('');
    setVisionNegativePrompt('');
  }, [visionInputSnapshot]);

  useEffect(() => () => {
    referenceReadVersion.current += 1;
    textRequestVersion.current += 1;
    visionRequestVersion.current += 1;
  }, []);

  useEffect(() => {
    if (open && Object.keys(options.scenes).length === 0) {
      getPromptOptions().then(setOptions).catch(() => undefined);
    }
  }, [open, options.scenes]);

  useEffect(() => {
    if (!open || textModels.length > 0) return;
    let active = true;
    getTextPromptModels()
      .then(data => {
        if (!active) return;
        setTextModels(data.models);
        setTextModelLabels(data.labels || {});
        setTextModel(current => current && data.models.includes(current) ? current : data.defaultModel || data.models[0] || '');
      })
      .catch(() => {
        if (active) toast.error('加载文本模型失败，请联系管理员检查配置');
      })
      .finally(() => {
        if (active) setTextModelsSettled(true);
      });
    return () => { active = false; };
  }, [open, textModels.length]);

  const handleGenerate = async () => {
    if (!product.trim()) {
      toast.error('请填写产品名称');
      return;
    }
    if (!textModel) {
      toast.error('请选择文本模型');
      return;
    }
    const requestVersion = ++textRequestVersion.current;
    const requestedInput = currentTextInput.current;
    setLoading(true);
    setResult('');
    try {
      const generated = await generateTextPrompt({ product, model: textModel, scene, category, style, extra });
      if (requestVersion !== textRequestVersion.current || currentTextInput.current !== requestedInput) return;
      setResult(generated.prompt);
    } catch (error) {
      if (requestVersion !== textRequestVersion.current || currentTextInput.current !== requestedInput) return;
      toast.error(error instanceof Error ? error.message : '生成失败，请检查提示词模型配置');
    } finally {
      if (requestVersion === textRequestVersion.current) setLoading(false);
    }
  };

  const readReferenceFile = useCallback((file: File) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      toast.error('参考图仅支持 PNG、JPG 或 WebP');
      return;
    }
    if (file.size > MAX_REFERENCE_IMAGE_BYTES) {
      toast.error('参考图不能超过 5MB');
      return;
    }
    const version = ++referenceReadVersion.current;
    const reader = new FileReader();
    reader.onload = event => {
      if (version !== referenceReadVersion.current) return;
      setReferenceImage(typeof event.target?.result === 'string' ? event.target.result : '');
      setVisionResult(null);
    };
    reader.onerror = () => {
      if (version === referenceReadVersion.current) toast.error('参考图读取失败');
    };
    reader.readAsDataURL(file);
  }, []);

  const handleGenerateImg2ImgPrompt = async () => {
    if (!product.trim()) {
      toast.error('请填写产品名称');
      return;
    }
    if (!productImage) {
      toast.error('请先在图生图模式上传产品图');
      onRequestProductImage();
      return;
    }
    if (!referenceImage) {
      toast.error('请上传参考图');
      return;
    }

    const requestVersion = ++visionRequestVersion.current;
    const requestedInput = currentVisionInput.current;
    setVisionLoading(true);
    setVisionResult(null);
    try {
      const generated = await generateMultimodalImg2ImgPrompt({
        product,
        scene,
        category,
        style,
        extra,
        productImage,
        referenceImage,
      });
      if (requestVersion !== visionRequestVersion.current || currentVisionInput.current !== requestedInput) return;
      setVisionResult(generated);
      setVisionPrompt(generated.prompt);
      setVisionNegativePrompt(generated.negativePrompt);
    } catch (error) {
      if (requestVersion !== visionRequestVersion.current || currentVisionInput.current !== requestedInput) return;
      toast.error(error instanceof Error ? error.message : '参考图提炼失败');
    } finally {
      if (requestVersion === visionRequestVersion.current) setVisionLoading(false);
    }
  };

  const handleApply = () => {
    if (!result) return;
    onApply(result);
    toast.success('提示词已填入');
  };

  const handleApplyVisionPrompt = () => {
    if (!visionPrompt.trim()) return;
    onApply(visionPrompt, visionNegativePrompt);
    toast.success('图生图提示词已填入');
  };

  const handleCopy = async (value: string, onCopied: () => void) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      onCopied();
    } catch {
      toast.error('复制失败');
    }
  };

  return (
    <div
      className="overflow-hidden rounded-lg"
      style={{
        border: '1px solid var(--theme-border)',
        background: 'var(--theme-panel)',
        boxShadow: '0 1px 2px rgba(60, 64, 67, 0.08)',
      }}
    >
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        className="flex w-full items-center justify-between px-4 py-3 transition-colors"
        style={{ color: 'var(--theme-text)', background: 'var(--theme-panel)' }}
        onMouseEnter={event => (event.currentTarget.style.background = 'color-mix(in srgb, var(--theme-primary) 6%, var(--theme-panel))')}
        onMouseLeave={event => (event.currentTarget.style.background = 'var(--theme-panel)')}
      >
        <div className="flex items-center gap-2">
          <Sparkles size={15} style={{ color: 'var(--theme-primary)' }} />
          <span className="text-sm font-semibold">AI 生成提示词</span>
          <span
            className="rounded-md border px-2 py-0.5 text-[11px] font-medium"
            style={{
              borderColor: 'color-mix(in srgb, var(--theme-primary) 24%, var(--theme-border))',
              background: 'color-mix(in srgb, var(--theme-primary) 8%, var(--theme-panel))',
              color: 'var(--theme-primary)',
            }}
          >
            文本模型
          </span>
        </div>
        <span style={{ color: 'var(--theme-text-muted)' }}>
          {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </span>
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="overflow-hidden"
          >
            <div className="space-y-3 px-4 pb-4 pt-3" style={{ borderTop: '1px solid var(--theme-border)' }}>
              <div>
                <label className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--theme-text-muted)' }}>
                  产品名称
                </label>
                <input
                  className="input-field rounded-md px-3 py-2 text-sm"
                  style={CONTROL_STYLE}
                  placeholder="例如：女款真丝连衣裙、无线蓝牙耳机、陶瓷咖啡杯"
                  value={product}
                  onChange={event => setProduct(event.target.value)}
                />
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs" style={{ color: 'var(--theme-text-muted)' }}>产品类目</label>
                  <div className="relative">
                    <select className="input-field cursor-pointer appearance-none rounded-md py-2 pl-3 pr-7 text-xs" style={CONTROL_STYLE} value={category} onChange={event => setCategory(event.target.value)}>
                      <option value="">通用</option>
                      {Object.entries(options.categories).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
                    </select>
                    <ChevronDown size={12} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" style={{ color: 'var(--theme-text-muted)' }} />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-xs" style={{ color: 'var(--theme-text-muted)' }}>展示场景</label>
                  <div className="relative">
                    <select className="input-field cursor-pointer appearance-none rounded-md py-2 pl-3 pr-7 text-xs" style={CONTROL_STYLE} value={scene} onChange={event => setScene(event.target.value)}>
                      <option value="">自动选择</option>
                      {Object.entries(options.scenes).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
                    </select>
                    <ChevronDown size={12} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" style={{ color: 'var(--theme-text-muted)' }} />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-xs" style={{ color: 'var(--theme-text-muted)' }}>画面风格</label>
                  <div className="relative">
                    <select className="input-field cursor-pointer appearance-none rounded-md py-2 pl-3 pr-7 text-xs" style={CONTROL_STYLE} value={style} onChange={event => setStyle(event.target.value)}>
                      <option value="">不限</option>
                      {Object.entries(options.styles).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
                    </select>
                    <ChevronDown size={12} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" style={{ color: 'var(--theme-text-muted)' }} />
                  </div>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs" style={{ color: 'var(--theme-text-muted)' }}>补充要求 <span style={{ color: 'var(--theme-text-faint)' }}>（可选）</span></label>
                <input
                  className="input-field rounded-md px-3 py-2 text-sm"
                  style={CONTROL_STYLE}
                  placeholder="例如：主色调要暖橙色、体现手工质感"
                  value={extra}
                  onChange={event => setExtra(event.target.value)}
                />
              </div>

              <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--theme-border)' }}>
                <div className="flex items-center gap-2">
                  <Wand2 size={14} style={{ color: 'var(--theme-primary)' }} />
                  <p className="text-xs font-semibold" style={{ color: 'var(--theme-text)' }}>参考图提炼图生图提示词</p>
                </div>
                <p className="text-xs leading-5" style={{ color: 'var(--theme-text-subtle)' }}>
                  产品图锁定主体，参考图只提炼构图、光线、色彩、背景和视觉风格。
                </p>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="min-w-0 rounded-lg border p-2" style={{ borderColor: 'var(--theme-border)', background: 'var(--theme-panel)' }}>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--theme-text)' }}><ImageIcon size={13} style={{ color: 'var(--theme-primary)' }} />产品图</span>
                      <span className="text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>唯一主体</span>
                    </div>
                    {productImage ? (
                      <img src={productImage} alt="产品图" className="h-24 w-full rounded-md object-contain" style={{ background: 'var(--theme-panel-strong)' }} />
                    ) : (
                      <button
                        type="button"
                        onClick={onRequestProductImage}
                        className="flex h-24 w-full flex-col items-center justify-center gap-1 rounded-md border border-dashed border-[var(--theme-border)] text-xs transition-colors hover:border-[var(--theme-primary)]"
                        style={{ background: 'var(--theme-panel-strong)', color: 'var(--theme-text-muted)' }}
                      >
                        <Upload size={16} />
                        去图生图上传产品图
                      </button>
                    )}
                  </div>

                  <div className="min-w-0 rounded-lg border p-2" style={{ borderColor: 'var(--theme-border)', background: 'var(--theme-panel)' }}>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--theme-text)' }}><ImageIcon size={13} style={{ color: 'var(--theme-primary)' }} />参考图</span>
                      <span className="text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>风格与构图</span>
                    </div>
                    {referenceImage ? (
                      <div className="group relative">
                        <img src={referenceImage} alt="参考图" className="h-24 w-full rounded-md object-contain" style={{ background: 'var(--theme-panel-strong)' }} />
                        <button
                          type="button"
                          onClick={() => {
                            referenceReadVersion.current += 1;
                            setReferenceImage('');
                            setVisionResult(null);
                          }}
                          className="absolute right-1.5 top-1.5 rounded-md border p-1 opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus:opacity-100"
                          style={{ borderColor: 'var(--theme-border)', background: 'var(--theme-panel)', color: 'var(--theme-text-muted)' }}
                          aria-label="移除参考图"
                          title="移除参考图"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => referenceInputRef.current?.click()}
                        className="flex h-24 w-full flex-col items-center justify-center gap-1 rounded-md border border-dashed border-[var(--theme-border)] text-xs transition-colors hover:border-[var(--theme-primary)]"
                        style={{ background: 'var(--theme-panel-strong)', color: 'var(--theme-text-muted)' }}
                      >
                        <Upload size={16} />
                        上传参考图
                      </button>
                    )}
                  </div>
                </div>

                <input
                  ref={referenceInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={event => {
                    const file = event.target.files?.[0];
                    if (file) readReferenceFile(file);
                    event.target.value = '';
                  }}
                />

                <button
                  type="button"
                  onClick={() => void handleGenerateImg2ImgPrompt()}
                  disabled={visionLoading || loading}
                  className="btn-primary flex w-full items-center justify-center gap-2 rounded-md py-2.5 text-sm hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
                  style={PRIMARY_BUTTON_STYLE}
                >
                  {visionLoading ? <RefreshCw size={14} className="animate-spin" /> : <Sparkles size={14} />}
                  {visionLoading ? '正在提炼参考图' : '提炼参考图并生成图生图提示词'}
                </button>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--theme-text-muted)' }}>
                  通用提示词文本模型
                </label>
                <div className="relative">
                  <select
                    aria-label="通用提示词文本模型"
                    className="input-field min-w-0 max-w-full cursor-pointer appearance-none rounded-md py-2 pl-3 pr-8 text-xs font-mono disabled:cursor-not-allowed disabled:opacity-50"
                    style={CONTROL_STYLE}
                    value={textModel}
                    disabled={textModelsLoading || textModels.length === 0}
                    onChange={event => setTextModel(event.target.value)}
                  >
                    {textModelsLoading && <option value="">正在加载文本模型</option>}
                    {!textModelsLoading && textModels.length === 0 && <option value="">暂无可用文本模型</option>}
                    {textModels.map(model => <option key={model} value={model}>{textModelLabels[model] || model}</option>)}
                  </select>
                  <ChevronDown size={12} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--theme-text-muted)' }} />
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleGenerate()}
                disabled={loading || visionLoading || textModelsLoading || !textModel}
                className="btn-ghost flex w-full items-center justify-center gap-2 rounded-md py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                style={SECONDARY_BUTTON_STYLE}
              >
                {loading ? <RefreshCw size={14} className="animate-spin" /> : <Sparkles size={14} />}
                {loading ? '生成中' : '生成通用提示词'}
              </button>

              <AnimatePresence>
                {visionResult && (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    className="space-y-3 rounded-lg p-3"
                    style={{ background: 'color-mix(in srgb, var(--theme-primary) 5%, var(--theme-panel))', border: '1px solid var(--theme-border)' }}
                  >
                    <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                      <AnalysisItem label="构图" value={visionResult.analysis.composition} />
                      <AnalysisItem label="光线" value={visionResult.analysis.lighting} />
                      <AnalysisItem label="色彩" value={visionResult.analysis.palette} />
                      <AnalysisItem label="背景" value={visionResult.analysis.background} />
                      <AnalysisItem label="机位" value={visionResult.analysis.camera} />
                      <AnalysisItem label="视觉风格" value={visionResult.analysis.visualStyle} />
                    </div>
                    <p className="text-xs leading-5" style={{ color: 'var(--theme-text-muted)' }}>
                      可借鉴：{visionResult.analysis.transferableElements.join('、') || '构图与视觉风格'}
                    </p>
                    <p className="text-xs leading-5" style={{ color: 'var(--theme-text-subtle)' }}>
                      排除：{visionResult.analysis.avoid.join('、') || '参考图中的商品、文字和 Logo'}
                    </p>
                    <div>
                      <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--theme-text-muted)' }}>图生图提示词</label>
                      <textarea className="input-field min-h-24 rounded-md px-3 text-xs leading-5" style={CONTROL_STYLE} value={visionPrompt} onChange={event => setVisionPrompt(event.target.value)} />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--theme-text-muted)' }}>负向提示词</label>
                      <textarea className="input-field min-h-16 rounded-md px-3 text-xs leading-5" style={CONTROL_STYLE} value={visionNegativePrompt} onChange={event => setVisionNegativePrompt(event.target.value)} />
                    </div>
                    <div className="flex gap-2">
                      <button type="button" onClick={handleApplyVisionPrompt} className="btn-primary flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-xs hover:brightness-95" style={PRIMARY_BUTTON_STYLE}>
                        <Check size={12} />填入图生图提示词
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopy(visionPrompt, () => toast.success('提示词已复制'))}
                        className="btn-ghost flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs"
                        style={SECONDARY_BUTTON_STYLE}
                      >
                        <Copy size={12} />复制
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              <AnimatePresence>
                {result && (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    className="space-y-2 rounded-lg p-3"
                    style={{ background: 'color-mix(in srgb, var(--theme-primary) 5%, var(--theme-panel))', border: '1px solid var(--theme-border)' }}
                  >
                    <p className="text-xs leading-relaxed" style={{ color: 'var(--theme-text)' }}>{result}</p>
                    <div className="flex gap-2">
                      <button type="button" onClick={handleApply} className="btn-primary flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-xs hover:brightness-95" style={PRIMARY_BUTTON_STYLE}>
                        <Check size={12} />填入提示词框
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopy(result, () => {
                          setCopied(true);
                          window.setTimeout(() => setCopied(false), 2_000);
                        })}
                        className="btn-ghost flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs"
                        style={SECONDARY_BUTTON_STYLE}
                      >
                        {copied ? <Check size={12} /> : <Copy size={12} />}{copied ? '已复制' : '复制'}
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
