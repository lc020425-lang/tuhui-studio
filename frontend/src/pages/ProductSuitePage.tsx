import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronDown,
  Copy,
  Download,
  Bookmark,
  BookmarkCheck,
  ImageIcon,
  Images,
  LoaderCircle,
  Maximize2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  UploadCloud,
  ClipboardPaste,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  generate,
  keepGeneratedImage,
  createEcommerceAgentTask,
  getEcommerceAgentTask,
  generateProductSuitePromptsWithMultimodal,
  getGenerateStatus,
  getPublicProductCategoryPresets,
  getImageModelProviders,
  getPublicProductSuitePresets,
  getPublicSiteConfig,
  getEcommerceSkills,
  type EcommerceSkill,
  type ProductSuitePlatform,
  type ProductCategoryPreset,
  type ProductSuitePreset,
  type ProductSuitePromptItem,
  type PublicProvider,
} from '../api';
import { OverlayPortal } from '../components/common/OverlayPortal';
import { StudioPageHeader } from '../components/layout/StudioPageHeader';
import { getUserScopedStorageKey, useUserStore } from '../store';
import { subscribeProviderCatalogUpdates } from '../providerCatalogEvents';
import { usePreviewImageZoom } from '../hooks/usePreviewImageZoom';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PRODUCT_IMAGES = 5;
const MAX_REFERENCE_IMAGES = 4;
const SUITE_STORAGE_KEY = 'ai-product-main-sub-results-v2';

const PLATFORM_GROUPS: Array<{
  label: string;
  options: Array<{ value: ProductSuitePlatform; label: string }>;
}> = [
  {
    label: '国内平台',
    options: [
      { value: 'taobao', label: '淘宝 / 天猫' },
      { value: 'jd', label: '京东' },
      { value: 'pinduoduo', label: '拼多多' },
      { value: 'douyin', label: '抖音电商' },
      { value: 'xiaohongshu', label: '小红书' },
    ],
  },
  {
    label: '海外平台',
    options: [
      { value: 'amazon', label: 'Amazon' },
      { value: 'shopify', label: 'Shopify / 独立站' },
      { value: 'ebay', label: 'eBay' },
      { value: 'etsy', label: 'Etsy' },
      { value: 'tiktok', label: 'TikTok Shop' },
      { value: 'shopee', label: 'Shopee / Lazada' },
    ],
  },
];

type SuiteStatus = 'ready' | 'pending' | 'completed' | 'failed';

interface SuiteItem extends ProductSuitePromptItem {
  id: string;
  status: SuiteStatus;
  imageUrl: string;
  error: string;
  generationId?: string;
  kept?: boolean;
}

interface ReferenceImage {
  id: string;
  dataUrl: string;
  name: string;
}

function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function loadSavedItems(userId: string | null): SuiteItem[] {
  try {
    const storageKey = getUserScopedStorageKey(SUITE_STORAGE_KEY, userId);
    const legacy = localStorage.getItem(SUITE_STORAGE_KEY);
    if (legacy) {
      localStorage.removeItem(SUITE_STORAGE_KEY);
    }

    const raw = storageKey ? localStorage.getItem(storageKey) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SuiteItem[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(item => item && typeof item.id === 'string' && typeof item.prompt === 'string')
      .map((item, index) => ({
        ...item,
        imageType: item.imageType === 'main' || item.imageType === 'sub' ? item.imageType : index === 0 ? 'main' : 'sub',
        ...(item.status === 'pending'
          ? { status: 'failed' as const, error: '页面刷新中断了本次生成，请重新生成此图' }
          : {}),
      }));
  } catch {
    return [];
  }
}

function readImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      reject(new Error(`${file.name} 不是 PNG、JPG 或 WebP 图片`));
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      reject(new Error(`${file.name} 超过 5MB`));
      return;
    }
    const reader = new FileReader();
    reader.onload = event => typeof event.target?.result === 'string'
      ? resolve(event.target.result)
      : reject(new Error(`${file.name} 读取失败`));
    reader.onerror = () => reject(new Error(`${file.name} 读取失败`));
    reader.readAsDataURL(file);
  });
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('产品图合成失败'));
    image.src = dataUrl;
  });
}

async function composeProductImages(images: ReferenceImage[]): Promise<string> {
  if (images.length === 0) return '';
  if (images.length === 1) return images[0].dataUrl;
  const loaded = await Promise.all(images.map(item => loadImage(item.dataUrl)));
  const columns = images.length > 4 ? 3 : 2;
  const cell = 640;
  const rows = Math.ceil(images.length / columns);
  const canvas = document.createElement('canvas');
  canvas.width = columns * cell;
  canvas.height = rows * cell;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('产品图合成失败');
  context.fillStyle = '#F5F5F7';
  context.fillRect(0, 0, canvas.width, canvas.height);
  loaded.forEach((image, index) => {
    const scale = Math.min((cell - 48) / image.width, (cell - 48) / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    const left = (index % columns) * cell + (cell - width) / 2;
    const top = Math.floor(index / columns) * cell + (cell - height) / 2;
    context.drawImage(image, left, top, width, height);
  });
  return canvas.toDataURL('image/jpeg', 0.86);
}

function sizeToDimensions(size: ProductSuitePromptItem['size']): { width: number; height: number } {
  const [width, height] = size.split('x').map(Number);
  return { width, height };
}

function imageAspectClass(size: ProductSuitePromptItem['size']): string {
  if (size === '1792x1024') return 'aspect-video';
  if (size === '1024x1792') return 'aspect-[9/16] max-h-[520px]';
  return 'aspect-square';
}

async function pollUntilDone(id: string): Promise<string> {
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    await new Promise(resolve => window.setTimeout(resolve, 2_000));
    const status = await getGenerateStatus(id).catch(() => null);
    if (!status) continue;
    if (status.status === 'completed' && status.imageUrl) return status.imageUrl;
    if (status.status === 'failed') throw new Error(status.error || '图片生成失败');
  }
  throw new Error('图片生成超时，请稍后单独重新生成');
}

export function ProductSuitePage() {
  const userId = useUserStore(state => state.userId);
  return <ProductSuiteWorkspace key={userId || 'signed-out'} userId={userId} />;
}

function ProductSuiteWorkspace({ userId }: { userId: string | null }) {
  const productInputRef = useRef<HTMLInputElement>(null);
  const referenceInputRef = useRef<HTMLInputElement>(null);
  const productReadVersion = useRef(0);
  const planningRequestVersion = useRef(0);
  const agentRunVersion = useRef(0);
  const generationVersions = useRef(new Map<string, string>());
  const [product, setProduct] = useState('');
  const [platform, setPlatform] = useState<ProductSuitePlatform>('taobao');
  const [presets, setPresets] = useState<ProductSuitePreset[]>([]);
  const [presetId, setPresetId] = useState('');
  const [categoryPresets, setCategoryPresets] = useState<ProductCategoryPreset[]>([]);
  const [categoryPresetId, setCategoryPresetId] = useState('');
  const [subcategoryId, setSubcategoryId] = useState('');
  const [mainCount, setMainCount] = useState(5);
  const [detailCount, setDetailCount] = useState(8);
  const count = mainCount + detailCount;
  const [extra, setExtra] = useState('');
  const [skills, setSkills] = useState<EcommerceSkill[]>([]);
  const [skillId, setSkillId] = useState('main-detail-commerce');
  const [productImage, setProductImage] = useState('');
  const [productImages, setProductImages] = useState<ReferenceImage[]>([]);
  const [productImageDragging, setProductImageDragging] = useState(false);
  const [referenceImages, setReferenceImages] = useState<ReferenceImage[]>([]);
  const [providers, setProviders] = useState<PublicProvider[]>([]);
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [strength, setStrength] = useState(0.42);
  const [planning, setPlanning] = useState(false);
  const [bulkRunning, setBulkRunning] = useState(false);
  const [agentTaskId, setAgentTaskId] = useState('');
  const [agentStatus, setAgentStatus] = useState('');
  const [agentRunning, setAgentRunning] = useState(false);
  const [items, setItems] = useState<SuiteItem[]>(() => loadSavedItems(userId));
  const [previewItem, setPreviewItem] = useState<SuiteItem | null>(null);
  const {
    viewportRef: previewZoomRef,
    scale: previewScale,
    position: previewPosition,
    dragging: previewDragging,
    resetZoom: resetPreviewZoom,
    viewportHandlers: previewPanHandlers,
  } = usePreviewImageZoom(Boolean(previewItem));
  const canUseSharedPresets = useUserStore(state => Boolean(state.permissions?.canUseSharedPresets));

  const imageProviders = useMemo(() => providers
    .map(item => ({
      ...item,
      models: item.models.filter(candidate => item.capabilities?.[candidate]?.imageToImage),
    }))
    .filter(item => item.models.length > 0), [providers]);
  const selectedProvider = imageProviders.find(item => item.provider === provider);
  const selectedPreset = presets.find(item => item.id === presetId)!;
  const selectedCategoryPreset = categoryPresets.find(item => item.id === categoryPresetId)!;
  const selectedSubcategory = selectedCategoryPreset?.subcategories.find(item => item.id === subcategoryId);
  const selectedCapabilities = selectedProvider?.capabilities?.[model];
  const activeSkill = skills.find(skill => skill.id === skillId) || skills[0];
  const pendingCount = items.filter(item => item.status === 'pending').length;
  const completedCount = items.filter(item => item.status === 'completed').length;
  const planningInputSnapshot = useMemo(() => ({
    product,
    platform,
    count,
    extra,
    productImage,
    presetId,
    categoryPresetId,
    subcategoryId,
    referenceImages,
    skillId,
  }), [categoryPresetId, count, extra, platform, presetId, product, productImage, referenceImages, skillId, subcategoryId]);
  const currentPlanningInput = useRef(planningInputSnapshot);
  const previousPlanningInput = useRef(planningInputSnapshot);

  currentPlanningInput.current = planningInputSnapshot;

  useEffect(() => {
    if (previousPlanningInput.current === planningInputSnapshot) return;
    previousPlanningInput.current = planningInputSnapshot;
    planningRequestVersion.current += 1;
    setPlanning(false);
  }, [planningInputSnapshot]);

  useEffect(() => () => {
    productReadVersion.current += 1;
    planningRequestVersion.current += 1;
    agentRunVersion.current += 1;
    generationVersions.current.clear();
  }, []);

  useEffect(() => {
    const storageKey = getUserScopedStorageKey(SUITE_STORAGE_KEY, userId);
    if (storageKey) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(items));
      } catch {
        // Keep the workspace usable when storage is unavailable or its quota is exhausted.
      }
    }
  }, [items, userId]);

  useEffect(() => {
    let disposed = false;
    if (!canUseSharedPresets) {
      setPresets([]);
      setCategoryPresets([]);
      setPresetId('');
      setCategoryPresetId('');
      setSubcategoryId('');
    }
    Promise.all([
      getImageModelProviders(),
      getEcommerceSkills().catch(() => ({ skills: [] as EcommerceSkill[] })),
      getPublicSiteConfig().catch(() => ({} as Record<string, string>)),
      canUseSharedPresets
        ? getPublicProductSuitePresets().catch(() => [] as ProductSuitePreset[])
        : Promise.resolve([] as ProductSuitePreset[]),
      canUseSharedPresets
        ? getPublicProductCategoryPresets().catch(() => [] as ProductCategoryPreset[])
        : Promise.resolve([] as ProductCategoryPreset[]),
    ])
      .then(([providerData, skillData, siteConfig, presetData, categoryPresetData]) => {
        if (disposed) return;
        setProviders(providerData);
        setSkills(skillData.skills);
        if (skillData.skills.length > 0 && !skillData.skills.some(skill => skill.id === skillId)) setSkillId(skillData.skills[0].id);
        setPresets(presetData);
        setCategoryPresets(categoryPresetData);
        const compatible = providerData
          .map(item => ({ ...item, models: item.models.filter(candidate => item.capabilities?.[candidate]?.imageToImage) }))
          .filter(item => item.models.length > 0);
        const configured = compatible.find(item => (
          item.provider === siteConfig.default_provider
          && item.models.includes(siteConfig.default_model)
        ));
        const fallback = configured || compatible[0];
        if (fallback) {
          setProvider(fallback.provider);
          setModel(configured ? siteConfig.default_model : fallback.models[0]);
        }
      })
      .catch(() => toast.error('无法读取可用生图模型'));
    return () => { disposed = true; };
  }, [canUseSharedPresets]);

  useEffect(() => subscribeProviderCatalogUpdates(() => {
    void getImageModelProviders()
      .then(setProviders)
      .catch(error => {
        console.error('Failed to refresh providers:', error);
      });
  }), []);

  useEffect(() => {
    if (selectedProvider?.models.includes(model)) return;
    const fallback = imageProviders[0];
    setProvider(fallback?.provider || '');
    setModel(fallback?.models[0] || '');
  }, [imageProviders, model, provider, selectedProvider]);

  const updateItem = (id: string, patch: Partial<SuiteItem>) => {
    setItems(current => current.map(item => item.id === id ? { ...item, ...patch } : item));
  };

  const addProductFiles = async (files: File[]) => {
    const available = MAX_PRODUCT_IMAGES - productImages.length;
    if (available <= 0) { toast.error(`最多添加 ${MAX_PRODUCT_IMAGES} 张产品图`); return; }
    const version = ++productReadVersion.current;
    try {
      const loaded = await Promise.all(files.slice(0, available).map(async file => ({ id: createId('product'), name: file.name || '粘贴的产品图', dataUrl: await readImageFile(file) })));
      if (version !== productReadVersion.current) return;
      const next = [...productImages, ...loaded].slice(0, MAX_PRODUCT_IMAGES);
      setProductImages(next);
      setProductImage(await composeProductImages(next));
      toast.success(`已添加 ${loaded.length} 张产品图`);
      if (files.length > available) toast(`仅保留前 ${MAX_PRODUCT_IMAGES} 张产品图`);
    } catch (error) {
      if (version === productReadVersion.current) toast.error(error instanceof Error ? error.message : '产品图读取失败');
    }
  };

  const removeProductImage = async (id: string) => {
    const next = productImages.filter(image => image.id !== id);
    productReadVersion.current += 1;
    setProductImages(next);
    setProductImage(await composeProductImages(next));
  };

  const pasteProductImage = async () => {
    if (!navigator.clipboard?.read) { toast.error('当前浏览器不支持主动读取，请在产品图区域按 Ctrl/Cmd + V'); return; }
    try {
      const items = await navigator.clipboard.read();
      const files: File[] = [];
      for (const item of items) {
        const type = item.types.find(value => value.startsWith('image/'));
        if (type) files.push(new File([await item.getType(type)], `clipboard-${Date.now()}.png`, { type }));
      }
      if (!files.length) { toast.error('剪贴板中没有图片'); return; }
      await addProductFiles(files);
    } catch { toast.error('无法读取剪贴板，请允许浏览器访问后重试'); }
  };

  const handleReferenceFiles = async (fileList: FileList | null) => {
    if (!fileList?.length) return;
    const available = MAX_REFERENCE_IMAGES - referenceImages.length;
    if (available <= 0) {
      toast.error(`最多上传 ${MAX_REFERENCE_IMAGES} 张参考图`);
      return;
    }
    const files = Array.from(fileList).slice(0, available);
    try {
      const loaded = await Promise.all(files.map(async file => ({
        id: createId('reference'),
        name: file.name,
        dataUrl: await readImageFile(file),
      })));
      setReferenceImages(current => [...current, ...loaded]);
      if (fileList.length > available) toast(`仅添加了前 ${available} 张参考图`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '参考图读取失败');
    }
  };

  const handlePlanSuite = async () => {
    if (!product.trim()) {
      toast.error('请填写产品名称或品类');
      return;
    }
    if (!productImage) {
      toast.error('请上传产品图');
      productInputRef.current?.click();
      return;
    }
    if (!selectedPreset && !selectedCategoryPreset && referenceImages.length === 0) {
      toast.error('请选择一级分类，或至少上传一张参考图');
      referenceInputRef.current?.click();
      return;
    }

    const requestVersion = ++planningRequestVersion.current;
    const requestedInput = currentPlanningInput.current;
    setPlanning(true);
    try {
      const result = await generateProductSuitePromptsWithMultimodal({
        skillId,
        product: product.trim(),
        platform,
        count,
        mainCount,
        detailCount,
        extra: extra.trim() || undefined,
        productImage,
        ...(selectedCategoryPreset ? { categoryPresetId: selectedCategoryPreset.id } : {}),
        ...(selectedSubcategory ? { subcategoryId: selectedSubcategory.id } : {}),
        ...(selectedPreset
          ? { presetId: selectedPreset.id }
          : referenceImages.length > 0 ? { referenceImages: referenceImages.map(item => item.dataUrl) } : {}),
      });
      if (requestVersion !== planningRequestVersion.current || currentPlanningInput.current !== requestedInput) return;
      setItems(result.prompts.map(prompt => ({
        ...prompt,
        id: createId('suite'),
        status: 'ready',
        imageUrl: '',
        error: '',
      })));
      toast.success(`已生成 1 张主图和 ${Math.max(0, result.prompts.length - 1)} 张子图提示词`);
    } catch (error) {
      if (requestVersion !== planningRequestVersion.current || currentPlanningInput.current !== requestedInput) return;
      toast.error(error instanceof Error ? error.message : '主图与子图提示词生成失败');
    } finally {
      if (requestVersion === planningRequestVersion.current) setPlanning(false);
    }
  };

  const startAgentWorkflow = async () => {
    if (!product.trim()) { toast.error('请填写产品名称'); return; }
    if (!productImage && productImages.length === 0) { toast.error('请上传产品图'); productInputRef.current?.click(); return; }
    const submittedProductImage = productImage || productImages[0]?.dataUrl;
    if (!submittedProductImage) { toast.error('产品图读取失败，请重新上传'); return; }
    if (!provider || !model) { toast.error('请先配置可用的图生图模型'); return; }
    const runVersion = ++agentRunVersion.current;
    generationVersions.current.clear();
    setAgentRunning(true);
    setAgentStatus('正在让 Codex 根据 Skill 拆分任务');
    try {
      const task = await createEcommerceAgentTask({
        product: product.trim(),
        productImage: submittedProductImage,
        productImages: productImages.length > 0 ? productImages.map(item => item.dataUrl) : [submittedProductImage],
        referenceImages: referenceImages.map(item => item.dataUrl),
        platform,
        requirement: extra.trim() || undefined,
        skillId,
        provider,
        model,
        count,
        mainCount,
        detailCount,
        width: 1024,
        height: 1024,
        ...(selectedCapabilities?.strength ? { strength } : {}),
      });
      if (runVersion !== agentRunVersion.current) return;
      setAgentTaskId(task.id);
      let current = task;
      while (current.status !== 'completed' && current.status !== 'partial' && current.status !== 'failed') {
        await new Promise(resolve => window.setTimeout(resolve, 2000));
        if (runVersion !== agentRunVersion.current) return;
        current = await getEcommerceAgentTask(task.id);
        if (runVersion !== agentRunVersion.current) return;
        setAgentStatus(current.status === 'planning' ? '语言模型正在分析产品并拆分任务' : current.status === 'generating' ? '绘图模型正在并发生成主图和详情图' : '任务排队中');
        if (current.items.length > 0) {
          setItems(current.items.map((item, index) => ({
            id: item.id, imageType: item.imageType === 'main' ? 'main' : 'sub', scene: item.title,
            goal: item.title, prompt: item.prompt, negativePrompt: item.negativePrompt,
            size: item.size,
            conversionDriver: item.conversionDriver,
            onImageHeadline: item.onImageHeadline,
            supportLabels: item.supportLabels,
            styleLock: item.styleLock,
            status: item.status === 'completed' ? 'completed' : item.status === 'failed' ? 'failed' : item.status === 'generating' ? 'pending' : 'ready', imageUrl: item.imageUrl, generationId: item.generationId || undefined, kept: false, error: item.error,
          })));
        }
      }
      if (runVersion !== agentRunVersion.current) return;
      if (current.status === 'completed') toast.success('Codex 电商视觉任务已全部完成');
      else if (current.status === 'partial') toast(`Agent 部分完成：${current.error || '部分图片生成失败'}`);
      else toast.error(current.error || 'Agent 任务执行失败');
    } catch (error) {
      if (runVersion === agentRunVersion.current) toast.error(error instanceof Error ? error.message : '无法启动 Codex Agent 任务');
    } finally {
      if (runVersion === agentRunVersion.current) {
        setAgentRunning(false);
        setAgentStatus('');
      }
    }
  };

  const generateOne = async (item: SuiteItem) => {
    const authoritativeSourceImage = productImage || productImages[0]?.dataUrl;
    if (!authoritativeSourceImage) throw new Error('请重新上传产品图后再生成');
    if (!provider || !model) throw new Error('没有可用的图生图模型');
    const generationVersion = createId('generation');
    generationVersions.current.set(item.id, generationVersion);
    updateItem(item.id, { status: 'pending', error: '' });
    try {
      const dimensions = sizeToDimensions(item.size);
      const submitted = await generate({
        prompt: item.prompt,
        negPrompt: item.negativePrompt,
        provider,
        model,
        style: 'default',
        productCategory: selectedCategoryPreset?.name || product,
        quality: 'hd',
        sourceImage: authoritativeSourceImage,
        ...dimensions,
        ...(selectedCapabilities?.strength ? { strength } : {}),
      });
      const imageUrl = await pollUntilDone(submitted.id);
      if (generationVersions.current.get(item.id) !== generationVersion) return;
      generationVersions.current.delete(item.id);
      updateItem(item.id, { status: 'completed', imageUrl, error: '', generationId: submitted.id, kept: false });
    } catch (error) {
      if (generationVersions.current.get(item.id) !== generationVersion) return;
      generationVersions.current.delete(item.id);
      const message = error instanceof Error ? error.message : '图片生成失败';
      updateItem(item.id, item.imageUrl
        ? { status: 'completed', imageUrl: item.imageUrl, error: message }
        : { status: 'failed', error: message });
      throw error;
    }
  };

  const handleGenerateAll = async () => {
    if (!productImage) {
      toast.error('请重新上传产品图');
      return;
    }
    if (!provider || !model) {
      toast.error('请在管理员后台配置支持图生图的模型');
      return;
    }
    const snapshots = items
      .filter(item => item.status !== 'pending' && !(item.status === 'completed' && Boolean(item.imageUrl)))
      .map(item => ({ ...item }));
    if (snapshots.length === 0) {
      toast.success('所有分镜均已生图，无需重复生成');
      return;
    }
    setBulkRunning(true);
    try {
      const outcomes = await Promise.allSettled(snapshots.map(generateOne));
      const failed = outcomes.filter(result => result.status === 'rejected').length;
      if (failed > 0) toast.error(`${failed} 张生成失败，可在对应卡片单独重试`);
      else toast.success(`已并发生成 ${snapshots.length} 张未完成分镜`);
    } finally {
      setBulkRunning(false);
    }
  };

  const handleGenerateSingle = async (item: SuiteItem) => {
    try {
      await generateOne({ ...item });
      toast.success(`${item.scene} 已重新生成`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '单张生成失败');
    }
  };

  const keepImage = async (item: SuiteItem) => {
    if (!item.generationId) {
      toast.error('当前分镜没有可保存的生成记录');
      return;
    }
    try {
      const saved = await keepGeneratedImage(item.generationId, !item.kept);
      updateItem(item.id, { kept: saved.kept });
      toast.success(saved.kept ? '已保存为认可产品图' : '已取消保存');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存失败');
    }
  };

  const downloadImage = (item: SuiteItem, index: number) => {
    if (!item.imageUrl) return;
    const anchor = document.createElement('a');
    anchor.href = item.imageUrl;
    anchor.download = `product-${item.imageType}-${index + 1}-${item.scene}.png`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  };

  const copyPrompt = async (prompt: string) => {
    try {
      await navigator.clipboard.writeText(prompt);
      toast.success('提示词已复制');
    } catch {
      toast.error('复制失败');
    }
  };

  return (
    <div className="product-surface commerce-studio-surface">
      <StudioPageHeader
        eyebrow="Main + Supporting Images"
        title="电商视觉工坊"
        description="Agent 按 Skill 拆解产品任务，协同多模态模型与生图模型完成主图和详情图。"
        action={items.length > 0 ? (
          <span className="shrink-0 rounded-lg border border-surface-border/70 px-3 py-2 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
            已完成 {completedCount}/{items.length}{pendingCount > 0 ? ` · 生成中 ${pendingCount}` : ''}
          </span>
        ) : undefined}
      />

      <div className="studio-split-grid commerce-studio-grid">
        <aside className="glass studio-panel min-w-0 overflow-hidden">
          <header className="studio-panel-head">
            <div className="flex items-center gap-3">
              <span className="flex h-8 w-8 items-center justify-center rounded-md shrink-0" style={{ background: 'color-mix(in srgb, var(--theme-primary) 12%, transparent)', color: 'var(--theme-accent)' }}>
                <Images size={16} />
              </span>
              <div className="min-w-0">
                <p className="text-[10px] font-semibold leading-none" style={{ color: 'var(--theme-text-subtle)' }}>SETUP 01</p>
                <h2 className="text-sm font-semibold leading-tight truncate" style={{ color: 'var(--theme-text)' }}>平台、分类与素材</h2>
              </div>
            </div>
          </header>

          <div className="studio-panel-body space-y-5">
              <div className="rounded-lg border p-3" style={{ borderColor: 'color-mix(in srgb, var(--theme-primary) 30%, var(--theme-border))', background: 'color-mix(in srgb, var(--theme-primary) 7%, transparent)' }}>
               <div className="mb-2 flex items-center justify-between gap-2"><span className="text-xs font-semibold" style={{ color: 'var(--theme-primary)' }}>Agent Skill</span><span className="text-[10px]" style={{ color: 'var(--theme-text-subtle)' }}>{activeSkill ? '已加载' : '加载中'}</span></div>
               <select value={skillId} onChange={event => setSkillId(event.target.value)} className="input-field cursor-pointer py-2 text-sm">
                 {(skills.length > 0 ? skills : [{ id: 'main-detail-commerce', name: '电商主图＋详情图', description: '按产品事实拆分主图和详情图', analysisFocus: [], taskPlan: [], qualityRules: [] }]).map(skill => <option key={skill.id} value={skill.id}>{skill.name}</option>)}
               </select>
               {activeSkill && <><p className="mt-2 text-[11px] leading-5" style={{ color: 'var(--theme-text-muted)' }}>{activeSkill.description}</p><div className="mt-2 flex flex-wrap gap-1.5">{activeSkill.taskPlan.map((step, index) => <span key={step} className="rounded-full border px-2 py-1 text-[10px]" style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-subtle)' }}>{index + 1}. {step}</span>)}</div></>}
             </div>


            <label className="block">
              <span className="mb-1.5 block text-xs" style={{ color: 'var(--theme-text-subtle)' }}>产品名称</span>
              <input value={product} onChange={event => setProduct(event.target.value)} maxLength={200} className="input-field py-2.5 text-sm" placeholder="例如：真丝连衣裙、蓝牙耳机" />
            </label>

            <div onPaste={event => { const files = Array.from(event.clipboardData.files || []).filter(file => file.type.startsWith('image/')); if (files.length) { event.preventDefault(); void addProductFiles(files); } }} onDragEnter={event => { event.preventDefault(); setProductImageDragging(true); }} onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }} onDragLeave={event => { event.preventDefault(); if (event.currentTarget === event.target || !event.currentTarget.contains(event.relatedTarget as Node)) setProductImageDragging(false); }} onDrop={event => { event.preventDefault(); setProductImageDragging(false); const files = Array.from(event.dataTransfer.files || []).filter(file => file.type.startsWith('image/')); if (files.length) void addProductFiles(files); }}>
              <div className="mb-1.5 flex items-center justify-between gap-2"><span className="text-xs" style={{ color: 'var(--theme-text-subtle)' }}>产品图</span><span className="text-[10px]" style={{ color: 'var(--theme-text-faint)' }}>{productImages.length}/{MAX_PRODUCT_IMAGES} · 多角度商品主体</span></div>
              <div className={`product-image-dropzone ${productImageDragging ? 'is-dragging' : ''}`} tabIndex={0}>
    {productImages.length > 0 ? <div className="grid grid-cols-2 gap-2">{productImages.map((image, index) => <div key={image.id} className="group relative overflow-hidden rounded-xl border border-surface-border/70 bg-black/[0.03]"><img src={image.dataUrl} alt={`产品图 ${index + 1}`} className="aspect-square w-full object-contain" /><span className="absolute bottom-1.5 left-1.5 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] text-white">{index + 1}</span><button type="button" onClick={() => void removeProductImage(image.id)} className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-white opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100" aria-label={`移除产品图 ${index + 1}`}><X size={12} /></button></div>)}</div> : <label className="flex aspect-[4/3] w-full cursor-pointer flex-col items-center justify-center gap-2 text-sm" style={{ color: 'var(--theme-text-muted)' }}><UploadCloud size={22} style={{ color: 'var(--studio-accent)' }} /><span className="font-medium">批量选择、拖拽或粘贴产品图</span><span className="text-[10px]" style={{ color: 'var(--theme-text-faint)' }}>最多 5 张 · 单张最大 5MB</span><input ref={productInputRef} type="file" multiple={true} name="product-images[]" accept="image/*" className="sr-only" onChange={event => { const files = Array.from(event.currentTarget.files || []); if (files.length) void addProductFiles(files); event.currentTarget.value = ''; }} /></label>}
    <div className="mt-2 flex gap-2">{productImages.length < MAX_PRODUCT_IMAGES && <label className="btn-ghost flex flex-1 cursor-pointer items-center justify-center gap-1.5 px-3 py-2 text-xs"><Plus size={13} />批量选择产品图<input type="file" multiple={true} name="more-product-images[]" accept="image/*" className="sr-only" onChange={event => { const files = Array.from(event.currentTarget.files || []); if (files.length) void addProductFiles(files); event.currentTarget.value = ''; }} /></label>}<button type="button" onClick={() => void pasteProductImage()} disabled={productImages.length >= MAX_PRODUCT_IMAGES} className="btn-ghost flex flex-1 items-center justify-center gap-1.5 px-3 py-2 text-xs disabled:opacity-40"><ClipboardPaste size={13} />粘贴产品图</button></div>
    <p className="mt-2 text-[10px] leading-4" style={{ color: 'var(--theme-text-faint)' }}>桌面端：Windows/Linux 按住 Ctrl 或 Shift，macOS 按住 Command 选择多张；手机若系统相册只允许单选，可连续点击追加。</p>
  </div>
            </div>

            {selectedPreset ? (
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-xs" style={{ color: 'var(--theme-text-subtle)' }}>店铺参考图</span>
                  <span className="text-[10px]" style={{ color: 'var(--theme-text-faint)' }}>{selectedPreset.referenceImages.length}/{MAX_REFERENCE_IMAGES}</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {selectedPreset.referenceImages.map((image, index) => <div key={image} className="overflow-hidden rounded-md border border-surface-border/70 bg-black/15"><img src={image} alt={`${selectedPreset.name} 参考图 ${index + 1}`} className="aspect-square w-full object-cover" /></div>)}
                </div>
              </div>
            ) : <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-xs" style={{ color: 'var(--theme-text-subtle)' }}>参考图</span>
                <span className="text-[10px]" style={{ color: 'var(--theme-text-faint)' }}>{referenceImages.length}/{MAX_REFERENCE_IMAGES}</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {referenceImages.map(item => (
                  <div key={item.id} className="group relative overflow-hidden rounded-md border border-surface-border/70 bg-black/15">
                    <img src={item.dataUrl} alt={item.name} className="aspect-square w-full object-cover" />
                    <button type="button" onClick={() => setReferenceImages(current => current.filter(image => image.id !== item.id))} className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-md bg-black/70 text-white opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100" aria-label={`移除参考图 ${item.name}`} title="移除参考图">
                      <X size={13} />
                    </button>
                  </div>
                ))}
                {referenceImages.length < MAX_REFERENCE_IMAGES && (
                  <button type="button" onClick={() => referenceInputRef.current?.click()} className="flex aspect-square flex-col items-center justify-center gap-2 rounded-md border border-dashed border-surface-border/80 text-xs transition-colors hover:border-primary/60 hover:bg-white/[0.03]" style={{ color: 'var(--theme-text-muted)' }}>
                    <Plus size={18} style={{ color: 'var(--theme-primary-soft)' }} />添加参考图
                  </button>
                )}
              </div>
              <input ref={referenceInputRef} type="file" multiple accept="image/png,image/jpeg,image/webp" className="hidden" onChange={event => { void handleReferenceFiles(event.target.files); event.target.value = ''; }} />
            </div>}

            <label className="block">
              <span className="mb-1.5 block text-xs" style={{ color: 'var(--theme-text-subtle)' }}>补充要求</span>
              <textarea value={extra} onChange={event => setExtra(event.target.value)} maxLength={500} className="input-field min-h-20 resize-y text-sm leading-5" placeholder="已确认的材质、卖点、色调或场景要求" />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label>
                <span className="mb-2 block text-xs" style={{ color: 'var(--theme-text-subtle)' }}>主图数量</span>
                <select value={mainCount} onChange={event => setMainCount(Number(event.target.value))} className="input-field cursor-pointer py-2 text-sm">
                  {[3, 4, 5].map(option => <option key={option} value={option}>{option} 张 · 1024×1024</option>)}
                </select>
              </label>
              <label>
                <span className="mb-2 block text-xs" style={{ color: 'var(--theme-text-subtle)' }}>详情图数量</span>
                <select value={detailCount} onChange={event => setDetailCount(Number(event.target.value))} className="input-field cursor-pointer py-2 text-sm">
                  {[7, 8, 9].map(option => <option key={option} value={option}>{option} 张 · 1024×1792</option>)}
                </select>
              </label>
              <p className="col-span-2 text-[10px] leading-4" style={{ color: 'var(--theme-text-faint)' }}>默认交付完整商品图包：5 张主图 + 8 张 PDP 详情图；统一 Campaign Style Lock，每张图承担独立转化任务。</p>
            </div>

            <button type="button" onClick={() => void startAgentWorkflow()} disabled={agentRunning || planning || pendingCount > 0} className="btn-primary flex min-h-11 w-full items-center justify-center gap-2 rounded-md text-sm">
              {agentRunning ? <LoaderCircle size={16} className="animate-spin" /> : <Sparkles size={16} />}
              {agentRunning ? (agentStatus || 'Codex Agent 执行中') : '让 Codex 按 Skill 执行任务'}
            </button>
            {agentTaskId && agentRunning && <p className="text-center text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>任务 ID：{agentTaskId.slice(0, 8)} · {agentStatus}</p>}
          </div>
        </aside>

        <section className="glass studio-panel min-w-0 overflow-hidden flex flex-col">
          <header className="studio-panel-head">
            <div className="flex flex-wrap items-center gap-3 w-full">
              <label className="min-w-[140px] flex-1">
                <span className="block text-[10px] leading-none mb-px" style={{ color: 'var(--theme-text-subtle)' }}>生图提供商</span>
                <span className="relative block">
                  <select value={provider} onChange={event => { const next = imageProviders.find(item => item.provider === event.target.value); setProvider(event.target.value); setModel(next?.models[0] || ''); }} className="input-field cursor-pointer appearance-none py-1 pr-8 text-sm">
                    {imageProviders.map(item => <option key={item.provider} value={item.provider}>{item.label || item.provider}</option>)}
                  </select>
                  <ChevronDown size={13} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--theme-text-muted)' }} />
                </span>
              </label>
              <label className="min-w-[170px] flex-[1.3]">
                <span className="block text-[10px] leading-none mb-px" style={{ color: 'var(--theme-text-subtle)' }}>图生图模型</span>
                <span className="relative block">
                  <select value={model} onChange={event => setModel(event.target.value)} className="input-field cursor-pointer appearance-none py-1 pr-8 text-sm">
                    {selectedProvider?.models.map(item => <option key={item} value={item}>{item}</option>)}
                  </select>
                  <ChevronDown size={13} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--theme-text-muted)' }} />
                </span>
              </label>
              {selectedCapabilities?.strength && (
                <label className="min-w-[140px] flex-1">
                  <span className="flex items-center justify-between text-[10px] leading-none mb-px" style={{ color: 'var(--theme-text-subtle)' }}><span>重绘强度</span><span>{Math.round(strength * 100)}%</span></span>
                  <input type="range" min="20" max="75" value={Math.round(strength * 100)} onChange={event => setStrength(Number(event.target.value) / 100)} className="h-7 w-full cursor-pointer appearance-none rounded-md bg-[var(--theme-panel-strong)] px-2" />
                </label>
              )}
              <span className="flex h-8 items-center gap-2 rounded-md border px-3 text-xs shrink-0" style={{ borderColor: 'var(--theme-border)', color: agentRunning ? 'var(--theme-primary)' : 'var(--theme-text-subtle)' }}>
                <Sparkles size={13} />{agentRunning ? (agentStatus || '执行中') : 'Codex Agent 将自动规划并生成'}
              </span>
            </div>
          </header>

          <div className="studio-panel-body flex-1">
            {items.length === 0 ? (
              <div className="flex min-h-[420px] flex-col items-center justify-center px-6 text-center">
                <span className="flex h-16 w-16 items-center justify-center rounded-lg border border-surface-border/70" style={{ background: 'color-mix(in srgb, var(--theme-primary) 8%, transparent)', color: 'var(--theme-primary-soft)' }}>
                  <Images size={28} />
                </span>
                <h2 className="mt-4 text-base font-semibold" style={{ color: 'var(--theme-text)' }}>等待主图＋子图方案</h2>
                <p className="mt-2 max-w-md text-sm leading-6" style={{ color: 'var(--theme-text-muted)' }}>主图突出商品并占画面约 70%；子图通过真实使用场景承接转化。</p>
              </div>
            ) : (
              <div className="grid items-start gap-4 lg:grid-cols-2 2xl:grid-cols-3">
                {items.map((item, index) => (
                  <motion.article key={item.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(index * 0.035, 0.25) }} className="glass studio-panel min-w-0 overflow-hidden">
                    <header className="studio-panel-head flex items-center gap-3">
                      <span className="flex h-8 min-w-8 shrink-0 items-center justify-center rounded-md px-2 text-[10px] font-semibold" style={item.imageType === 'main' ? { background: 'color-mix(in srgb, var(--theme-primary) 18%, transparent)', color: 'var(--theme-accent)' } : { background: 'color-mix(in srgb, var(--theme-accent) 12%, transparent)', color: 'var(--theme-primary-soft)' }}>{item.imageType === 'main' ? '主图' : `子图 ${String(index).padStart(2, '0')}`}</span>
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate text-sm font-semibold" style={{ color: 'var(--theme-text)' }}>{item.scene}</h3>
                        <p className="truncate text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>{item.goal}</p>
                        {item.onImageHeadline && <p className="truncate text-[10px] font-medium" style={{ color: 'var(--theme-primary-soft)' }}>{item.onImageHeadline}</p>}
                      </div>
                      <span className="shrink-0 text-[10px]" style={{ color: item.status === 'completed' ? 'var(--status-success)' : item.status === 'failed' ? 'var(--status-danger)' : 'var(--theme-text-faint)' }}>
                        {item.status === 'ready' ? '待生成' : item.status === 'pending' ? '生成中' : item.status === 'completed' ? '已完成' : '失败'}
                      </span>
                    </header>

                    <div className="studio-panel-body">
                      <div className={`relative flex w-full items-center justify-center overflow-hidden bg-black/20 ${imageAspectClass(item.size)}`}>
                        {item.status === 'completed' && item.imageUrl ? (
                          <button type="button" onClick={() => setPreviewItem(item)} className="group h-full w-full" title="查看大图">
                            <img src={item.imageUrl} alt={`${item.scene} 生成结果`} className="h-full w-full object-contain transition-transform duration-300 group-hover:scale-[1.01]" />
                            <span className="absolute bottom-3 right-3 flex h-8 w-8 items-center justify-center rounded-md bg-black/65 text-white opacity-0 transition-opacity group-hover:opacity-100"><Maximize2 size={14} /></span>
                          </button>
                        ) : item.status === 'pending' ? (
                          <>
                            <div className="shimmer-bg absolute inset-0 opacity-60" />
                            <div className="relative flex flex-col items-center gap-3"><LoaderCircle size={28} className="animate-spin" style={{ color: 'var(--theme-primary-soft)' }} /><span className="text-xs" style={{ color: 'var(--theme-text-muted)' }}>正在生成此分镜</span></div>
                          </>
                        ) : (
                          <div className="flex max-w-xs flex-col items-center gap-3 px-5 text-center">
                            <ImageIcon size={25} style={{ color: item.status === 'failed' ? 'var(--status-danger)' : 'var(--theme-text-faint)' }} />
                            <span className="text-xs leading-5" style={{ color: item.status === 'failed' ? 'var(--status-danger)' : 'var(--theme-text-subtle)' }}>{item.status === 'failed' ? item.error : `${item.size} · 提示词可先编辑`}</span>
                          </div>
                        )}
                      </div>

                      <div className="space-y-3">
                        <label className="block">
                          <span className="mb-1.5 flex items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}><span>单张提示词</span><span>{item.prompt.length}/4000</span></span>
                          <textarea value={item.prompt} onChange={event => updateItem(item.id, { prompt: event.target.value })} disabled={item.status === 'pending'} maxLength={4000} className="input-field min-h-28 resize-y text-xs leading-5 disabled:opacity-60" />
                        </label>
                        <details>
                          <summary className="cursor-pointer text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>负向提示词</summary>
                          <textarea value={item.negativePrompt} onChange={event => updateItem(item.id, { negativePrompt: event.target.value })} disabled={item.status === 'pending'} maxLength={2000} className="input-field mt-2 min-h-16 resize-y text-xs leading-5 disabled:opacity-60" />
                        </details>
                        <div className="flex items-center gap-2 border-t border-surface-border/55 pt-3">
                          <button type="button" onClick={() => void copyPrompt(item.prompt)} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-surface-border/75 transition-colors hover:border-primary/70 hover:text-warm-ivory" style={{ color: 'var(--theme-text-muted)' }} aria-label={`复制${item.scene}提示词`} title="复制提示词"><Copy size={14} /></button>
                          {item.status === 'completed' && item.generationId && <button type="button" onClick={() => void keepImage(item)} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-surface-border/75 transition-colors hover:border-primary/70 hover:text-warm-ivory" style={{ color: item.kept ? 'var(--theme-primary)' : 'var(--theme-text-muted)' }} aria-label={item.kept ? '取消保存' : '保存为认可产品图'} title={item.kept ? '取消保存' : '保存为认可产品图'}>{item.kept ? <BookmarkCheck size={14} /> : <Bookmark size={14} />}</button>}
                          {item.status === 'completed' && <button type="button" onClick={() => downloadImage(item, index)} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-surface-border/75 transition-colors hover:border-primary/70 hover:text-warm-ivory" style={{ color: 'var(--theme-text-muted)' }} aria-label={`下载${item.scene}`} title="下载图片"><Download size={14} /></button>}
                          <button type="button" onClick={() => void handleGenerateSingle(item)} disabled={item.status === 'pending' || bulkRunning || agentRunning || !item.prompt.trim()} className="btn-ghost ml-auto flex min-h-9 flex-1 items-center justify-center gap-2 px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-50">
                            {item.status === 'pending' ? <LoaderCircle size={14} className="animate-spin" /> : item.status === 'completed' ? <RefreshCw size={14} /> : <Sparkles size={14} />}
                            {item.status === 'completed' ? '重新生成此图' : '生成此图'}
                          </button>
                        </div>
                      </div>
                    </div>
                  </motion.article>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      <AnimatePresence>
        {previewItem?.imageUrl && (
          <OverlayPortal>
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[90] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm" onClick={() => setPreviewItem(null)} role="dialog" aria-modal="true" aria-label="主图或子图预览">
      <motion.div ref={previewZoomRef} initial={{ scale: 0.97 }} animate={{ scale: 1 }} exit={{ scale: 0.97 }} className={`relative flex h-full w-full touch-none items-center justify-center overflow-hidden ${previewScale > 1 ? (previewDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'}`} onClick={event => event.stopPropagation()} onDoubleClick={resetPreviewZoom} {...previewPanHandlers}>
        <img src={previewItem.imageUrl} alt={previewItem.scene} draggable={false} className="max-h-[90vh] max-w-full select-none rounded-lg object-contain shadow-2xl transition-transform duration-100" style={{ transform: `translate3d(${previewPosition.x}px, ${previewPosition.y}px, 0) scale(${previewScale})` }} />
        <span className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/65 px-3 py-1.5 text-[11px] text-white">Ctrl/⌘ + 滚轮缩放 · 放大后拖动查看 · {Math.round(previewScale * 100)}% · 双击重置</span>
            </motion.div>
            <button type="button" onClick={() => setPreviewItem(null)} className="fixed right-6 top-6 z-[110] flex h-11 w-11 items-center justify-center rounded-full border border-white/30 bg-black/90 text-white shadow-2xl hover:bg-black" aria-label="关闭预览" title="关闭"><X size={19} /></button>
          </motion.div>
          </OverlayPortal>
        )}
      </AnimatePresence>
    </div>
  );
}
