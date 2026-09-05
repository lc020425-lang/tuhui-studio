import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { useNavigate, NavLink, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { motion } from 'framer-motion';
import {
  LayoutDashboard, Settings, LogOut, Image, TrendingUp,
  CheckCircle, XCircle, Key, RefreshCw, Trash2, Plus, Eye, EyeOff, Save, Wifi, ChevronLeft, ChevronRight, Sparkles, ExternalLink,
  Images, UploadCloud, Users, Search, Download, Pencil, Globe, Bookmark,
  ShieldCheck, BookOpen, Link2, ToggleLeft, ToggleRight, PanelsTopLeft,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getDashboard, getLogs, getAdminProviders, upsertProvider, testProviderConnection, deleteProvider,
  getWasteImages, cleanupWasteImages, getOutboundProxy, updateOutboundProxy, testOutboundProxy, clearOutboundProxy,
  DashboardStats, WasteImagePreview, OutboundProxyConfig,
  getAdminPromptLibrarySources, updateAdminPromptLibrarySources, updateAdminPromptLibraryFetchProxy, refreshAdminPromptLibrary,
  PromptLibrarySourceConfig, PromptLibrarySourceStatus, PromptLibraryFetchProxyConfig,
  createCustomProvider, updateCustomProvider, testCustomProviderConnection, testNewCustomProviderConnection, deleteCustomProvider,
  getSiteConfig, updateSiteConfig, deleteImage, deleteVideo, getStorageInfo, StorageInfo,
  createProductSuitePreset, deleteProductSuitePreset, generateProductSuitePresetTemplates,
  getProductSuitePresets, updateProductSuitePreset,
  ProductSuitePreset, ProductSuitePresetPayload, ProductSuitePlatform, ProductSuitePromptItem,
  createProductCategoryPreset, deleteProductCategoryPreset, getProductCategoryPresets, updateProductCategoryPreset,
  ProductCategoryPreset, ProductCategoryPresetPayload, ProductSubcategoryPreset,
  changeAdminPassword, createManagedUser, getAccountUsage, AccountUsagePage, updateManagedUser, deleteManagedUser,
  resetManagedUserPassword, CustomApiProtocol, LanguageApiProtocol, ModelCapabilities,
  AdminLanguageModelConfig, discoverAdminLanguageModels, getAdminLanguageModel, updateAdminLanguageModel,
  AdminLanguageProviderCatalog, getAdminLanguageProviders, updateAdminLanguageDefault,
  getSub2ApiSyncConfig, syncSub2ApiModels, importSub2ApiModel,
  getAdminAgentSkills, updateAdminAgentSkills, updateAdminAgentSkill, downloadAdminAgentSkills,
  deleteAdminAgentSkill, importAdminSkillFromUrl,
  Sub2ApiSyncConfig, Sub2ApiCatalogItem, Sub2ApiModelGroup, ImportSub2ApiModelPayload,
  EcommerceSkill,
  getModelUsageRankings, ModelUsageResponse, ModelUsageRanking, getModelTrends, ModelTrendResponse,
} from '../api';
import { OverlayPortal } from '../components/common/OverlayPortal';
import { useAdminStore, useThemeStore, useUserStore } from '../store';
import { ThemeModeControl } from '../components/layout/ThemeModeControl';
import { notifyProviderCatalogUpdated } from '../providerCatalogEvents';
import { UsageTrendChart } from '../components/admin/UsageTrendChart';

type Tab = 'overview' | 'accounts' | 'providers' | 'prompt-library' | 'logs' | 'agent' | 'settings' | 'product-suite';
const TAB_IDS: readonly Tab[] = ['overview', 'accounts', 'providers', 'prompt-library', 'logs', 'agent', 'settings'];
const isTab = (value: string | null): value is Tab => value !== null && TAB_IDS.includes(value as Tab);
const MAX_PROVIDER_MODELS = 20;
const LOG_PAGE_SIZE = 20;
const MAX_REFERENCE_IMAGE_BYTES = 5 * 1024 * 1024;
const unicodeCharacterLength = (value: string) => Array.from(value).length;
const SUITE_PLATFORM_GROUPS: Array<{ label: string; options: Array<{ value: ProductSuitePlatform; label: string }> }> = [
  { label: '国内平台', options: [
    { value: 'taobao', label: '淘宝 / 天猫' }, { value: 'jd', label: '京东' },
    { value: 'pinduoduo', label: '拼多多' }, { value: 'douyin', label: '抖音电商' },
    { value: 'xiaohongshu', label: '小红书' },
  ] },
  { label: '海外平台', options: [
    { value: 'amazon', label: 'Amazon' }, { value: 'shopify', label: 'Shopify / 独立站' },
    { value: 'ebay', label: 'eBay' }, { value: 'etsy', label: 'Etsy' },
    { value: 'tiktok', label: 'TikTok Shop' }, { value: 'shopee', label: 'Shopee / Lazada' },
  ] },
];

function blankSuitePreset(): ProductSuitePreset {
  return {
    id: '', name: '', region: 'domestic', platform: 'taobao', referenceImages: [], templates: [],
    isActive: true, createdAt: '', updatedAt: '',
  };
}

function suitePresetPayload(preset: ProductSuitePreset): ProductSuitePresetPayload {
  return {
    name: preset.name.trim(),
    region: preset.region,
    platform: preset.platform,
    referenceImages: preset.referenceImages,
    templates: preset.templates,
    isActive: preset.isActive,
  };
}

function suitePresetFingerprint(preset: ProductSuitePreset | null): string {
  return JSON.stringify(suitePresetPayload(preset || blankSuitePreset()));
}

function blankCategoryPreset(): ProductCategoryPreset {
  return {
    id: '', name: '', isActive: true, createdAt: '', updatedAt: '',
    subcategories: [],
    templates: [
      {
        imageType: 'main', scene: '点击率主图', goal: '突出商品主体并提升点击率',
        prompt: '待生成商品，产品完整清晰，主体约占画面 70%，干净白色背景或浅景深虚化背景，商业电商主图摄影。',
        negativePrompt: '不要文字、Logo、水印、价格标签、复杂背景、替换商品主体。', size: '1024x1024',
      },
      {
        imageType: 'sub', scene: '真实使用场景', goal: '通过真实使用情境提升转化',
        prompt: '待生成商品，展示与商品实际功能匹配的真实使用场景，商品主体与使用方式清晰可见，商业生活方式摄影。',
        negativePrompt: '不要文字、Logo、水印、夸大功能、与商品不符的使用方式。', size: '1024x1024',
      },
    ],
  };
}

function createCategoryTemplate(existing: ProductSuitePromptItem[]): ProductSuitePromptItem {
  return {
    imageType: existing.some(template => template.imageType === 'main') ? 'sub' : 'main',
    scene: '新使用场景', goal: '待定义转化目标',
    prompt: '待生成商品，展示与商品实际功能匹配的使用场景，商品主体清晰可见，商业电商摄影。',
    negativePrompt: '不要文字、Logo、水印、夸大功能、替换商品主体。', size: '1024x1024',
  };
}

function createSubcategoryId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `subcategory-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function readReferenceImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      reject(new Error(`${file.name} 不是 PNG、JPG 或 WebP 图片`));
      return;
    }
    if (file.size > MAX_REFERENCE_IMAGE_BYTES) {
      reject(new Error(`${file.name} 超过 5MB`));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error(`${file.name} 读取失败`));
    reader.onerror = () => reject(new Error(`${file.name} 读取失败`));
    reader.readAsDataURL(file);
  });
}

// ─── Stat Card ────────────────────────────────────────────────────────────────
function StatCard({ label, value, icon: Icon, color }: { label: string; value: string|number; icon: React.ElementType; color: string }) {
  return (
    <motion.div whileHover={{ y: -2 }} className="admin-stat-card card p-5">
      <div className="flex items-center justify-between mb-3">
        <p className="admin-stat-label text-sm">{label}</p>
        <div className={`admin-stat-icon flex h-9 w-9 items-center justify-center rounded-md ${color}`}>
          <Icon size={18} className="text-white" />
        </div>
      </div>
      <p className="admin-stat-value text-3xl font-bold">{value}</p>
    </motion.div>
  );
}

// ─── Provider Editor Row ──────────────────────────────────────────────────────
export interface ProviderRow {
  provider: string; apiKey: string; isActive: boolean;
  models: string[]; baseUrl?: string;
  apiProtocol?: CustomApiProtocol;
  proxyUrl?: string;
  proxyConfigured?: boolean;
  clearProxyUrl?: boolean;
  displayName?: string;
  kind?: 'built-in' | 'custom';
  capabilities?: Record<string, ModelCapabilities>;
}

type ApiModelGroup = 'sub2api' | 'language' | 'image' | 'video';
export type MediaModelGroup = Extract<ApiModelGroup, 'image' | 'video'>;
const LANGUAGE_API_PROTOCOL_OPTIONS: Array<{ value: LanguageApiProtocol; label: string }> = [
  { value: 'openai-messages', label: 'OpenAI Chat Completions' },
  { value: 'openai-completions', label: 'OpenAI Completions' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
  { value: 'google-gemini', label: 'Gemini generateContent' },
];
const IMAGE_API_PROTOCOL_OPTIONS: Array<{ value: CustomApiProtocol; label: string }> = [
  { value: 'openai-images', label: 'OpenAI Images（图像接口）' },
  { value: 'openai-chat', label: 'OpenAI Chat Completions（聊天接口）' },
  { value: 'gemini', label: 'Gemini generateContent（原生接口）' },
];
const VIDEO_API_PROTOCOL_OPTIONS: Array<{ value: CustomApiProtocol; label: string }> = [
  { value: 'agnes-video', label: 'Agnes Video（视频接口）' },
  { value: 'grok-video', label: 'Grok / xAI Video（视频接口）' },
];
const apiProtocolOptions = (group: MediaModelGroup) => (
  group === 'image' ? IMAGE_API_PROTOCOL_OPTIONS : VIDEO_API_PROTOCOL_OPTIONS
);
const defaultApiProtocol = (group: MediaModelGroup): CustomApiProtocol => (
  group === 'image' ? 'openai-images' : 'agnes-video'
);
const resolvedApiProtocol = (value: CustomApiProtocol | undefined, group: MediaModelGroup): CustomApiProtocol => (
  apiProtocolOptions(group).some(option => option.value === value) ? value! : defaultApiProtocol(group)
);
const uniqueModels = (models: string[]) => [...new Set(models)];

function suggestedVideoApiProtocol(model: string): ImportSub2ApiModelPayload['apiProtocol'] {
  return /grok[-_.]?imagine[-_.]?video/i.test(model) ? 'grok-video' : 'agnes-video';
}

function modelNameMatchesMediaGroup(model: string, group: MediaModelGroup): boolean {
  const name = model.trim().toLowerCase();
  if (!name) return false;
  if (group === 'video') {
    return /(video|veo|sora|kling|runway|wan[-_.]?\d|hailuo|minimax.*video|seedance|vidu|luma|grok[-_.]?imagine[-_.]?video)/i.test(name);
  }
  return /(^|[-_.])(image|images|imagen|img|flux|sdxl|stable[-_.]?diffusion|seedream|dall[-_.]?e|nano[-_.]?banana|gpt[-_.]?image|qwen[-_.]?image|kolors|recraft|ideogram|hidream|playground)([-_.]|$)/i.test(name)
    || /image[-_.]?(generation|preview|edit|editing)/i.test(name);
}

function modelSupportsGroup(capability: ModelCapabilities | undefined, group: MediaModelGroup): boolean {
  if (!capability) return group === 'image';
  return group === 'image'
    ? capability.textToImage === true || capability.imageToImage === true
    : capability.textToVideo === true || capability.imageToVideo === true || capability.keyframes === true;
}

export function providerBelongsToGroup(provider: ProviderRow, group: MediaModelGroup): boolean {
  if (provider.kind !== 'custom') return group === 'image';
  if (provider.models.some(model => modelSupportsGroup(provider.capabilities?.[model], group))) return true;
  const protocol = provider.apiProtocol || 'openai-images';
  return provider.models.length === 0
    && apiProtocolOptions(group).some(option => option.value === protocol);
}

function modelIsSelectedForGroup(provider: ProviderRow, model: string, group: MediaModelGroup): boolean {
  return provider.models.includes(model)
    && modelSupportsGroup(provider.capabilities?.[model], group);
}

function defaultCapabilities(group: MediaModelGroup): ModelCapabilities {
  return group === 'image'
    ? { textToImage: true, imageToImage: false, strength: false, textToVideo: false, imageToVideo: false, keyframes: false }
    : { textToImage: false, imageToImage: false, strength: false, textToVideo: true, imageToVideo: true, keyframes: false };
}

function ProviderEditor({ initial, mediaGroup, onSave, onDelete }: {
  initial: ProviderRow;
  mediaGroup: MediaModelGroup;
  onSave: (p: ProviderRow) => void;
  onDelete: (provider: ProviderRow) => void;
}) {
  const [p, setP] = useState(initial);
  const [showKey, setShowKey] = useState(false);
  const [showProxy, setShowProxy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [manualModel, setManualModel] = useState('');
  const [knownModels, setKnownModels] = useState(() => uniqueModels(initial.models));
  const [discoveredModels, setDiscoveredModels] = useState<string[] | null>(null);
  const [importSelection, setImportSelection] = useState<string[]>([]);
  const discoveryVersion = useRef(0);
  const isCustom = p.kind === 'custom';
  const isGemini = !isCustom && p.provider === 'gemini';
  const showProxyField = isGemini || isCustom;
  const customApiProtocol = resolvedApiProtocol(p.apiProtocol, mediaGroup);
  const customApiProtocolOptions = apiProtocolOptions(mediaGroup);
  const selectedGroupModels = p.models.filter(model => (
    !isCustom ? mediaGroup === 'image' : modelSupportsGroup(p.capabilities?.[model], mediaGroup)
  ));
  const selectableModels = knownModels.filter(model => (
    isCustom ? !modelIsSelectedForGroup(p, model, mediaGroup) : !p.models.includes(model)
  ));

  useEffect(() => {
    discoveryVersion.current += 1;
    setP(initial);
    setDiscoveredModels(null);
    setManualModel('');
    setKnownModels(current => uniqueModels([...current, ...initial.models]));
  }, [initial, mediaGroup]);

  const toggleModel = (model: string) => {
    if (!p.models.includes(model) && p.models.length >= MAX_PROVIDER_MODELS) {
      toast.error(`每个提供商最多选择 ${MAX_PROVIDER_MODELS} 个模型`);
      return;
    }
    setP(prev => {
      const existingCapability = prev.capabilities?.[model];
      const checked = isCustom
        ? prev.models.includes(model) && modelSupportsGroup(existingCapability, mediaGroup)
        : prev.models.includes(model);
      let models = [...prev.models];
      const capabilities = { ...(prev.capabilities || {}) };
      if (isCustom) {
        if (checked) {
          const nextCapability = { ...(existingCapability || defaultCapabilities(mediaGroup)) };
          if (mediaGroup === 'image') {
            Object.assign(nextCapability, { textToImage: false, imageToImage: false, strength: false });
          } else {
            Object.assign(nextCapability, { textToVideo: false, imageToVideo: false, keyframes: false });
          }
          if (modelSupportsGroup(nextCapability, mediaGroup === 'image' ? 'video' : 'image')) {
            capabilities[model] = nextCapability;
          } else {
            models = models.filter(item => item !== model);
            delete capabilities[model];
          }
        } else {
          if (!models.includes(model)) models.push(model);
          capabilities[model] = existingCapability
            ? {
              ...existingCapability,
              ...(mediaGroup === 'image'
                ? { textToImage: true, imageToImage: false, strength: false }
                : { textToVideo: true, imageToVideo: true, keyframes: false }),
            }
            : defaultCapabilities(mediaGroup);
        }
      } else {
        models = checked ? models.filter(item => item !== model) : [...models, model];
      }
      return { ...prev, models, ...(isCustom ? { capabilities } : {}) };
    });
  };

  const addManualModel = () => {
    const model = manualModel.trim();
    if (!model) return;
    if (!knownModels.includes(model)) setKnownModels(current => [...current, model]);
    if (!p.models.includes(model)) toggleModel(model);
    setManualModel('');
  };

  const setCapability = (model: string, field: keyof ModelCapabilities, value: boolean) => {
    setP(previous => ({
      ...previous,
      capabilities: {
        ...(previous.capabilities || {}),
        [model]: {
            ...(previous.capabilities?.[model] || defaultCapabilities(mediaGroup)),
          [field]: value,
          ...(field === 'imageToImage' && !value ? { strength: false } : {}),
          ...(field === 'imageToVideo' && !value ? { keyframes: false } : {}),
        },
      },
    }));
  };

  const resetDiscovery = () => {
    discoveryVersion.current += 1;
    setTesting(false);
    setDiscoveredModels(null);
    setImportSelection([]);
    setKnownModels(uniqueModels(p.models));
  };

  const clearSelectedModels = () => {
    const count = selectedGroupModels.length;
    if (count === 0) return;
    if (!window.confirm(`清空「${p.displayName || p.provider || '当前供应商'}」已选择的 ${count} 个模型？API Key 和连接配置会保留。`)) return;
    setP(previous => {
      if (!isCustom) {
        return { ...previous, models: [], isActive: false };
      }
      const remainingModels = previous.models.filter(model => !modelSupportsGroup(previous.capabilities?.[model], mediaGroup));
      const remainingCapabilities = Object.fromEntries(
        Object.entries(previous.capabilities || {}).filter(([model]) => remainingModels.includes(model)),
      );
      return {
        ...previous,
        models: remainingModels,
        capabilities: remainingCapabilities,
        isActive: remainingModels.length === 0 ? false : previous.isActive,
      };
    });
    setImportSelection([]);
    toast.success('已清空当前供应商模型，保存后生效');
  };

  const testConnection = async () => {
    const version = ++discoveryVersion.current;
    const connection = {
      provider: p.provider,
      apiKey: p.apiKey,
      baseUrl: p.baseUrl,
      ...(isGemini ? {
        proxyUrl: p.proxyUrl,
        clearProxyUrl: p.clearProxyUrl,
      } : {}),
    };
    const customConnection = {
      apiKey: p.apiKey,
      baseUrl: p.baseUrl,
      apiProtocol: customApiProtocol,
    };
    setTesting(true);
    try {
      const result = isCustom
        ? connection.provider
          ? await testCustomProviderConnection(connection.provider, customConnection)
          : await testNewCustomProviderConnection(customConnection)
        : await testProviderConnection(connection.provider, connection);
       const rawModels = uniqueModels(
         (Array.isArray(result.models) ? result.models : [])
           .filter((model): model is string => typeof model === 'string' && model.trim().length > 0)
           .map(model => model.trim()),
       );
       const models = rawModels.filter(model => modelNameMatchesMediaGroup(model, mediaGroup));
      if (version !== discoveryVersion.current) return;
       setDiscoveredModels(models);
       setImportSelection([]);
       setKnownModels(uniqueModels([...p.models, ...models]));
       toast.success(models.length > 0
         ? `连接成功：上游返回 ${rawModels.length} 个模型，已筛出 ${models.length} 个${mediaGroup === 'image' ? '生图' : '视频'}模型`
         : `连接成功，但上游返回的 ${rawModels.length} 个模型中没有可识别的${mediaGroup === 'image' ? '生图' : '视频'}模型`);
    } catch (error) {
      if (version !== discoveryVersion.current) return;
      const responseData = axios.isAxiosError(error) ? error.response?.data as { error?: unknown } | undefined : undefined;
      const message = typeof responseData?.error === 'string' ? responseData.error : '连接测试失败';
      toast.error(message);
    } finally {
      if (version === discoveryVersion.current) setTesting(false);
    }
  };

  const save = async () => {
    if (
      isGemini
      && p.isActive
      && !p.proxyUrl?.trim()
      && (!p.proxyConfigured || p.clearProxyUrl)
    ) {
      toast.error('启用 Gemini 前请配置 HTTP 代理');
      return;
    }
    if (isCustom) {
      if (!p.displayName?.trim()) {
        toast.error('请填写供应商名称');
        return;
      }
      if (p.isActive && !p.baseUrl?.trim()) {
        toast.error('启用供应商前请填写 Base URL');
        return;
      }
      if (p.isActive && !p.apiKey.trim()) {
        toast.error('启用供应商前请填写 API Key');
        return;
      }
      if (p.isActive && p.models.length === 0) {
        toast.error('启用供应商前请至少选择一个模型，或先将供应商设为禁用');
        return;
      }
    }
    setSaving(true);
    try {
      await onSave(isCustom ? { ...p, apiProtocol: customApiProtocol } : p);
      toast.success('已保存');
    }
    catch (error) {
      const responseData = axios.isAxiosError(error) ? error.response?.data as { error?: unknown } | undefined : undefined;
      toast.error(typeof responseData?.error === 'string' ? responseData.error : '保存失败');
    }
    finally { setSaving(false); }
  };

  return (
    <div className="card p-5 space-y-4">
      <div className="flex items-center justify-between">
        <div className="min-w-0">
          <span className="block truncate font-semibold text-white capitalize">{p.displayName || p.provider || '自定义供应商'}</span>
          {isCustom && p.provider && <span className="mt-0.5 block font-mono text-[10px]" style={{ color: '#8b6844' }}>{p.provider}</span>}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={clearSelectedModels}
            disabled={selectedGroupModels.length === 0}
            className="btn-ghost flex items-center gap-1.5 px-3 py-1.5 text-xs text-red-400 disabled:opacity-40"
            title="只清空当前供应商已选模型，保留 API Key 和连接配置"
          >
            <Trash2 size={13} />一键清空模型
          </button>
          <button
            onClick={() => setP(prev => ({ ...prev, isActive: !prev.isActive }))}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${
              p.isActive ? 'bg-emerald-600/20 text-emerald-400 border border-emerald-500/30' : 'bg-red-600/20 text-red-400 border border-red-500/30'
            }`}
          >
            {p.isActive ? '已启用' : '已禁用'}
          </button>
          <button
            onClick={() => onDelete(p)}
            disabled={!p.provider}
            className="text-red-400 hover:text-red-300 p-1.5 rounded-lg hover:bg-red-900/20"
            aria-label={`删除 ${p.displayName || p.provider} 配置`}
            title="删除配置"
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {isCustom && (
          <div className="md:col-span-2">
            <label className="mb-1 block text-xs" style={{ color: '#dea970' }}>供应商名称</label>
            <input
              className="input-field text-sm"
              name={`provider-display-name-${p.provider || 'new'}`}
              autoComplete="off"
              value={p.displayName || ''}
              onChange={event => setP(previous => ({ ...previous, displayName: event.target.value }))}
              placeholder="例如：公司图像网关"
              maxLength={80}
            />
          </div>
        )}
        {isCustom && (
          <div className="md:col-span-2">
            <label className="mb-1 block text-xs" style={{ color: '#dea970' }}>API 协议</label>
            <select
              className="input-field w-full cursor-pointer py-2 text-sm"
              name={`provider-api-protocol-${p.provider || 'new'}`}
              value={customApiProtocol}
              onChange={event => {
                setP(previous => ({ ...previous, apiProtocol: event.target.value as CustomApiProtocol }));
                resetDiscovery();
              }}
            >
              {customApiProtocolOptions.map(option => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </div>
        )}
        <div className="relative md:col-span-2">
          <label className="text-xs mb-1 block" style={{ color: '#dea970' }}>API Key</label>
          <div className="relative">
            <input
              type={showKey ? 'text' : 'password'}
              className="input-field pr-10 text-sm font-mono"
              name={`provider-api-key-${p.provider || 'new'}`}
              autoComplete="new-password"
              data-lpignore="true"
              data-1p-ignore="true"
              value={p.apiKey}
              onChange={e => {
                setP(prev => ({ ...prev, apiKey: e.target.value }));
                resetDiscovery();
              }}
              placeholder="sk-..."
            />
            <button
              onClick={() => setShowKey(v => !v)}
              className="absolute right-3 top-1/2 -translate-y-1/2" style={{ color: '#dea970' }}
              aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
              title={showKey ? '隐藏 API Key' : '显示 API Key'}
            >
              {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
        </div>
        <div className="md:col-span-2">
          <label className="text-xs mb-1 block" style={{ color: '#dea970' }}>Base URL {isCustom ? '(必填)' : '(可选)'}</label>
          <input
            className="input-field text-sm"
            name={`provider-base-url-${p.provider || 'new'}`}
            autoComplete="url"
            value={p.baseUrl || ''}
            onChange={e => {
              setP(prev => ({ ...prev, baseUrl: e.target.value }));
              resetDiscovery();
            }}
            placeholder={isCustom ? 'https://api.example.com/v1' : 'https://api.example.com'}
          />
        </div>
        {showProxyField && (
          <div className="md:col-span-2">
            <div className="mb-1 flex items-center justify-between gap-3">
              <label className="text-xs" style={{ color: '#dea970' }}>{isGemini ? 'HTTP 代理（必填）' : '下载代理（可选，Grok 外链需要）'}</label>
              <span className={`text-[11px] ${p.proxyConfigured && !p.clearProxyUrl ? 'text-emerald-400' : 'text-amber-300'}`}>
                {p.proxyConfigured && !p.clearProxyUrl ? '已配置' : '待配置'}
              </span>
            </div>
            <div className="relative">
              <input
                type={showProxy ? 'text' : 'password'}
                className="input-field pr-10 text-sm font-mono"
                name={isGemini ? 'provider-proxy-url-gemini' : `provider-proxy-url-${p.provider || 'custom'}`}
                autoComplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                value={p.proxyUrl || ''}
                onChange={event => {
                  setP(previous => ({ ...previous, proxyUrl: event.target.value, clearProxyUrl: false }));
                  resetDiscovery();
                }}
                placeholder={p.proxyConfigured ? '留空保持现有代理' : 'http://user:password@host:port 或 socks5://host:port'}
              />
              <button
                type="button"
                onClick={() => setShowProxy(value => !value)}
                className="absolute right-3 top-1/2 -translate-y-1/2"
                style={{ color: '#dea970' }}
                aria-label={showProxy ? '隐藏代理' : '显示代理'}
                title={showProxy ? '隐藏代理' : '显示代理'}
              >
                {showProxy ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            {p.proxyConfigured && (
              <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs" style={{ color: '#a89070' }}>
                <input
                  type="checkbox"
                  checked={p.clearProxyUrl === true}
                  onChange={event => {
                    setP(previous => ({ ...previous, clearProxyUrl: event.target.checked, proxyUrl: '' }));
                    resetDiscovery();
                  }}
                  className="h-4 w-4 accent-[#c9874c]"
                />
                清除已保存的代理
              </label>
            )}
          </div>
        )}
        <div className="min-w-0 border-t border-surface-border/60 pt-3 md:col-span-2">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs" style={{ color: '#dea970' }}>{mediaGroup === 'image' ? '绘图模型选择' : '视频模型选择'}</span>
            <div className="flex flex-wrap items-center gap-3 text-xs">
               <span style={{ color: '#8b6844' }}>本组 {selectedGroupModels.length} 个 · 总计 {p.models.length}/{MAX_PROVIDER_MODELS}</span>
                {discoveredModels && (
                  <span className="text-emerald-400">本次发现 {discoveredModels.length} 个</span>
                )}
                <button type="button" onClick={clearSelectedModels} disabled={selectedGroupModels.length === 0} className="text-[11px] text-red-400 disabled:opacity-40" title="只清空当前供应商的模型选择">一键清空模型</button>
             </div>
          </div>
           <div className="flex flex-wrap items-center justify-between gap-2">
             <span className="text-[11px]" style={{ color: '#8b6844' }}>连接测试后可勾选多个模型批量导入</span>
             <div className="flex items-center gap-2">
               <button type="button" onClick={() => setImportSelection(selectableModels.slice(0, Math.max(0, MAX_PROVIDER_MODELS - p.models.length)))} disabled={selectableModels.length === 0 || p.models.length >= MAX_PROVIDER_MODELS} className="text-[11px] disabled:opacity-40" style={{ color: '#67d7c4' }}>全选可导入</button>
               <button type="button" onClick={() => setImportSelection([])} disabled={importSelection.length === 0} className="text-[11px] disabled:opacity-40" style={{ color: '#a89070' }}>取消全选</button>
             </div>
           </div>
           <div className="model-import-list mt-2 max-h-56 overflow-y-auto rounded-md border border-surface-border/60 p-2">
             {selectableModels.length === 0 ? <p className="px-2 py-3 text-xs" style={{ color: '#8b6844' }}>{knownModels.length === 0 ? '请先测试连接获取模型' : '可导入模型已全部添加或达到上限'}</p> : selectableModels.map(model => (
               <label key={model} className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 text-xs hover:bg-white/[0.04]">
                 <input type="checkbox" checked={importSelection.includes(model)} onChange={event => setImportSelection(current => event.target.checked ? [...current, model] : current.filter(item => item !== model))} disabled={p.models.length + importSelection.length >= MAX_PROVIDER_MODELS && !importSelection.includes(model)} className="h-3.5 w-3.5 accent-[#c9874c]" />
                 <span className="min-w-0 flex-1 break-all font-mono" style={{ color: '#f0dfc0' }}>{model}</span>
                 {discoveredModels !== null && !discoveredModels.includes(model) && <span className="shrink-0 text-[10px]" style={{ color: '#8b6844' }}>已配置</span>}
               </label>
             ))}
           </div>
           <button type="button" onClick={() => { importSelection.forEach(model => toggleModel(model)); setImportSelection([]); }} disabled={importSelection.length === 0 || p.models.length >= MAX_PROVIDER_MODELS} className="btn-ghost mt-2 flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-40"><Plus size={13} />导入已勾选模型 ({importSelection.length})</button>
           <div className="mt-3 flex gap-2">
            <input
              className="input-field min-w-0 flex-1 py-1.5 text-xs font-mono"
              value={manualModel}
              onChange={event => setManualModel(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addManualModel(); } }}
              placeholder={`手动添加${mediaGroup === 'image' ? '图片' : '视频'}模型 ID`}
              maxLength={128}
            />
            <button type="button" onClick={addManualModel} className="btn-ghost px-3 text-xs" title="添加模型" aria-label="添加模型"><Plus size={14} /></button>
          </div>
          {selectedGroupModels.length > 0 && (
            <div className="mt-4 space-y-2 border-t border-surface-border/60 pt-3">
              <span className="block text-xs" style={{ color: '#dea970' }}>已选模型{isCustom ? '与能力' : ''}{isCustom && mediaGroup === 'image' ? '（仅在上游真实支持图片输入时勾选）' : ''}</span>
              {selectedGroupModels.map(model => {
                const capability = p.capabilities?.[model] || defaultCapabilities(mediaGroup);
                return (
                  <div key={model} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-surface-border/55 px-3 py-2 text-xs">
                    <span className="min-w-0 flex-1 break-all font-mono" style={{ color: '#f0dfc0' }}>{model}</span>
                    {isCustom && (mediaGroup === 'image' ? <>
                      <label className="flex cursor-pointer items-center gap-1.5" style={{ color: '#a89070' }}><input type="checkbox" checked={capability.textToImage} onChange={event => setCapability(model, 'textToImage', event.target.checked)} className="h-3.5 w-3.5 accent-[#c9874c]" />文生图</label>
                      <label className="flex cursor-pointer items-center gap-1.5" style={{ color: '#a89070' }}><input type="checkbox" checked={capability.imageToImage} onChange={event => setCapability(model, 'imageToImage', event.target.checked)} className="h-3.5 w-3.5 accent-[#c9874c]" />真实图生图</label>
                      <label className={`flex items-center gap-1.5 ${capability.imageToImage ? 'cursor-pointer' : 'cursor-not-allowed opacity-45'}`} style={{ color: '#a89070' }}><input type="checkbox" checked={capability.strength} disabled={!capability.imageToImage} onChange={event => setCapability(model, 'strength', event.target.checked)} className="h-3.5 w-3.5 accent-[#c9874c]" />强度参数</label>
                    </> : <>
                      <label className="flex cursor-pointer items-center gap-1.5" style={{ color: '#a89070' }}><input type="checkbox" checked={capability.textToVideo === true} onChange={event => setCapability(model, 'textToVideo', event.target.checked)} className="h-3.5 w-3.5 accent-[#c9874c]" />文生视频</label>
                      <label className="flex cursor-pointer items-center gap-1.5" style={{ color: '#a89070' }}><input type="checkbox" checked={capability.imageToVideo === true} onChange={event => setCapability(model, 'imageToVideo', event.target.checked)} className="h-3.5 w-3.5 accent-[#c9874c]" />图生视频</label>
                      <label className={`flex items-center gap-1.5 ${capability.imageToVideo ? 'cursor-pointer' : 'cursor-not-allowed opacity-45'}`} style={{ color: '#a89070' }}><input type="checkbox" checked={capability.keyframes === true} disabled={!capability.imageToVideo} onChange={event => setCapability(model, 'keyframes', event.target.checked)} className="h-3.5 w-3.5 accent-[#c9874c]" />关键帧</label>
                    </>)}
                    <button
                      type="button"
                      onClick={() => toggleModel(model)}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-red-400 transition-colors hover:bg-red-950/30 hover:text-red-300"
                      aria-label={`移除模型 ${model}`}
                      title="移除模型"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={testConnection}
          disabled={testing || saving}
          className="admin-secondary-action flex items-center gap-2 rounded-md border px-4 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60"
        >
          {testing ? <RefreshCw size={14} className="animate-spin" /> : <Wifi size={14} />}
          {testing ? '正在测试' : '测试连接'}
        </button>
        <button onClick={save} disabled={saving || testing} className="btn-primary flex items-center gap-2 py-2 px-4 text-sm">
          {saving ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}
          保存配置
        </button>
      </div>
    </div>
  );
}

function Sub2ApiSyncEditor({ config, syncing, importing, onChange, onSync, onImport }: {
  config: Sub2ApiSyncConfig;
  syncing: boolean;
  importing: boolean;
  onChange: (patch: Partial<Sub2ApiSyncConfig>) => void;
  onSync: () => void;
  onImport: (payload: ImportSub2ApiModelPayload) => void;
}) {
  const [showKey, setShowKey] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const selected = config.catalog.find(item => item.id === selectedId) || null;
  const [group, setGroup] = useState<Sub2ApiModelGroup>('language');
  const [apiProtocol, setApiProtocol] = useState<ImportSub2ApiModelPayload['apiProtocol']>('openai-messages');
  const [capabilities, setCapabilities] = useState({
    textToImage: true, imageToImage: false, strength: false,
    textToVideo: true, imageToVideo: false, keyframes: false,
  });
  const filteredCatalog = config.catalog.filter(item => {
    const query = search.trim().toLowerCase();
    return !query || item.model.toLowerCase().includes(query) || item.keyName.toLowerCase().includes(query);
  });
  const groupLabel: Record<Sub2ApiModelGroup, string> = {
    language: '语言模型', text: '语言模型', multimodal: '语言模型', image: '绘图模型', video: '视频模型',
  };
  const selectBinding = (item: Sub2ApiCatalogItem) => {
    setSelectedId(item.id);
    const nextGroup = item.suggestedGroup === 'text' || item.suggestedGroup === 'multimodal' ? 'language' : item.suggestedGroup;
    setGroup(nextGroup);
    setApiProtocol(nextGroup === 'image' ? 'openai-images' : nextGroup === 'video' ? suggestedVideoApiProtocol(item.model) : 'openai-messages');
  };
  const changeGroup = (nextGroup: Sub2ApiModelGroup) => {
    const normalized = nextGroup === 'text' || nextGroup === 'multimodal' ? 'language' : nextGroup;
    setGroup(normalized);
    setApiProtocol(normalized === 'image' ? 'openai-images' : normalized === 'video' ? suggestedVideoApiProtocol(selected?.model || '') : 'openai-messages');
  };
  const importSelected = () => {
    if (!selected) {
      toast.error('请先选择一个模型候选');
      return;
    }
    onImport({ bindingId: selected.id, group, apiProtocol, ...capabilities });
  };

  return (
    <div className="space-y-4">
      <section className="card space-y-4 p-5 sm:p-6">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border/60 pb-4">
          <div>
            <h3 className="text-base font-semibold text-white">Sub2API 模型中心</h3>
            <p className="mt-1 text-xs leading-5" style={{ color: '#a89070' }}>
              先同步全部候选，再确认模型板块和调用协议后导入。管理 Key 与运行 Key 始终仅在服务端使用。
            </p>
          </div>
          <span className={`rounded-full border px-2.5 py-1 text-[11px] ${config.adminKeyConfigured ? 'border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-300' : 'border-amber-500/25 bg-amber-500/[0.08] text-amber-300'}`}>
            {config.adminKeyConfigured ? `已配置 · ${config.models.length} 个模型 · ${config.catalog.length} 个候选` : '待配置'}
          </span>
        </header>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_120px]">
          <div><label className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>Sub2API Base URL</label><input className="input-field text-sm font-mono" value={config.baseUrl} onChange={event => onChange({ baseUrl: event.target.value })} placeholder="https://api.example.com" autoComplete="url" /></div>
          <div><label className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>用户 ID</label><input className="input-field text-sm font-mono" type="number" min={1} step={1} value={config.userId} onChange={event => onChange({ userId: Math.max(1, Number(event.target.value) || 1) })} /></div>
          <div className="relative sm:col-span-2"><label className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>管理 Key</label><div className="relative"><input className="input-field pr-10 text-sm font-mono" type={showKey ? 'text' : 'password'} value={config.adminKey} onChange={event => onChange({ adminKey: event.target.value })} placeholder={config.adminKeyConfigured ? '留空使用已加密保存的管理 Key' : '输入 Sub2API 管理 Key'} autoComplete="new-password" data-lpignore="true" data-1p-ignore="true" /><button type="button" onClick={() => setShowKey(value => !value)} className="absolute right-3 top-1/2 -translate-y-1/2" style={{ color: '#dea970' }} aria-label={showKey ? '隐藏管理 Key' : '显示管理 Key'} title={showKey ? '隐藏管理 Key' : '显示管理 Key'}>{showKey ? <EyeOff size={14} /> : <Eye size={14} />}</button></div></div>
        </div>
        <div className="flex justify-end border-t border-surface-border/60 pt-4"><button type="button" onClick={onSync} disabled={syncing || importing} className="btn-primary flex min-h-10 items-center gap-2 px-4 text-sm disabled:opacity-60">{syncing ? <RefreshCw size={14} className="animate-spin" /> : <RefreshCw size={14} />}{syncing ? '同步中' : '同步模型目录'}</button></div>
      </section>

      {config.catalog.length > 0 && <section className="card grid gap-5 p-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(320px,.8fr)] sm:p-6">
        <div className="min-w-0">
          <div className="mb-3 flex items-center justify-between gap-3"><h3 className="font-semibold text-white">模型候选</h3><span className="text-xs" style={{ color: '#a89070' }}>{filteredCatalog.length}/{config.catalog.length}</span></div>
          <input className="input-field mb-3 text-sm" value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索模型或 Key 名称" />
          <div className="max-h-[430px] space-y-1.5 overflow-y-auto pr-1">
            {filteredCatalog.map(item => <button key={item.id} type="button" onClick={() => selectBinding(item)} className={`w-full rounded-md border px-3 py-2 text-left transition-colors ${selectedId === item.id ? 'border-[#c9874c]/60 bg-[#c9874c]/10' : 'border-surface-border/55 hover:bg-white/[0.03]'}`}><span className="block break-all font-mono text-xs text-white">{item.model}</span><span className="mt-1 flex flex-wrap gap-2 text-[10px]" style={{ color: '#a89070' }}><span>{item.keyName}</span><span>建议：{groupLabel[item.suggestedGroup]}</span></span></button>)}
          </div>
        </div>
        <div className="min-w-0 border-t border-surface-border/60 pt-5 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
          <h3 className="font-semibold text-white">导入设置</h3>
          {!selected ? <p className="mt-4 text-sm" style={{ color: '#a89070' }}>请从左侧选择模型候选。相同模型可能由多个运行 Key 提供，可按 Key 名称分别选择。</p> : <div className="mt-4 space-y-4">
            <div className="rounded-md border border-surface-border/55 p-3"><span className="block break-all font-mono text-xs text-white">{selected.model}</span><span className="mt-1 block text-[11px]" style={{ color: '#a89070' }}>{selected.keyName}</span></div>
            <div><label className="mb-1.5 block text-xs" style={{ color: '#dea970' }}>目标板块</label><select className="input-field w-full text-sm" value={group === 'text' || group === 'multimodal' ? 'language' : group} onChange={event => changeGroup(event.target.value as Sub2ApiModelGroup)}>{(['language', 'image', 'video'] as const).map(value => <option key={value} value={value}>{groupLabel[value]}</option>)}</select></div>
            <div><label className="mb-1.5 block text-xs" style={{ color: '#dea970' }}>调用协议</label><select className="input-field w-full text-sm" value={apiProtocol} onChange={event => setApiProtocol(event.target.value as ImportSub2ApiModelPayload['apiProtocol'])}>{group === 'language' || group === 'text' || group === 'multimodal' ? LANGUAGE_API_PROTOCOL_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>) : group === 'image' ? <><option value="openai-images">OpenAI Images</option><option value="openai-chat">OpenAI Chat 图像</option></> : <><option value="agnes-video">Agnes Video</option><option value="grok-video">Grok Video</option></>}</select></div>
            {group === 'image' && <div className="space-y-2 text-xs" style={{ color: '#a89070' }}><label className="flex gap-2"><input type="checkbox" checked={capabilities.textToImage} onChange={event => setCapabilities(value => ({ ...value, textToImage: event.target.checked }))} />文生图</label><label className="flex gap-2"><input type="checkbox" checked={capabilities.imageToImage} onChange={event => setCapabilities(value => ({ ...value, imageToImage: event.target.checked, strength: event.target.checked ? value.strength : false }))} />真实图生图</label><label className="flex gap-2"><input type="checkbox" disabled={!capabilities.imageToImage} checked={capabilities.strength} onChange={event => setCapabilities(value => ({ ...value, strength: event.target.checked }))} />强度参数</label></div>}
            {group === 'video' && <div className="space-y-2 text-xs" style={{ color: '#a89070' }}><label className="flex gap-2"><input type="checkbox" checked={capabilities.textToVideo} onChange={event => setCapabilities(value => ({ ...value, textToVideo: event.target.checked }))} />文生视频</label><label className="flex gap-2"><input type="checkbox" checked={capabilities.imageToVideo} onChange={event => setCapabilities(value => ({ ...value, imageToVideo: event.target.checked, keyframes: event.target.checked ? value.keyframes : false }))} />图生视频</label><label className="flex gap-2"><input type="checkbox" disabled={!capabilities.imageToVideo} checked={capabilities.keyframes} onChange={event => setCapabilities(value => ({ ...value, keyframes: event.target.checked }))} />关键帧</label></div>}
            <button type="button" onClick={importSelected} disabled={importing || syncing} className="btn-primary flex min-h-10 w-full items-center justify-center gap-2 text-sm disabled:opacity-60">{importing ? <RefreshCw size={14} className="animate-spin" /> : <Plus size={14} />}{importing ? '导入中' : `添加到${groupLabel[group]}`}</button>
          </div>}
        </div>
      </section>}
    </div>
  );
}

function LanguageProviderEditor({ initial, onSave, onDelete }: {
  initial: ProviderRow;
  onSave: (provider: ProviderRow) => Promise<void> | void;
  onDelete: (provider: ProviderRow) => Promise<void> | void;
}) {
  const [provider, setProvider] = useState(initial);
  const [knownModels, setKnownModels] = useState(() => uniqueModels(initial.models));
  const [manualModel, setManualModel] = useState('');
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [selection, setSelection] = useState<string[]>([]);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const protocol = (LANGUAGE_API_PROTOCOL_OPTIONS.some(option => option.value === provider.apiProtocol)
    ? provider.apiProtocol
    : 'openai-messages') as LanguageApiProtocol;

  useEffect(() => {
    setProvider(initial);
    setKnownModels(uniqueModels(initial.models));
    setDiscoveredModels([]);
    setSelection([]);
    setManualModel('');
  }, [initial]);

  const languageCapability = (model: string): ModelCapabilities => ({
    textToImage: false,
    imageToImage: false,
    strength: false,
    text: provider.capabilities?.[model]?.text !== false,
    multimodal: provider.capabilities?.[model]?.multimodal !== false,
  });

  const addModels = (models: string[]) => {
    setProvider(current => {
      const nextModels = uniqueModels([...current.models, ...models]).slice(0, MAX_PROVIDER_MODELS);
      return {
        ...current,
        models: nextModels,
        capabilities: Object.fromEntries(nextModels.map(model => [model, {
          textToImage: false, imageToImage: false, strength: false,
          text: current.capabilities?.[model]?.text !== false,
          multimodal: current.capabilities?.[model]?.multimodal !== false,
        }])),
      };
    });
  };

  const removeModel = (model: string) => setProvider(current => {
    const models = current.models.filter(item => item !== model);
    return {
      ...current,
      models,
      capabilities: Object.fromEntries(Object.entries(current.capabilities || {}).filter(([name]) => name !== model)),
      isActive: models.length > 0 ? current.isActive : false,
    };
  });

  const testConnection = async () => {
    if (!provider.baseUrl?.trim()) { toast.error('请填写 Base URL'); return; }
    if (!provider.apiKey.trim() && !provider.provider) { toast.error('请填写 API Key'); return; }
    setTesting(true);
    try {
      const data = { apiKey: provider.apiKey, baseUrl: provider.baseUrl, apiProtocol: protocol };
      const result = provider.provider
        ? await testCustomProviderConnection(provider.provider, data)
        : await testNewCustomProviderConnection(data);
      const models = uniqueModels(result.models.filter(model => typeof model === 'string' && model.trim()).map(model => model.trim()));
      setDiscoveredModels(models);
      setKnownModels(uniqueModels([...provider.models, ...models]));
      setSelection([]);
      toast.success(`连接成功，发现 ${models.length} 个语言模型`);
    } catch (error) {
      const responseData = axios.isAxiosError(error) ? error.response?.data as { error?: unknown } | undefined : undefined;
      toast.error(typeof responseData?.error === 'string' ? responseData.error : '连接测试失败');
    } finally { setTesting(false); }
  };

  const save = async () => {
    if (!provider.displayName?.trim()) { toast.error('请填写供应商名称'); return; }
    if (provider.isActive && !provider.baseUrl?.trim()) { toast.error('请填写 Base URL'); return; }
    if (provider.isActive && provider.models.length === 0) { toast.error('请至少添加一个模型'); return; }
    setSaving(true);
    try {
      await onSave({
        ...provider,
        apiProtocol: protocol,
        capabilities: Object.fromEntries(provider.models.map(model => [model, languageCapability(model)])),
      });
      toast.success('语言供应商已保存');
    } catch (error) {
      const responseData = axios.isAxiosError(error) ? error.response?.data as { error?: unknown } | undefined : undefined;
      toast.error(typeof responseData?.error === 'string' ? responseData.error : '保存失败');
    } finally { setSaving(false); }
  };

  const importable = knownModels.filter(model => !provider.models.includes(model));
  return <section className="card space-y-4 p-5 sm:p-6">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border/60 pb-4">
      <div><h3 className="font-semibold text-white">{provider.displayName || '新语言供应商'}</h3>{provider.provider && <p className="mt-1 font-mono text-[10px]" style={{ color: '#8b6844' }}>{provider.provider}</p>}</div>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setProvider(current => ({ ...current, isActive: !current.isActive }))} className={`rounded-md border px-3 py-1.5 text-xs ${provider.isActive ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-red-500/30 bg-red-500/10 text-red-300'}`}>{provider.isActive ? '已启用' : '已禁用'}</button>
        <button type="button" onClick={() => void onDelete(provider)} className="btn-ghost h-8 w-8 p-0 text-red-400" title="删除供应商"><Trash2 size={14} /></button>
      </div>
    </header>
    <div className="grid gap-4 sm:grid-cols-2">
      <label className="block sm:col-span-2"><span className="mb-1.5 block text-xs" style={{ color: '#dea970' }}>供应商名称</span><input className="input-field text-sm" value={provider.displayName || ''} onChange={event => setProvider(current => ({ ...current, displayName: event.target.value }))} placeholder="例如：OpenAI 主账号" maxLength={80} /></label>
      <label className="block"><span className="mb-1.5 block text-xs" style={{ color: '#dea970' }}>调用协议</span><select className="input-field w-full text-sm" value={protocol} onChange={event => { setProvider(current => ({ ...current, apiProtocol: event.target.value as LanguageApiProtocol })); setDiscoveredModels([]); }}>{LANGUAGE_API_PROTOCOL_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
      <label className="block"><span className="mb-1.5 block text-xs" style={{ color: '#dea970' }}>Base URL</span><input className="input-field text-sm font-mono" value={provider.baseUrl || ''} onChange={event => setProvider(current => ({ ...current, baseUrl: event.target.value }))} placeholder="https://api.example.com/v1" /></label>
      <label className="relative block sm:col-span-2"><span className="mb-1.5 block text-xs" style={{ color: '#dea970' }}>API Key</span><input className="input-field pr-10 text-sm font-mono" type={showKey ? 'text' : 'password'} value={provider.apiKey} onChange={event => setProvider(current => ({ ...current, apiKey: event.target.value }))} placeholder={provider.provider ? '留空保持已保存密钥' : '输入 API Key'} autoComplete="new-password" /><button type="button" onClick={() => setShowKey(value => !value)} className="absolute bottom-2.5 right-3" style={{ color: '#dea970' }}>{showKey ? <EyeOff size={14} /> : <Eye size={14} />}</button></label>
    </div>
    <div className="border-t border-surface-border/60 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs" style={{ color: '#dea970' }}>语言模型（{provider.models.length}/{MAX_PROVIDER_MODELS}）</span><button type="button" onClick={() => void testConnection()} disabled={testing || saving} className="btn-ghost flex items-center gap-1.5 px-3 py-1.5 text-xs">{testing ? <RefreshCw size={13} className="animate-spin" /> : <Wifi size={13} />}{testing ? '获取中' : '测试并获取模型'}</button></div>
      {discoveredModels.length > 0 && <div className="mt-3 max-h-48 space-y-1 overflow-y-auto rounded-md border border-surface-border/60 p-2">{importable.map(model => <label key={model} className="flex items-center gap-2 rounded px-2 py-1.5 text-xs"><input type="checkbox" checked={selection.includes(model)} onChange={event => setSelection(current => event.target.checked ? [...current, model] : current.filter(item => item !== model))} /><span className="min-w-0 flex-1 break-all font-mono">{model}</span></label>)}</div>}
      {selection.length > 0 && <button type="button" onClick={() => { addModels(selection); setSelection([]); }} className="btn-ghost mt-2 px-3 py-1.5 text-xs"><Plus size={13} className="mr-1 inline" />导入已选模型（{selection.length}）</button>}
      <div className="mt-3 flex gap-2"><input className="input-field min-w-0 flex-1 py-1.5 text-xs font-mono" value={manualModel} onChange={event => setManualModel(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (manualModel.trim()) addModels([manualModel.trim()]); setManualModel(''); } }} placeholder="手动添加模型 ID（保留完整前缀）" /><button type="button" onClick={() => { if (manualModel.trim()) addModels([manualModel.trim()]); setManualModel(''); }} className="btn-ghost px-3"><Plus size={14} /></button></div>
      <div className="mt-3 space-y-2">{provider.models.map(model => <div key={model} className="flex flex-wrap items-center gap-3 rounded-md border border-surface-border/55 px-3 py-2 text-xs"><span className="min-w-0 flex-1 break-all font-mono">{model}</span><label className="flex items-center gap-1"><input type="checkbox" checked={provider.capabilities?.[model]?.text !== false} onChange={event => setProvider(current => ({ ...current, capabilities: { ...(current.capabilities || {}), [model]: { ...languageCapability(model), text: event.target.checked } } }))} />文本</label><label className="flex items-center gap-1"><input type="checkbox" checked={provider.capabilities?.[model]?.multimodal !== false} onChange={event => setProvider(current => ({ ...current, capabilities: { ...(current.capabilities || {}), [model]: { ...languageCapability(model), multimodal: event.target.checked } } }))} />看图</label><button type="button" onClick={() => removeModel(model)} className="text-red-400"><Trash2 size={13} /></button></div>)}</div>
    </div>
    <footer className="flex justify-end border-t border-surface-border/60 pt-4"><button type="button" onClick={() => void save()} disabled={saving || testing} className="btn-primary flex items-center gap-2 px-4 py-2 text-sm">{saving ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}保存供应商</button></footer>
  </section>;
}

function LanguageModelEditor({ config, saving, onChange, onSave }: {
  config: AdminLanguageModelConfig;
  saving: boolean;
  onChange: (patch: Partial<AdminLanguageModelConfig>) => void;
  onSave: () => void;
}) {
  const accent = '#c9874c';
  const [knownModels, setKnownModels] = useState(() => uniqueModels([config.model, ...config.models].filter(Boolean)));
  const [manualModel, setManualModel] = useState('');
  const [discoveredModels, setDiscoveredModels] = useState<string[] | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const discoveryVersion = useRef(0);
  const selectedModels = uniqueModels([config.model, ...config.models].filter(Boolean));
  const selectableModels = knownModels.filter(model => !selectedModels.includes(model));

  useEffect(() => {
    discoveryVersion.current += 1;
    setDiscovering(false);
    setKnownModels(uniqueModels([config.model, ...config.models].filter(Boolean)));
    setManualModel('');
    setDiscoveredModels(null);
  }, [config.group]);

  useEffect(() => {
    setKnownModels(current => uniqueModels([...current, config.model, ...config.models].filter(Boolean)));
  }, [config.model, config.models]);

  const resetDiscovery = () => {
    discoveryVersion.current += 1;
    setDiscovering(false);
    setDiscoveredModels(null);
  };

  const addModel = (value: string) => {
    const model = value.trim();
    if (!model) return;
    if (model.length > 128) {
      toast.error('模型 ID 最多 128 个字符');
      return;
    }
    if (!selectedModels.includes(model) && selectedModels.length >= 500) {
      toast.error('每个模型组最多添加 500 个模型');
      return;
    }
    setKnownModels(current => uniqueModels([...current, model]));
    onChange({
      model: config.model || model,
      models: uniqueModels([...selectedModels, model]),
      protocols: { ...(config.protocols || {}), [model]: config.protocols?.[model] || config.apiProtocol || 'openai-messages' },
    });
    setManualModel('');
  };

  const removeModel = (model: string) => {
    const remaining = selectedModels.filter(item => item !== model);
    const protocols = { ...(config.protocols || {}) };
    delete protocols[model];
    onChange({
      model: config.model === model ? remaining[0] || '' : config.model,
      models: remaining,
      protocols,
    });
  };

  const clearSelectedModels = () => {
    if (selectedModels.length === 0) return;
    if (!window.confirm(`清空语言模型组已添加的 ${selectedModels.length} 个模型？API Key 和 Base URL 会保留。`)) return;
    onChange({ model: '', models: [], protocols: {} });
    toast.success('已清空当前模型列表，保存后生效');
  };

  const discoverModels = async () => {
    if (!config.baseUrl.trim()) {
      toast.error('请先填写 Base URL');
      return;
    }
    if (!config.apiKey.trim() && (!config.apiKeyConfigured || config.clearApiKey === true)) {
      toast.error('请先填写 API Key');
      return;
    }
    const version = ++discoveryVersion.current;
    setDiscovering(true);
    try {
      const result = await discoverAdminLanguageModels(config.group || 'language', {
        apiKey: config.apiKey,
        baseUrl: config.baseUrl.trim(),
        apiProtocol: config.apiProtocol,
      });
      const discovered = uniqueModels(result.models
        .filter(model => typeof model === 'string' && model.trim().length > 0)
        .map(model => model.trim()));
      if (version !== discoveryVersion.current) return;
      setDiscoveredModels(discovered);
      setKnownModels(current => uniqueModels([...current, ...discovered]));
      toast.success(discovered.length > 0 ? `发现 ${discovered.length} 个模型` : '连接成功，未发现可用模型');
    } catch (error) {
      if (version !== discoveryVersion.current) return;
      const responseData = axios.isAxiosError(error) ? error.response?.data as { error?: unknown } | undefined : undefined;
      toast.error(typeof responseData?.error === 'string' ? responseData.error : '获取模型失败');
    } finally {
      if (version === discoveryVersion.current) setDiscovering(false);
    }
  };

  return (
    <section className="card w-full max-w-3xl space-y-5 p-5 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border/60 pb-4">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-md" style={{ color: accent, background: `${accent}18` }}>
            <Sparkles size={16} />
          </span>
          <h3 className="text-base font-semibold text-white">语言模型</h3>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={clearSelectedModels}
            disabled={selectedModels.length === 0 || saving}
            className="btn-ghost flex items-center gap-1.5 px-3 py-1.5 text-xs text-red-400 disabled:opacity-40"
            title="只清空已添加模型，保留 API Key 和 Base URL"
          >
            <Trash2 size={13} />一键清空模型
          </button>
          <span className={`rounded-full border px-2.5 py-1 text-[11px] ${config.apiKeyConfigured ? 'border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-300' : 'border-amber-500/25 bg-amber-500/[0.08] text-amber-300'}`}>
            {config.apiKeyConfigured ? '已配置' : '待配置'}
          </span>
        </div>
      </header>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>API Key</label>
          <input
            className="input-field text-sm font-mono"
            type="password"
            autoComplete="new-password"
            placeholder={config.apiKeyConfigured ? '留空保持现有密钥' : '输入 API Key'}
            value={config.apiKey}
            onChange={event => {
              onChange({ apiKey: event.target.value, ...(event.target.value.trim() ? { clearApiKey: false } : {}) });
              resetDiscovery();
            }}
          />
        </div>
        <div className="min-w-0">
          <label className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>Base URL</label>
          <input
            className="input-field text-sm font-mono"
            placeholder="https://api.example.com/v1"
            value={config.baseUrl}
            onChange={event => {
              onChange({ baseUrl: event.target.value });
              resetDiscovery();
            }}
          />
        </div>
        <div className="min-w-0">
          <label className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>默认调用协议</label>
          <select
            className="input-field w-full cursor-pointer text-sm"
            value={config.apiProtocol || 'openai-messages'}
            onChange={event => {
              const apiProtocol = event.target.value as LanguageApiProtocol;
              onChange({ apiProtocol });
              resetDiscovery();
            }}
          >
            {LANGUAGE_API_PROTOCOL_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
      </div>

      <div className="border-t border-surface-border/60 pt-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium" style={{ color: '#dea970' }}>语言模型选择</span>
          <div className="flex items-center gap-3 text-xs" style={{ color: '#8b6844' }}>
            <span>已添加 {selectedModels.length}/500 个</span>
            {discoveredModels && <span className="text-emerald-400">本次发现 {discoveredModels.length} 个</span>}
            <button type="button" onClick={clearSelectedModels} disabled={selectedModels.length === 0 || saving} className="text-[11px] text-red-400 disabled:opacity-40" title="只清空已添加模型，保留 API Key 和 Base URL">一键清空模型</button>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="min-w-0">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label className="block text-xs font-medium" style={{ color: '#dea970' }}>添加模型</label>
              <button type="button" onClick={() => void discoverModels()} disabled={discovering || saving} className="flex items-center gap-1 text-xs disabled:cursor-not-allowed disabled:opacity-50" style={{ color: accent }}>
                {discovering ? <RefreshCw size={12} className="animate-spin" /> : <Wifi size={12} />}
                {discovering ? '获取中' : '获取模型'}
              </button>
            </div>
            <select className="input-field w-full cursor-pointer text-sm font-mono disabled:cursor-not-allowed disabled:opacity-50" value="" disabled={selectableModels.length === 0 || selectedModels.length >= 500} onChange={event => addModel(event.target.value)}>
              <option value="">{knownModels.length === 0 ? '请先获取模型或手动添加' : selectableModels.length === 0 ? '可用模型已全部添加' : '选择要添加的模型'}</option>
              {selectableModels.map(model => <option key={model} value={model}>{model}{discoveredModels !== null && !discoveredModels.includes(model) ? '（已配置）' : ''}</option>)}
            </select>
          </div>
          <div className="min-w-0">
            <label className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>默认模型</label>
            <select className="input-field w-full cursor-pointer text-sm font-mono disabled:cursor-not-allowed disabled:opacity-50" value={config.model} disabled={selectedModels.length === 0} onChange={event => onChange({ model: event.target.value })}>
              {selectedModels.length === 0 && <option value="">请先添加模型</option>}
              {selectedModels.map(model => <option key={model} value={model}>{model}</option>)}
            </select>
          </div>
        </div>
        <div className="mt-3 flex gap-2">
          <input className="input-field min-w-0 flex-1 py-1.5 text-xs font-mono" value={manualModel} onChange={event => setManualModel(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addModel(manualModel); } }} placeholder="手动添加模型 ID" maxLength={128} />
          <button type="button" onClick={() => addModel(manualModel)} className="btn-ghost px-3 text-xs" title="添加模型" aria-label="添加模型"><Plus size={14} /></button>
        </div>
        {selectedModels.length > 0 && <div className="mt-4 space-y-2 border-t border-surface-border/60 pt-3">
          <span className="block text-xs" style={{ color: '#dea970' }}>已添加模型</span>
          {selectedModels.map(model => <div key={model} className="flex flex-wrap items-center gap-3 rounded-md border border-surface-border/55 px-3 py-2 text-xs">
            <span className="min-w-0 flex-1 break-all font-mono" style={{ color: '#f0dfc0' }}>{model}</span>
            {config.model === model && <span className="shrink-0 text-[11px]" style={{ color: accent }}>默认</span>}
            <select
              className="input-field h-8 w-[210px] shrink-0 py-0 text-[11px]"
              value={config.protocols?.[model] || config.apiProtocol || 'openai-messages'}
              onChange={event => onChange({
                protocols: { ...(config.protocols || {}), [model]: event.target.value as LanguageApiProtocol },
              })}
            >
              {LANGUAGE_API_PROTOCOL_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <button type="button" onClick={() => removeModel(model)} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-red-400 transition-colors hover:bg-red-950/30 hover:text-red-300" aria-label={`移除模型 ${model}`} title="移除模型"><Trash2 size={13} /></button>
          </div>)}
        </div>}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-surface-border/60 pt-4">
        {config.apiKeyConfigured ? (
          <label className="flex cursor-pointer items-center gap-2 text-xs" style={{ color: '#a89070' }}>
            <input
              type="checkbox"
              checked={config.clearApiKey === true}
              onChange={event => onChange({ clearApiKey: event.target.checked })}
              className="h-4 w-4 accent-[#c9874c]"
            />
            清除已保存密钥
          </label>
        ) : <span />}
        <button type="button" onClick={onSave} disabled={saving} className="btn-primary flex min-h-10 items-center gap-2 px-4 text-sm disabled:opacity-60">
          {saving ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}
          保存配置
        </button>
      </div>
    </section>
  );
}

function ProductSuitePresetEditor({
  initial,
  onSaved,
  onDeleted,
}: {
  initial: ProductSuitePreset | null;
  onSaved: (preset: ProductSuitePreset) => void;
  onDeleted: (id: string) => void;
}) {
  const [draft, setDraft] = useState<ProductSuitePreset>(initial || blankSuitePreset());
  const [saving, setSaving] = useState(false);
  const [generatingTemplates, setGeneratingTemplates] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const editorVersion = useRef(0);
  const previousInitial = useRef(initial);

  if (previousInitial.current !== initial) {
    previousInitial.current = initial;
    editorVersion.current += 1;
  }

  useEffect(() => {
    setDraft(initial || blankSuitePreset());
    setSaving(false);
    setGeneratingTemplates(false);
  }, [initial]);

  const update = (patch: Partial<ProductSuitePreset>) => setDraft(current => ({ ...current, ...patch }));

  const addReferences = async (files: FileList | null) => {
    if (!files?.length) return;
    const version = editorVersion.current;
    const available = 4 - draft.referenceImages.length;
    if (available <= 0) {
      toast.error('每个店铺最多保留 4 张参考图');
      return;
    }
    try {
      const images = await Promise.all(Array.from(files).slice(0, available).map(readReferenceImageFile));
      if (version !== editorVersion.current) return;
      setDraft(current => ({
        ...current,
        referenceImages: [...current.referenceImages, ...images].slice(0, 4),
      }));
      if (files.length > available) toast(`仅添加了前 ${available} 张参考图`);
    } catch (error) {
      if (version === editorVersion.current) {
        toast.error(error instanceof Error ? error.message : '参考图读取失败');
      }
    }
  };

  const updateTemplate = (index: number, patch: Partial<ProductSuitePromptItem>) => {
    update({ templates: draft.templates.map((template, current) => current === index ? { ...template, ...patch } : template) });
  };

  const addTemplate = () => update({ templates: [...draft.templates, {
    imageType: draft.templates.some(template => template.imageType === 'main') ? 'sub' : 'main',
    scene: '新分镜', goal: '待定义电商用途',
    prompt: '待生成商品，保留商品实际外观、比例、颜色、材质与可见细节，商业产品摄影。',
    negativePrompt: '不要文字、Logo、水印、价格标签、替换商品主体。', size: '1024x1024',
  }] });

  const save = async () => {
    if (!draft.name.trim()) {
      toast.error('请填写目标店铺名称');
      return;
    }
    if (draft.referenceImages.length === 0) {
      toast.error('请至少上传一张店铺参考图');
      return;
    }
    const version = editorVersion.current;
    const wasExisting = Boolean(draft.id);
    const payload = suitePresetPayload(draft);
    setSaving(true);
    try {
      const saved = draft.id
        ? await updateProductSuitePreset(draft.id, payload)
        : await createProductSuitePreset(payload);
      onSaved(saved);
      if (version !== editorVersion.current) return;
      setDraft(saved);
      toast.success(wasExisting ? '店铺预设已保存' : '目标店铺已创建');
    } catch (error) {
      if (version === editorVersion.current) {
        toast.error(error instanceof Error ? error.message : '保存失败');
      }
    } finally {
      if (version === editorVersion.current) setSaving(false);
    }
  };

  const generateTemplates = async () => {
    if (!draft.id) {
      toast.error('请先保存店铺与参考图');
      return;
    }
    if (suitePresetFingerprint(draft) !== suitePresetFingerprint(initial)) {
      toast.error('当前店铺有未保存的更改，请先保存再生成模板');
      return;
    }
    const version = editorVersion.current;
    setGeneratingTemplates(true);
    try {
      const saved = await generateProductSuitePresetTemplates(draft.id, 10);
      onSaved(saved);
      if (version !== editorVersion.current) return;
      setDraft(saved);
      toast.success('已生成 1 条主图和 9 条子图模板');
    } catch (error) {
      if (version === editorVersion.current) {
        toast.error(error instanceof Error ? error.message : '通用模板生成失败');
      }
    } finally {
      if (version === editorVersion.current) setGeneratingTemplates(false);
    }
  };

  const remove = async () => {
    if (!draft.id || !confirm(`确定删除「${draft.name}」及其参考图吗？`)) return;
    const version = editorVersion.current;
    const removedId = draft.id;
    try {
      await deleteProductSuitePreset(removedId);
      onDeleted(removedId);
      if (version === editorVersion.current) toast.success('店铺预设已删除');
    } catch (error) {
      if (version === editorVersion.current) {
        toast.error(error instanceof Error ? error.message : '删除失败');
      }
    }
  };

  return (
    <section className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border/60 pb-4">
        <div>
          <p className="text-xs font-medium" style={{ color: '#c9874c' }}>{draft.id ? '店铺预设' : '新增店铺'}</p>
          <h2 className="mt-1 text-xl font-semibold text-white">{draft.name || '未命名目标店铺'}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {draft.id && <button type="button" onClick={remove} disabled={saving || generatingTemplates} className="flex h-10 w-10 items-center justify-center rounded-md border border-red-500/25 text-red-400 hover:bg-red-950/30 disabled:cursor-not-allowed disabled:opacity-50" aria-label="删除店铺预设" title="删除店铺预设"><Trash2 size={15} /></button>}
          <button type="button" onClick={() => void save()} disabled={saving || generatingTemplates} className="btn-primary flex min-h-10 items-center gap-2 px-4 text-sm disabled:opacity-60">
            {saving ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}{draft.id ? '保存更改' : '创建店铺'}
          </button>
        </div>
      </div>

      <fieldset disabled={saving || generatingTemplates} className="min-w-0 space-y-5 border-0 p-0 disabled:opacity-70">
      <div className="grid gap-4 xl:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>目标店铺名称</span>
          <input value={draft.name} onChange={event => update({ name: event.target.value })} maxLength={80} className="input-field text-sm" placeholder="例如：北美品牌旗舰店、独立站夏季系列" />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>基础平台</span>
          <select value={draft.platform} onChange={event => update({ platform: event.target.value as ProductSuitePlatform })} className="input-field w-full cursor-pointer text-sm">
            {SUITE_PLATFORM_GROUPS.map(group => <optgroup key={group.label} label={group.label}>{group.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</optgroup>)}
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-4 border-y border-surface-border/55 py-4 text-sm" style={{ color: '#dea970' }}>
        <span className="text-xs font-medium">目标市场</span>
        <label className="flex cursor-pointer items-center gap-2"><input type="radio" checked={draft.region === 'domestic'} onChange={() => update({ region: 'domestic' })} className="accent-[#c9874c]" />国内</label>
        <label className="flex cursor-pointer items-center gap-2"><input type="radio" checked={draft.region === 'overseas'} onChange={() => update({ region: 'overseas' })} className="accent-[#c9874c]" />海外</label>
        <label className="ml-auto flex cursor-pointer items-center gap-2"><input type="checkbox" checked={draft.isActive} onChange={event => update({ isActive: event.target.checked })} className="h-4 w-4 accent-[#c9874c]" />用户侧可选</label>
      </div>

      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
          <div><p className="text-sm font-medium text-white">店铺参考图组</p><p className="mt-1 text-xs" style={{ color: '#8b6844' }}>用于沉淀此店铺的构图、光线和视觉语言，最多 4 张。</p></div>
          <span className="text-xs" style={{ color: '#a89070' }}>{draft.referenceImages.length}/4</span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {draft.referenceImages.map((image, index) => <div key={`${image.slice(-28)}-${index}`} className="group relative overflow-hidden rounded-md border border-surface-border/70 bg-black/15">
            <img src={image} alt={`店铺参考图 ${index + 1}`} className="aspect-square w-full object-cover" />
            <button type="button" onClick={() => update({ referenceImages: draft.referenceImages.filter((_, current) => current !== index) })} className="admin-media-action absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-md bg-black/70 text-white opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100" aria-label={`删除参考图 ${index + 1}`} title="删除参考图"><Trash2 size={13} /></button>
          </div>)}
          {draft.referenceImages.length < 4 && <button type="button" onClick={() => inputRef.current?.click()} className="flex aspect-square flex-col items-center justify-center gap-2 rounded-md border border-dashed border-surface-border/80 text-xs transition-colors hover:border-[#c9874c] hover:bg-white/5" style={{ color: '#a89070' }}><UploadCloud size={18} style={{ color: '#c9874c' }} />添加参考图</button>}
        </div>
        <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden" onChange={event => { void addReferences(event.target.files); event.target.value = ''; }} />
      </div>

      <div className="border-t border-surface-border/55 pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><p className="text-sm font-medium text-white">平台 / 店铺提示词模板组</p><p className="mt-1 text-xs" style={{ color: '#8b6844' }}>基于店铺参考图沉淀视觉语言。第一条应为主图，其余用于子图，用户侧会适配到实际产品图。</p></div>
          <div className="flex gap-2">
            <button type="button" onClick={addTemplate} disabled={draft.templates.length >= 12 || generatingTemplates} className="flex h-9 w-9 items-center justify-center rounded-md border border-surface-border/70 hover:border-[#c9874c] disabled:opacity-50" style={{ color: '#dea970' }} aria-label="新增模板" title="新增模板"><Plus size={15} /></button>
            <button type="button" onClick={() => void generateTemplates()} disabled={!draft.id || generatingTemplates || saving} className="flex min-h-9 items-center gap-2 rounded-md border border-[rgba(201,135,76,0.45)] px-3 text-xs transition-colors hover:bg-[rgba(201,135,76,0.12)] disabled:cursor-not-allowed disabled:opacity-50" style={{ color: '#e8c37a' }}>
              {generatingTemplates ? <RefreshCw size={14} className="animate-spin" /> : <Sparkles size={14} />}{generatingTemplates ? '生成中' : 'AI 生成模板组'}
            </button>
          </div>
        </div>
        {draft.templates.length === 0 ? <div className="mt-4 border border-dashed border-surface-border/70 px-4 py-8 text-center text-sm" style={{ color: '#8b6844' }}>保存店铺参考图后，可一键生成 1 条主图和 9 条子图模板；也可使用右上角按钮手动新增。</div> : <div className="mt-4 space-y-4">
          {draft.templates.map((template, index) => <article key={`${template.scene}-${index}`} className="border border-surface-border/65 p-4" style={{ background: 'var(--theme-panel-strong)' }}>
            <div className="mb-3 flex items-center justify-between gap-3"><span className="text-xs font-semibold" style={{ color: '#c9874c' }}>模板 {String(index + 1).padStart(2, '0')}</span><button type="button" onClick={() => update({ templates: draft.templates.filter((_, current) => current !== index) })} className="flex h-8 w-8 items-center justify-center rounded-md text-red-400 hover:bg-red-950/30" aria-label={`删除模板 ${index + 1}`} title="删除模板"><Trash2 size={14} /></button></div>
            <div className="grid gap-3 md:grid-cols-[130px_minmax(0,0.8fr)_minmax(0,1.2fr)_150px]">
              <label><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>图片角色</span><select value={template.imageType} onChange={event => updateTemplate(index, { imageType: event.target.value as ProductSuitePromptItem['imageType'] })} className="input-field w-full text-xs"><option value="main">主图 · 点击率</option><option value="sub">子图 · 转化率</option></select></label>
              <label><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>分镜名</span><input value={template.scene} onChange={event => updateTemplate(index, { scene: event.target.value })} maxLength={80} className="input-field text-xs" /></label>
              <label><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>电商用途</span><input value={template.goal} onChange={event => updateTemplate(index, { goal: event.target.value })} maxLength={160} className="input-field text-xs" /></label>
              <label><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>画幅</span><select value={template.size} onChange={event => updateTemplate(index, { size: event.target.value as ProductSuitePromptItem['size'] })} className="input-field w-full text-xs"><option value="1024x1024">方形</option><option value="1792x1024">横版</option><option value="1024x1792">竖版</option></select></label>
            </div>
            <label className="mt-3 block"><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>正向提示词</span><textarea value={template.prompt} onChange={event => updateTemplate(index, { prompt: event.target.value })} maxLength={4000} className="input-field min-h-24 resize-y text-xs leading-5" /></label>
            <label className="mt-3 block"><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>负向提示词</span><textarea value={template.negativePrompt} onChange={event => updateTemplate(index, { negativePrompt: event.target.value })} maxLength={2000} className="input-field min-h-16 resize-y text-xs leading-5" /></label>
          </article>)}
        </div>}
      </div>
      </fieldset>
    </section>
  );
}

function CategoryTemplateList({
  templates,
  onChange,
  onRemove,
}: {
  templates: ProductSuitePromptItem[];
  onChange: (index: number, patch: Partial<ProductSuitePromptItem>) => void;
  onRemove: (index: number) => void;
}) {
  return (
    <div className="space-y-4">
      {templates.map((template, index) => (
        <article key={index} className="border border-surface-border/65 p-4" style={{ background: 'var(--theme-panel-strong)' }}>
          <div className="mb-3 flex items-center justify-between gap-3">
            <span className="text-xs font-semibold" style={{ color: '#c9874c' }}>模板 {String(index + 1).padStart(2, '0')}</span>
            <button type="button" onClick={() => onRemove(index)} disabled={templates.length === 1} className="flex h-8 w-8 items-center justify-center rounded-md text-red-400 hover:bg-red-950/30 disabled:opacity-40" aria-label={`删除模板 ${index + 1}`} title="删除模板"><Trash2 size={14} /></button>
          </div>
          <div className="grid gap-3 md:grid-cols-[130px_minmax(0,0.8fr)_minmax(0,1.2fr)_150px]">
            <label><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>图片角色</span><select value={template.imageType} onChange={event => onChange(index, { imageType: event.target.value as ProductSuitePromptItem['imageType'] })} className="input-field w-full text-xs"><option value="main">主图 · 点击率</option><option value="sub">子图 · 转化率</option></select></label>
            <label><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>分镜名</span><input value={template.scene} onChange={event => onChange(index, { scene: event.target.value })} maxLength={80} className="input-field text-xs" /></label>
            <label><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>电商用途</span><input value={template.goal} onChange={event => onChange(index, { goal: event.target.value })} maxLength={160} className="input-field text-xs" /></label>
            <label><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>画幅</span><select value={template.size} onChange={event => onChange(index, { size: event.target.value as ProductSuitePromptItem['size'] })} className="input-field w-full text-xs"><option value="1024x1024">方形</option><option value="1792x1024">横版</option><option value="1024x1792">竖版</option></select></label>
          </div>
          <label className="mt-3 block"><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>正向提示词</span><textarea value={template.prompt} onChange={event => onChange(index, { prompt: event.target.value })} maxLength={4000} className="input-field min-h-24 resize-y text-xs leading-5" /></label>
          <label className="mt-3 block"><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>负向提示词</span><textarea value={template.negativePrompt} onChange={event => onChange(index, { negativePrompt: event.target.value })} maxLength={2000} className="input-field min-h-16 resize-y text-xs leading-5" /></label>
        </article>
      ))}
    </div>
  );
}

function ProductCategoryPresetEditor({
  initial,
  onSaved,
  onDeleted,
}: {
  initial: ProductCategoryPreset | null;
  onSaved: (preset: ProductCategoryPreset) => void;
  onDeleted: (id: string) => void;
}) {
  const [draft, setDraft] = useState<ProductCategoryPreset>(initial || blankCategoryPreset());
  const [saving, setSaving] = useState(false);

  useEffect(() => { setDraft(initial || blankCategoryPreset()); }, [initial]);

  const update = (patch: Partial<ProductCategoryPreset>) => setDraft(current => ({ ...current, ...patch }));
  const updateTemplate = (index: number, patch: Partial<ProductSuitePromptItem>) => {
    update({ templates: draft.templates.map((template, current) => current === index ? { ...template, ...patch } : template) });
  };
  const addTemplate = () => update({ templates: [...draft.templates, createCategoryTemplate(draft.templates)] });
  const updateSubcategory = (id: string, patch: Partial<ProductSubcategoryPreset>) => {
    update({ subcategories: draft.subcategories.map(item => item.id === id ? { ...item, ...patch } : item) });
  };
  const addSubcategory = () => {
    if (draft.subcategories.length >= 30) return;
    const subcategory: ProductSubcategoryPreset = {
      id: createSubcategoryId(),
      name: `二级分类 ${draft.subcategories.length + 1}`,
      templates: [createCategoryTemplate([])],
    };
    update({ subcategories: [...draft.subcategories, subcategory] });
  };
  const updateSubcategoryTemplate = (subcategoryId: string, index: number, patch: Partial<ProductSuitePromptItem>) => {
    const subcategory = draft.subcategories.find(item => item.id === subcategoryId);
    if (!subcategory) return;
    updateSubcategory(subcategoryId, {
      templates: subcategory.templates.map((template, current) => current === index ? { ...template, ...patch } : template),
    });
  };
  const addSubcategoryTemplate = (subcategoryId: string) => {
    const subcategory = draft.subcategories.find(item => item.id === subcategoryId);
    if (!subcategory || subcategory.templates.length >= 12) return;
    updateSubcategory(subcategoryId, {
      templates: [...subcategory.templates, createCategoryTemplate(subcategory.templates)],
    });
  };

  const save = async () => {
    if (!draft.name.trim()) {
      toast.error('请填写一级分类名称');
      return;
    }
    if (draft.templates.length === 0) {
      toast.error('请至少保留一条分类提示词模板');
      return;
    }
    if (draft.subcategories.some(item => !item.name.trim() || item.templates.length === 0)) {
      toast.error('请填写二级分类名称，并至少保留一条提示词模板');
      return;
    }
    const subcategoryNames = draft.subcategories.map(item => item.name.trim().toLowerCase());
    if (new Set(subcategoryNames).size !== subcategoryNames.length) {
      toast.error('同一一级分类下的二级分类名称不能重复');
      return;
    }
    const payload: ProductCategoryPresetPayload = {
      name: draft.name.trim(), templates: draft.templates,
      subcategories: draft.subcategories.map(item => ({ ...item, name: item.name.trim() })),
      isActive: draft.isActive,
    };
    setSaving(true);
    try {
      const saved = draft.id
        ? await updateProductCategoryPreset(draft.id, payload)
        : await createProductCategoryPreset(payload);
      setDraft(saved);
      onSaved(saved);
      toast.success(draft.id ? '分类模板已保存' : '一级分类模板已创建');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!draft.id || !confirm(`确定删除一级分类模板「${draft.name}」吗？`)) return;
    try {
      await deleteProductCategoryPreset(draft.id);
      onDeleted(draft.id);
      toast.success('分类模板已删除');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除失败');
    }
  };

  return (
    <section className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border/60 pb-4">
        <div>
          <p className="text-xs font-medium" style={{ color: '#c9874c' }}>{draft.id ? '一级分类模板' : '新增一级分类'}</p>
          <h2 className="mt-1 text-xl font-semibold text-white">{draft.name || '未命名一级分类'}</h2>
        </div>
        <div className="flex items-center gap-2">
          {draft.id && <button type="button" onClick={() => void remove()} className="flex h-10 w-10 items-center justify-center rounded-md border border-red-500/25 text-red-400 hover:bg-red-950/30" aria-label="删除一级分类模板" title="删除一级分类模板"><Trash2 size={15} /></button>}
          <button type="button" onClick={() => void save()} disabled={saving} className="btn-primary flex min-h-10 items-center gap-2 px-4 text-sm disabled:opacity-60">
            {saving ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}{draft.id ? '保存更改' : '创建分类模板'}
          </button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>一级分类名称</span>
          <input value={draft.name} onChange={event => update({ name: event.target.value })} maxLength={60} className="input-field text-sm" placeholder="例如：服饰鞋包、家居用品、数码电器" />
        </label>
        <label className="flex cursor-pointer items-center gap-2 pb-2 text-sm" style={{ color: '#dea970' }}><input type="checkbox" checked={draft.isActive} onChange={event => update({ isActive: event.target.checked })} className="h-4 w-4 accent-[#c9874c]" />用户侧可选</label>
      </div>

      <div className="border-t border-surface-border/55 pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><p className="text-sm font-medium text-white">分类提示词模板组</p><p className="mt-1 text-xs" style={{ color: '#8b6844' }}>为这个一级分类预设主图表现与真实使用场景。生成时会与平台 / 店铺模板共同生效。</p></div>
          <button type="button" onClick={addTemplate} disabled={draft.templates.length >= 12} className="flex h-9 w-9 items-center justify-center rounded-md border border-surface-border/70 hover:border-[#c9874c] disabled:opacity-50" style={{ color: '#dea970' }} aria-label="新增分类模板" title="新增分类模板"><Plus size={15} /></button>
        </div>
        <div className="mt-4">
          <CategoryTemplateList
            templates={draft.templates}
            onChange={updateTemplate}
            onRemove={index => update({ templates: draft.templates.filter((_, current) => current !== index) })}
          />
        </div>
      </div>

      <div className="border-t border-surface-border/55 pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><p className="text-sm font-medium text-white">二级分类与专属模板</p><p className="mt-1 text-xs" style={{ color: '#8b6844' }}>每个二级分类可维护独立的主图与子图方向，用户选择后会叠加一级分类模板。</p></div>
          <button type="button" onClick={addSubcategory} disabled={draft.subcategories.length >= 30} className="flex h-9 w-9 items-center justify-center rounded-md border border-surface-border/70 hover:border-[#67d7c4] disabled:opacity-50" style={{ color: '#8ee7d7' }} aria-label="新增二级分类" title="新增二级分类"><Plus size={15} /></button>
        </div>

        {draft.subcategories.length === 0 ? (
          <div className="mt-4 border-l-2 border-surface-border/70 px-4 py-3 text-xs leading-5" style={{ color: '#8b6844' }}>当前没有二级分类。</div>
        ) : (
          <div className="mt-5 space-y-8">
            {draft.subcategories.map((subcategory, subcategoryIndex) => (
              <section key={subcategory.id} className="border-l-2 border-[rgba(103,215,196,0.35)] pl-4">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="min-w-[220px] flex-1">
                    <span className="mb-1.5 block text-xs font-medium" style={{ color: '#67d7c4' }}>二级分类 {String(subcategoryIndex + 1).padStart(2, '0')}</span>
                    <input value={subcategory.name} onChange={event => updateSubcategory(subcategory.id, { name: event.target.value })} maxLength={60} className="input-field text-sm" placeholder="例如：连衣裙、运动鞋、智能手表" />
                  </label>
                  <button type="button" onClick={() => update({ subcategories: draft.subcategories.filter(item => item.id !== subcategory.id) })} className="flex h-10 w-10 items-center justify-center rounded-md text-red-400 hover:bg-red-950/30" aria-label={`删除二级分类 ${subcategory.name}`} title="删除二级分类"><Trash2 size={15} /></button>
                </div>

                <div className="mb-4 mt-4 flex items-center justify-between gap-3 border-t border-surface-border/50 pt-4">
                  <span className="text-xs" style={{ color: '#a89070' }}>{subcategory.templates.length} 条专属提示词模板</span>
                  <button type="button" onClick={() => addSubcategoryTemplate(subcategory.id)} disabled={subcategory.templates.length >= 12} className="flex h-9 w-9 items-center justify-center rounded-md border border-surface-border/70 hover:border-[#c9874c] disabled:opacity-50" style={{ color: '#dea970' }} aria-label={`为 ${subcategory.name} 新增模板`} title="新增二级分类模板"><Plus size={15} /></button>
                </div>
                <CategoryTemplateList
                  templates={subcategory.templates}
                  onChange={(index, patch) => updateSubcategoryTemplate(subcategory.id, index, patch)}
                  onRemove={index => updateSubcategory(subcategory.id, { templates: subcategory.templates.filter((_, current) => current !== index) })}
                />
              </section>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

type AdminDateRange = { start: string; end: string };
const dateInputValue = (date: Date) => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
const recentDateRange = (days: number): AdminDateRange => {
  const end = new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - (days - 1));
  return { start: dateInputValue(start), end: dateInputValue(end) };
};

function DateRangeControl({ value, onChange, onApply, loading }: { value: AdminDateRange; onChange: (range: AdminDateRange) => void; onApply: () => void; loading: boolean }) {
  const presets = [{ label: '今天', days: 1 }, { label: '7天', days: 7 }, { label: '14天', days: 14 }, { label: '30天', days: 30 }, { label: '90天', days: 90 }];
  return <div className="flex flex-wrap items-center gap-2">
    {presets.map(item => <button key={item.days} type="button" className="btn-ghost h-9 px-3 text-xs" onClick={() => { const range = recentDateRange(item.days); onChange(range); }}>{item.label}</button>)}
    <input type="date" value={value.start} max={value.end} onChange={event => onChange({ ...value, start: event.target.value })} className="input-field h-9 w-[145px] text-xs" aria-label="开始日期" />
    <span className="text-xs" style={{ color: 'var(--theme-text-muted)' }}>至</span>
    <input type="date" value={value.end} min={value.start} max={dateInputValue(new Date())} onChange={event => onChange({ ...value, end: event.target.value })} className="input-field h-9 w-[145px] text-xs" aria-label="结束日期" />
    <button type="button" className="btn-primary h-9 px-4 text-xs" disabled={loading || !value.start || !value.end || value.start > value.end} onClick={onApply}>{loading ? '统计中...' : '应用时间'}</button>
  </div>;
}

// ─── Main Dashboard ───────────────────────────────────────────────────────────
export function AdminDashboard({ embedded = false }: { embedded?: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: Tab = isTab(searchParams.get('tab')) ? searchParams.get('tab') as Tab : 'overview';
  const [dashData, setDashData]   = useState<DashboardStats>({});
  const [modelTrends, setModelTrends] = useState<ModelTrendResponse | null>(null);
  const [dateRange, setDateRange] = useState<AdminDateRange>(() => recentDateRange(30));
  const [appliedDateRange, setAppliedDateRange] = useState<AdminDateRange>(() => recentDateRange(30));
  const [wastePreview, setWastePreview] = useState<WasteImagePreview | null>(null);
  const [cleaningWaste, setCleaningWaste] = useState(false);
  const [outboundProxy, setOutboundProxy] = useState<OutboundProxyConfig>({ url: '', username: '', enabled: false, passwordConfigured: false });
  const [outboundProxyPassword, setOutboundProxyPassword] = useState('');
  const [showOutboundProxyPassword, setShowOutboundProxyPassword] = useState(false);
  const [savingOutboundProxy, setSavingOutboundProxy] = useState(false);
  const [testingOutboundProxy, setTestingOutboundProxy] = useState(false);
  const [logs, setLogs]           = useState<unknown[]>([]);
  const [logsPage, setLogsPage]   = useState(1);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsTotalPages, setLogsTotalPages] = useState(1);
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [accountUsage, setAccountUsage] = useState<AccountUsagePage>({ items: [], total: 0, page: 1, totalPages: 1 });
  const [accountSearch, setAccountSearch] = useState('');
  const [modelUsage, setModelUsage] = useState<ModelUsageResponse | null>(null);
  const [selectedModelKey, setSelectedModelKey] = useState('');
  const [loadingModelUsage, setLoadingModelUsage] = useState(false);
  const [accountEdits, setAccountEdits] = useState<Record<string, { dailyGenerationQuota: string; isActive: boolean }>>({});
  const [newUserUsername, setNewUserUsername] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserQuota, setNewUserQuota] = useState('50');
  const [savingAccount, setSavingAccount] = useState<string | null>(null);
  const [passwordUser, setPasswordUser] = useState<AccountUsagePage['items'][number] | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('');
  const [suitePresets, setSuitePresets] = useState<ProductSuitePreset[]>([]);
  const [selectedSuitePresetId, setSelectedSuitePresetId] = useState<string | null>(null);
  const [categoryPresets, setCategoryPresets] = useState<ProductCategoryPreset[]>([]);
  const [selectedCategoryPresetId, setSelectedCategoryPresetId] = useState<string | null>(null);
  const [presetEditor, setPresetEditor] = useState<'platform' | 'category'>('platform');
  const [siteConf, setSiteConf]   = useState<Record<string, string>>({});
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const [loading, setLoading]     = useState(false);
  const [adminCurrentPassword, setAdminCurrentPassword] = useState('');
  const [adminNewPassword, setAdminNewPassword] = useState('');
  const [adminNewPasswordConfirm, setAdminNewPasswordConfirm] = useState('');
  const [changingAdminPassword, setChangingAdminPassword] = useState(false);
  const [savingDefaultModel, setSavingDefaultModel] = useState(false);
  const [customProviderDraft, setCustomProviderDraft] = useState<ProviderRow | null>(null);
  const [apiModelGroup, setApiModelGroup] = useState<ApiModelGroup>('image');
  const [languageModel, setLanguageModel] = useState<AdminLanguageModelConfig>({
    group: 'language', apiKey: '', apiKeyConfigured: false, model: '', models: [], baseUrl: '', apiProtocol: 'openai-messages', protocols: {},
  });
  const [languageCatalog, setLanguageCatalog] = useState<AdminLanguageProviderCatalog>({ providers: [], defaultModel: '', models: [], labels: {} });
  const [languageProviderDraft, setLanguageProviderDraft] = useState<ProviderRow | null>(null);
  const [savingLanguageDefault, setSavingLanguageDefault] = useState(false);
  const [savingLanguageGroup, setSavingLanguageGroup] = useState(false);
  const [sub2ApiConfig, setSub2ApiConfig] = useState<Sub2ApiSyncConfig>({
    baseUrl: '', adminKey: '', adminKeyConfigured: false, userId: 1, models: [], catalog: [],
  });
  const [syncingSub2Api, setSyncingSub2Api] = useState(false);
  const [importingSub2Api, setImportingSub2Api] = useState(false);
  const [promptSources, setPromptSources] = useState<PromptLibrarySourceConfig[]>([]);
  const [promptSourceStatuses, setPromptSourceStatuses] = useState<PromptLibrarySourceStatus[]>([]);
  const [promptFetchProxy, setPromptFetchProxy] = useState<PromptLibraryFetchProxyConfig>({ enabled: false, prefix: 'https://ghfast.top/' });
  const [savingPromptSources, setSavingPromptSources] = useState(false);
  const [savingPromptFetchProxy, setSavingPromptFetchProxy] = useState(false);
  const [refreshingPromptSources, setRefreshingPromptSources] = useState(false);
  const [agentSkills, setAgentSkills] = useState<EcommerceSkill[]>([]);
  const [agentSkillUrl, setAgentSkillUrl] = useState('');
  const [importingAgentSkill, setImportingAgentSkill] = useState(false);
  const [editingAgentSkillId, setEditingAgentSkillId] = useState<string | null>(null);
  const [agentSkillDraft, setAgentSkillDraft] = useState('');
  const [savingAgentSkill, setSavingAgentSkill] = useState(false);
  const tabRequestVersion = useRef(0);
  const dirtyAccountIds = useRef(new Set<string>());
  const mediaGroup: MediaModelGroup = apiModelGroup === 'video' ? 'video' : 'image';
  const isGenerationGroup = apiModelGroup === 'image' || apiModelGroup === 'video';

  const mediaProviders = providers.filter(provider => providerBelongsToGroup(provider, mediaGroup));

  const { username, logout } = useAdminStore();
  const logoutUser = useUserStore(state => state.logout);
  const mode = useThemeStore(state => state.mode);
  const navigate = useNavigate();

  const setTab = (nextTab: Tab) => {
    if (nextTab === tab) return;
    tabRequestVersion.current += 1;
    const next = new URLSearchParams(searchParams);
    if (nextTab === 'overview') next.delete('tab');
    else next.set('tab', nextTab);
    setSearchParams(next);
  };

  const loadLogs = async (page = 1) => {
    const requestVersion = ++tabRequestVersion.current;
    setLoading(true);
    try {
      const data = await getLogs({ page, limit: LOG_PAGE_SIZE });
      if (requestVersion !== tabRequestVersion.current) return;
      setLogs(data.items);
      setLogsPage(data.page);
      setLogsTotal(data.total);
      setLogsTotalPages(data.totalPages);
    } catch {
      if (requestVersion === tabRequestVersion.current) toast.error('加载失败');
    } finally {
      if (requestVersion === tabRequestVersion.current) setLoading(false);
    }
  };

  const loadAccountUsage = async (page = 1, search = accountSearch) => {
    const requestVersion = ++tabRequestVersion.current;
    setLoading(true);
    try {
      const accountPage = await getAccountUsage({ page, limit: 20, search: search.trim() || undefined, ...appliedDateRange });
      if (requestVersion !== tabRequestVersion.current) return;
      setAccountUsage(accountPage);
      setAccountEdits(current => {
        const next = { ...current };
        for (const item of accountPage.items) {
          if (!dirtyAccountIds.current.has(item.id) || !current[item.id]) {
            next[item.id] = {
              dailyGenerationQuota: String(item.dailyGenerationQuota),
              isActive: item.isActive,
            };
          }
        }
        return next;
      });
    } catch {
      if (requestVersion === tabRequestVersion.current) toast.error('账户消耗加载失败');
    } finally {
      if (requestVersion === tabRequestVersion.current) setLoading(false);
    }
  };

  const loadModelUsage = async (modelKey?: string) => {
    const requestVersion = ++tabRequestVersion.current;
    setLoadingModelUsage(true);
    try {
      const data = await getModelUsageRankings(modelKey ? { model: modelKey, limit: 100, ...appliedDateRange } : { limit: 100, ...appliedDateRange });
      if (requestVersion !== tabRequestVersion.current) return;
      setModelUsage(data);
      if (!modelKey && data.models.length > 0 && !selectedModelKey) {
        // default select the first model
        const first = `${data.models[0].provider}::${data.models[0].model}`;
        setSelectedModelKey(first);
      }
    } catch {
      if (requestVersion === tabRequestVersion.current) toast.error('加载模型使用数据失败');
    } finally {
      if (requestVersion === tabRequestVersion.current) setLoadingModelUsage(false);
    }
  };

  const applyModelFilter = async (key: string) => {
    setSelectedModelKey(key);
    await loadModelUsage(key);
  };

  useEffect(() => { void loadTab(tab); }, [tab]);

  const loadTab = async (t: Tab) => {
    const requestVersion = ++tabRequestVersion.current;
    setLoading(true);
    try {
      if (t === 'overview') {
        const [d, trends, waste] = await Promise.all([
          getDashboard(appliedDateRange),
          getModelTrends(appliedDateRange),
          getWasteImages().catch(() => null),
        ]);
        if (requestVersion !== tabRequestVersion.current) return;
        setDashData(d);
        setModelTrends(trends);
        if (waste) setWastePreview(waste);
      } else if (t === 'accounts') {
        const search = accountSearch.trim() || undefined;
        const modelKey = selectedModelKey || undefined;
        const [accountPage, modelData] = await Promise.all([
          getAccountUsage({ page: 1, limit: 20, search, ...appliedDateRange }),
          getModelUsageRankings(modelKey ? { model: modelKey, limit: 100, ...appliedDateRange } : { limit: 100, ...appliedDateRange }),
        ]);
        if (requestVersion !== tabRequestVersion.current) return;
        setAccountUsage(accountPage);
        setAccountEdits(current => {
          const next = { ...current };
          for (const item of accountPage.items) {
            if (!dirtyAccountIds.current.has(item.id) || !current[item.id]) {
              next[item.id] = {
                dailyGenerationQuota: String(item.dailyGenerationQuota),
                isActive: item.isActive,
              };
            }
          }
          return next;
        });
        setModelUsage(modelData);
        if (!modelKey && modelData.models.length > 0 && !selectedModelKey) {
          setSelectedModelKey(`${modelData.models[0].provider}::${modelData.models[0].model}`);
        }
      } else if (t === 'logs') {
        await loadLogs(1);
        return;
      } else if (t === 'providers') {
        const [providerData, configData, languageConfig, languageProviders, sub2Api] = await Promise.all([
          getAdminProviders(),
          getSiteConfig(),
          getAdminLanguageModel('language'),
          getAdminLanguageProviders(),
          getSub2ApiSyncConfig(),
        ]);
        if (requestVersion !== tabRequestVersion.current) return;
        setProviders(providerData);
        setSiteConf(configData);
        setLanguageModel({ ...languageConfig, apiProtocol: languageConfig.apiProtocol || 'openai-messages', protocols: languageConfig.protocols || {} });
        setLanguageCatalog(languageProviders);
        setSub2ApiConfig(sub2Api);
      } else if (t === 'prompt-library') {
        const configured = await getAdminPromptLibrarySources();
        if (requestVersion !== tabRequestVersion.current) return;
        setPromptSources(configured.sources);
        setPromptSourceStatuses([]);
        if (configured.fetchProxy) setPromptFetchProxy(configured.fetchProxy);
      } else if (t === 'agent') {
        const configured = await getAdminAgentSkills();
        if (requestVersion !== tabRequestVersion.current) return;
        setAgentSkills(configured.skills);
      } else if (t === 'settings') {
        const [configData, currentStorage, proxy] = await Promise.all([
          getSiteConfig(),
          getStorageInfo().catch(() => null),
          getOutboundProxy().catch(() => null),
        ]);
        if (requestVersion !== tabRequestVersion.current) return;
        setSiteConf(configData);
        if (currentStorage) setStorageInfo(currentStorage);
        if (proxy) {
          setOutboundProxy(proxy);
          setOutboundProxyPassword('');
        }
      }
    } catch {
      if (requestVersion === tabRequestVersion.current) toast.error('加载失败');
    } finally {
      if (requestVersion === tabRequestVersion.current) setLoading(false);
    }
  };

  const updateAccountEdit = (
    item: AccountUsagePage['items'][number],
    patch: Partial<{ dailyGenerationQuota: string; isActive: boolean }>,
  ) => {
    dirtyAccountIds.current.add(item.id);
    setAccountEdits(current => ({
      ...current,
      [item.id]: {
        dailyGenerationQuota: current[item.id]?.dailyGenerationQuota ?? String(item.dailyGenerationQuota),
        isActive: current[item.id]?.isActive ?? item.isActive,
        ...patch,
      },
    }));
  };

  const handleLogout = () => {
    logout();
    logoutUser();
    navigate('/login', { replace: true });
  };

  const handleDownloadAgentSkills = async (skill?: EcommerceSkill) => {
    try {
      const blob = await downloadAdminAgentSkills(skill?.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${skill?.id || 'ecommerce-skills'}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toast.success(skill ? 'Skill 文件已下载' : 'Skill 库已下载');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '下载失败');
    }
  };

  const openAgentSkillEditor = (skill: EcommerceSkill) => {
    setEditingAgentSkillId(skill.id);
    setAgentSkillDraft(JSON.stringify(skill, null, 2));
  };

  const closeAgentSkillEditor = () => {
    if (savingAgentSkill) return;
    setEditingAgentSkillId(null);
    setAgentSkillDraft('');
  };

  const saveAgentSkillDraft = async () => {
    if (!editingAgentSkillId) return;
    setSavingAgentSkill(true);
    try {
      const parsed = JSON.parse(agentSkillDraft) as EcommerceSkill;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Skill 必须是 JSON 对象');
      if (parsed.id !== editingAgentSkillId) throw new Error('在线编辑不能修改 Skill ID');
      const result = await updateAdminAgentSkill(editingAgentSkillId, parsed);
      setAgentSkills(result.skills);
      closeAgentSkillEditor();
      setEditingAgentSkillId(null);
      setAgentSkillDraft('');
      toast.success('Skill 已保存');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Skill JSON 格式错误');
    } finally {
      setSavingAgentSkill(false);
    }
  };

  const handleChangeAdminPassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (unicodeCharacterLength(adminNewPassword) < 12) {
      toast.error('管理员新密码至少需要 12 位');
      return;
    }
    if (new TextEncoder().encode(adminNewPassword).length > 72) {
      toast.error('管理员新密码不能超过 72 个 UTF-8 字节');
      return;
    }
    if (adminNewPassword !== adminNewPasswordConfirm) {
      toast.error('两次输入的新密码不一致');
      return;
    }
    if (adminNewPassword === adminCurrentPassword) {
      toast.error('新密码不能与当前密码相同');
      return;
    }

    setChangingAdminPassword(true);
    try {
      await changeAdminPassword(adminCurrentPassword, adminNewPassword);
      setAdminCurrentPassword('');
      setAdminNewPassword('');
      setAdminNewPasswordConfirm('');
      toast.success('管理员密码已更新，请重新登录');
      logout();
      logoutUser();
      navigate('/login', { replace: true });
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '管理员密码修改失败');
    } finally {
      setChangingAdminPassword(false);
    }
  };

  const handleSaveProvider = async (p: ProviderRow) => {
    if (p.kind === 'custom') {
      const payload = {
        displayName: p.displayName || '',
        apiKey: p.apiKey,
        isActive: p.isActive,
        models: p.models,
        capabilities: p.capabilities || {},
        baseUrl: p.baseUrl || '',
        apiProtocol: p.apiProtocol || 'openai-images',
        proxyUrl: p.proxyUrl,
        clearProxyUrl: p.clearProxyUrl,
      };
      if (p.provider) await updateCustomProvider(p.provider, payload);
      else await createCustomProvider(payload);
      setCustomProviderDraft(null);
    } else {
      await upsertProvider(p.provider, {
        apiKey: p.apiKey,
        isActive: p.isActive,
        models: p.models,
        baseUrl: p.baseUrl,
        ...(p.provider === 'gemini' ? {
          proxyUrl: p.proxyUrl,
          clearProxyUrl: p.clearProxyUrl,
        } : {}),
      });
    }
    await loadTab('providers');
    notifyProviderCatalogUpdated();
  };

  const handleDeleteProvider = async (provider: ProviderRow) => {
    if (!provider.provider) {
      setCustomProviderDraft(null);
      return;
    }
    const name = provider.displayName || provider.provider;
    if (!confirm(`确定删除 ${name}？`)) return;
    try {
      if (provider.kind === 'custom') await deleteCustomProvider(provider.provider);
      else await deleteProvider(provider.provider);
      await loadTab('providers');
      notifyProviderCatalogUpdated();
      toast.success('已删除');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    }
  };

  const announcementRevision = (enabled: string, title: string, content: string) => {
    const input = `${enabled}\u0000${title.trim()}\u0000${content.trim()}`;
    let hash = 2166136261;
    for (let index = 0; index < input.length; index += 1) {
      hash ^= input.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return `v1-${(hash >>> 0).toString(16)}`;
  };

  const handleSaveSite = async () => {
    // 只提交后端白名单内的字段，避免数据库里的历史脏 key 导致整体保存失败
    const ALLOWED = ['site_name', 'site_desc', 'allow_public', 'max_daily_gen', 'upload_dir', 'video_upload_dir',
      'login_rate_limit', 'generate_rate_limit', 'max_ai_concurrency',
      'imgbb_api_key', 'clear_imgbb_api_key',
      'announcement_enabled', 'announcement_title', 'announcement_content', 'announcement_revision'];
    const payload: Record<string, string> = {};
    for (const k of ALLOWED) {
      if (siteConf[k] !== undefined) payload[k] = siteConf[k];
    }
    if (payload.announcement_enabled === 'true') {
      if (!payload.announcement_title?.trim()) return toast.error('启用公告时请填写标题');
      if (!payload.announcement_content?.trim()) return toast.error('启用公告时请填写内容');
    }
    payload.announcement_revision = announcementRevision(
      payload.announcement_enabled || 'false',
      payload.announcement_title || '',
      payload.announcement_content || '',
    );
    try {
      await updateSiteConfig(payload);
      setSiteConf(await getSiteConfig());
      toast.success('配置已保存');
      getStorageInfo().then(setStorageInfo).catch(() => {});
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    }
  };

  const handleCreateUser = async (event: React.FormEvent) => {
    event.preventDefault();
    const dailyGenerationQuota = Number(newUserQuota);
    if (!Number.isInteger(dailyGenerationQuota) || dailyGenerationQuota < 0 || dailyGenerationQuota > 100_000) {
      toast.error('每日额度必须是 0 到 100000 之间的整数');
      return;
    }
    setSavingAccount('new');
    try {
      await createManagedUser({
        username: newUserUsername.trim(),
        password: newUserPassword,
        dailyGenerationQuota,
        isActive: true,
      });
      setNewUserUsername('');
      setNewUserPassword('');
      setNewUserQuota('50');
      await loadAccountUsage(1);
      toast.success('用户已新增');
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '新增用户失败');
    } finally {
      setSavingAccount(null);
    }
  };

  const handleSaveUser = async (id: string) => {
    const edit = accountEdits[id];
    const dailyGenerationQuota = Number(edit?.dailyGenerationQuota);
    if (!edit || !Number.isInteger(dailyGenerationQuota) || dailyGenerationQuota < 0 || dailyGenerationQuota > 100_000) {
      toast.error('每日额度必须是 0 到 100000 之间的整数');
      return;
    }
    setSavingAccount(id);
    try {
      await updateManagedUser(id, { dailyGenerationQuota, isActive: edit.isActive });
      dirtyAccountIds.current.delete(id);
      await loadAccountUsage(accountUsage.page);
      toast.success('用户配置已保存');
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '保存用户配置失败');
    } finally {
      setSavingAccount(null);
    }
  };

  const handleDeleteUser = async (item: AccountUsagePage['items'][number]) => {
    if (!confirm(`确定删除用户「${item.username}」吗？该用户将立即无法登录，历史生成记录和图片会保留。`)) return;

    setSavingAccount(`delete:${item.id}`);
    try {
      const result = await deleteManagedUser(item.id);
      dirtyAccountIds.current.delete(item.id);
      setAccountEdits(current => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
      const nextPage = accountUsage.items.length === 1 && accountUsage.page > 1
        ? accountUsage.page - 1
        : accountUsage.page;
      await loadAccountUsage(nextPage);
      toast.success(`已删除 ${result.username}，保留 ${result.retainedImages} 条历史记录`);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '删除用户失败');
    } finally {
      setSavingAccount(null);
    }
  };

  const openPasswordReset = (item: AccountUsagePage['items'][number]) => {
    setPasswordUser(item);
    setResetPassword('');
    setResetPasswordConfirm('');
  };

  const closePasswordReset = (force = false) => {
    if (!force && passwordUser && savingAccount === `password:${passwordUser.id}`) return;
    setPasswordUser(null);
    setResetPassword('');
    setResetPasswordConfirm('');
  };

  const handleResetUserPassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!passwordUser) return;
    if (unicodeCharacterLength(resetPassword) < 8) {
      toast.error('用户新密码至少需要 8 位');
      return;
    }
    if (new TextEncoder().encode(resetPassword).length > 72) {
      toast.error('用户新密码不能超过 72 个 UTF-8 字节');
      return;
    }
    if (resetPassword !== resetPasswordConfirm) {
      toast.error('两次输入的新密码不一致');
      return;
    }

    const account = passwordUser;
    setSavingAccount(`password:${account.id}`);
    try {
      await resetManagedUserPassword(account.id, resetPassword);
      closePasswordReset(true);
      toast.success(`${account.username} 的密码已重置`);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '重置用户密码失败');
    } finally {
      setSavingAccount(null);
    }
  };

  const handleSyncSub2Api = async () => {
    if (!sub2ApiConfig.baseUrl.trim()) {
      toast.error('请填写 Sub2API Base URL');
      return;
    }
    if (!sub2ApiConfig.adminKey.trim() && !sub2ApiConfig.adminKeyConfigured) {
      toast.error('请填写 Sub2API 管理 Key');
      return;
    }
    setSyncingSub2Api(true);
    try {
      const result = await syncSub2ApiModels({
        baseUrl: sub2ApiConfig.baseUrl.trim(),
        apiKey: sub2ApiConfig.adminKey,
        userId: sub2ApiConfig.userId,
      });
      const refreshedSub2Api = await getSub2ApiSyncConfig();
      setSub2ApiConfig(refreshedSub2Api);
      const warning = result.failedKeyCount > 0 ? `，${result.failedKeyCount} 个 Key 拉取失败` : '';
      toast.success(`已从 ${result.activeKeyCount} 个启用 Key 同步 ${result.models.length} 个模型、${result.catalog.length} 个候选${warning}`);
      if (result.warnings.length > 0) console.warn('Sub2API model sync warnings', result.warnings);
    } catch (error: unknown) {
      const responseData = axios.isAxiosError(error) ? error.response?.data as { error?: unknown } | undefined : undefined;
      toast.error(typeof responseData?.error === 'string' ? responseData.error : 'Sub2API 模型同步失败');
    } finally {
      setSyncingSub2Api(false);
    }
  };

  const handleImportSub2ApiModel = async (payload: ImportSub2ApiModelPayload) => {
    setImportingSub2Api(true);
    try {
      const result = await importSub2ApiModel(payload);
      if (result.group === 'language' || result.group === 'text' || result.group === 'multimodal') {
        const [refreshed, catalog] = await Promise.all([getAdminLanguageModel('language'), getAdminLanguageProviders()]);
        setLanguageModel({ ...refreshed, apiProtocol: refreshed.apiProtocol || 'openai-messages', protocols: refreshed.protocols || {} });
        setLanguageCatalog(catalog);
      } else {
        setProviders(await getAdminProviders());
      }
      const labels: Record<Sub2ApiModelGroup, string> = {
        language: '语言模型', text: '语言模型', multimodal: '语言模型', image: '绘图模型', video: '视频模型',
      };
      toast.success(`${result.model} 已添加到${labels[result.group]}`);
    } catch (error: unknown) {
      const responseData = axios.isAxiosError(error) ? error.response?.data as { error?: unknown } | undefined : undefined;
      toast.error(typeof responseData?.error === 'string' ? responseData.error : 'Sub2API 模型导入失败');
    } finally {
      setImportingSub2Api(false);
    }
  };

  const handleSaveLanguageProvider = async (provider: ProviderRow) => {
    const payload = {
      displayName: provider.displayName || '',
      apiKey: provider.apiKey,
      isActive: provider.isActive,
      models: provider.models,
      capabilities: provider.capabilities || {},
      baseUrl: provider.baseUrl || '',
      apiProtocol: (provider.apiProtocol || 'openai-messages') as CustomApiProtocol,
    };
    if (provider.provider) await updateCustomProvider(provider.provider, payload);
    else await createCustomProvider(payload);
    setLanguageProviderDraft(null);
    setLanguageCatalog(await getAdminLanguageProviders());
  };

  const handleDeleteLanguageProvider = async (provider: ProviderRow) => {
    if (!provider.provider) { setLanguageProviderDraft(null); return; }
    if (!confirm(`确定删除语言供应商「${provider.displayName || provider.provider}」吗？`)) return;
    await deleteCustomProvider(provider.provider);
    setLanguageCatalog(await getAdminLanguageProviders());
    toast.success('语言供应商已删除');
  };

  const handleSaveLanguageDefault = async () => {
    setSavingLanguageDefault(true);
    try {
      await updateAdminLanguageDefault(languageCatalog.defaultModel);
      setLanguageCatalog(await getAdminLanguageProviders());
      toast.success('默认语言模型已保存');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存默认语言模型失败');
    } finally { setSavingLanguageDefault(false); }
  };

  const handleSaveLanguageModel = async () => {
    const config = languageModel;
    if (!config.baseUrl.trim()) {
      toast.error('请填写 Base URL');
      return;
    }
    const selectedModels = uniqueModels([config.model, ...config.models].filter(Boolean));
    if (selectedModels.length > 0 && !config.model.trim()) {
      toast.error('请选择默认模型');
      return;
    }
    setSavingLanguageGroup(true);
    try {
      await updateAdminLanguageModel('language', {
        apiKey: config.apiKey,
        clearApiKey: !config.apiKey.trim() && config.clearApiKey === true,
        model: config.model.trim(),
        models: uniqueModels([config.model.trim(), ...config.models].filter(Boolean)),
        baseUrl: config.baseUrl.trim(),
        apiProtocol: config.apiProtocol || 'openai-messages',
        protocols: config.protocols || {},
      });
      const refreshed = await getAdminLanguageModel('language');
      setLanguageModel({ ...refreshed, apiProtocol: refreshed.apiProtocol || 'openai-messages', protocols: refreshed.protocols || {} });
      toast.success('语言模型配置已保存');
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSavingLanguageGroup(false);
    }
  };

  const handleSaveDefaultModel = async () => {
    const providerName = siteConf.default_provider?.trim() || '';
    const model = siteConf.default_model?.trim() || '';
    if (Boolean(providerName) !== Boolean(model)) {
      toast.error('请选择完整的默认提供商和模型');
      return;
    }
    if (providerName) {
      const provider = providers.find(item => item.provider === providerName);
      if (!provider?.isActive || !provider.models.includes(model)) {
        toast.error('默认模型必须来自已启用的提供商');
        return;
      }
    }

    setSavingDefaultModel(true);
    try {
      await updateSiteConfig({ default_provider: providerName, default_model: model });
      toast.success(providerName ? '默认模型已保存' : '已清除默认模型');
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSavingDefaultModel(false);
    }
  };

  const stats = dashData;
  const keepRate = stats.keepRate;
  const formatKeepRate = (value?: number) => `${(((value ?? 0) * 100)).toFixed(1)}%`;

  const handleCleanupWaste = async () => {
    if (!wastePreview?.eligibleCount) {
      toast.error('当前没有可清理的废图');
      return;
    }
    if (!window.confirm(`将删除 ${wastePreview.eligibleCount} 张超过 ${wastePreview.minAgeMinutes} 分钟未保存的废图文件，统计记录会保留。确定继续？`)) return;
    setCleaningWaste(true);
    try {
      const result = await cleanupWasteImages();
      const waste = await getWasteImages().catch(() => null);
      const dash = await getDashboard().catch(() => null);
      if (waste) setWastePreview(waste);
      if (dash) setDashData(dash);
      toast.success(`已清理 ${result.discarded} 张废图${result.failed ? `，失败 ${result.failed} 张` : ''}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '废图清理失败');
    } finally {
      setCleaningWaste(false);
    }
  };

  const handleSaveOutboundProxy = async () => {
    setSavingOutboundProxy(true);
    try {
      const saved = await updateOutboundProxy({
        url: outboundProxy.url,
        username: outboundProxy.username,
        password: outboundProxyPassword || undefined,
        enabled: outboundProxy.enabled && Boolean(outboundProxy.url.trim()),
      });
      setOutboundProxy(saved);
      setOutboundProxyPassword('');
      toast.success(saved.enabled ? '全局出站代理已启用' : '全局出站代理已保存（直连）');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存代理失败');
    } finally {
      setSavingOutboundProxy(false);
    }
  };

  const handleTestOutboundProxy = async () => {
    setTestingOutboundProxy(true);
    try {
      const result = await testOutboundProxy({
        url: outboundProxy.url,
        username: outboundProxy.username,
        password: outboundProxyPassword || undefined,
      });
      if (result.ok) toast.success(result.egressIp ? `代理可用，出口 IP ${result.egressIp}` : '代理测试成功');
      else toast.error(result.error || '代理测试失败');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '代理测试失败');
    } finally {
      setTestingOutboundProxy(false);
    }
  };

  const handleClearOutboundProxy = async () => {
    if (!window.confirm('清除全局出站代理并恢复直连？')) return;
    setSavingOutboundProxy(true);
    try {
      const saved = await clearOutboundProxy();
      setOutboundProxy(saved);
      setOutboundProxyPassword('');
      toast.success('已清除全局出站代理');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '清除代理失败');
    } finally {
      setSavingOutboundProxy(false);
    }
  };
  const defaultProviderOptions = providers
    .map(provider => ({
      ...provider,
      models: provider.models.filter(model => provider.capabilities?.[model]?.textToImage !== false),
    }))
    .filter(provider => provider.isActive && provider.models.length > 0);
  const defaultProviderName = siteConf.default_provider ?? '';
  const defaultModelOptions = defaultProviderOptions.find(provider => provider.provider === defaultProviderName)?.models ?? [];
  const rangeSummary = stats.rangeSummary;
  const applyDateRange = async () => {
    if (!dateRange.start || !dateRange.end || dateRange.start > dateRange.end) return;
    setAppliedDateRange(dateRange);
    setLoading(true);
    try {
      if (tab === 'overview') {
        const [dashboard, trends] = await Promise.all([getDashboard(dateRange), getModelTrends(dateRange)]);
        setDashData(dashboard);
        setModelTrends(trends);
      } else if (tab === 'accounts') {
        const modelParams = selectedModelKey ? { model: selectedModelKey, limit: 100, ...dateRange } : { limit: 100, ...dateRange };
        const [accounts, models] = await Promise.all([
          getAccountUsage({ page: 1, limit: 20, search: accountSearch.trim() || undefined, ...dateRange }),
          getModelUsageRankings(modelParams),
        ]);
        setAccountUsage(accounts);
        setModelUsage(models);
      }
    } catch {
      toast.error('时间范围统计加载失败');
    } finally {
      setLoading(false);
    }
  };

  const navItems: { id: Tab; label: string; icon: React.ElementType }[] = [
    { id: 'overview',  label: '数据概览', icon: LayoutDashboard },
    { id: 'accounts', label: '账户消耗', icon: Users },
    { id: 'providers', label: 'API 配置',  icon: Key },
    { id: 'prompt-library', label: '提示词库', icon: BookOpen },
    { id: 'logs',      label: '生成日志',  icon: Image },
    { id: 'agent',      label: 'Agent 与 Skill', icon: PanelsTopLeft },
    { id: 'settings',  label: '站点设置',  icon: Settings },
  ];

  return (
    <div className={`${embedded ? 'admin-shell admin-shell-embedded' : 'admin-shell'} relative flex min-h-screen flex-col md:h-screen md:flex-row`} data-mode={mode}>

      {/* Sidebar */}
      <aside className="admin-sidebar relative z-20 flex w-full flex-shrink-0 flex-col border-b md:h-screen md:w-60 md:border-b-0 md:border-r">
        <div className="admin-brand flex items-center gap-3 px-4 py-3 md:px-5 md:py-5">
          <span className="admin-brand-mark flex h-9 w-9 flex-none items-center justify-center rounded-md">
            <ShieldCheck size={18} />
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold">AI 绘图平台</h1>
            <p className="mt-0.5 text-[11px]">运营管理控制台</p>
          </div>
        </div>
        <p className="admin-nav-label hidden px-5 pb-2 pt-3 text-[11px] font-semibold md:block">后台功能</p>
        <nav className="admin-nav flex flex-none gap-1 overflow-x-auto px-3 pb-3 md:block md:flex-1 md:space-y-1 md:overflow-visible md:px-3 md:pb-0">
          {navItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              aria-current={tab === id ? 'page' : undefined}
              className={`admin-nav-item flex flex-none items-center gap-2 rounded-md border px-3 py-2 text-xs font-medium transition-colors md:w-full md:gap-3 md:px-3 md:py-2.5 md:text-sm ${tab === id ? 'active' : ''}`}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </nav>
        <div className="admin-sidebar-footer mt-auto hidden border-t px-3 py-3 md:block">
          <div className="admin-mode-row mb-2 flex items-center justify-between gap-2 px-2 py-1">
            <span className="text-[11px]">界面亮度</span>
            <ThemeModeControl />
          </div>
          <div className="admin-account mb-2 flex items-center gap-2.5 rounded-md px-2 py-2">
            <span className="admin-avatar flex h-8 w-8 items-center justify-center rounded-full text-xs font-semibold">{username?.slice(0, 1).toUpperCase()}</span>
            <div className="min-w-0"><p className="truncate text-xs font-medium">{username}</p><p className="mt-0.5 text-[10px]">管理员账户</p></div>
          </div>
          <NavLink to="/workspace" className="block">
            <button className="admin-sidebar-action flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm">
              <TrendingUp size={16} />返回工作台
            </button>
          </NavLink>
          <button onClick={handleLogout} className="admin-sidebar-action danger flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm">
            <LogOut size={16} />退出登录
          </button>
        </div>
      </aside>

      {/* Content */}
      <main className="admin-main relative z-10 min-w-0 flex-1 overflow-auto">
        <div className="admin-mobile-meta flex items-center justify-between border-b px-4 py-2 md:hidden">
          <span className="truncate text-xs">{username}</span>
          <div className="flex items-center gap-1">
            <ThemeModeControl compact />
            <NavLink to="/workspace" className="admin-icon-action" aria-label="返回工作台" title="返回工作台"><TrendingUp size={15} /></NavLink>
            <button type="button" onClick={handleLogout} className="admin-icon-action danger" aria-label="退出登录" title="退出登录"><LogOut size={15} /></button>
          </div>
        </div>
        <div className="admin-content mx-auto w-full max-w-[1480px] p-4 md:p-6 lg:p-8">
        {embedded && (
          <header className="admin-embedded-header mb-5 flex items-end justify-between gap-4">
            <div>
              <p className="admin-embedded-eyebrow">ADMIN CONTROL CENTER / 01</p>
              <h1 className="admin-embedded-title">{navItems.find(item => item.id === tab)?.label || '管理后台'}</h1>
              <p className="admin-embedded-description">统一管理模型、用户、提示词库和电商视觉配置</p>
            </div>
            <span className="admin-embedded-status"><span />系统运行正常</span>
          </header>
        )}
        {loading && tab !== 'accounts' && (
          <div className="flex justify-center py-20">
            <RefreshCw size={32} className="animate-spin" style={{ color: '#c9874c' }} />
          </div>
        )}

        {!loading && tab === 'overview' && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-8">
            <div className="flex flex-wrap items-end justify-between gap-4"><div><h2 className="text-2xl font-bold text-white">数据概览</h2><p className="mt-1 text-xs" style={{ color: '#8b6844' }}>所有统计卡片与模型趋势均按指定时间范围计算</p></div><DateRangeControl value={dateRange} onChange={setDateRange} onApply={() => void applyDateRange()} loading={loading} /></div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard label="区间任务" value={rangeSummary?.total ?? 0} icon={Image} color="bg-slate-600" />
              <StatCard label="区间生图成功" value={rangeSummary?.imageSuccess ?? 0} icon={CheckCircle} color="bg-blue-600" />
              <StatCard label="区间保存" value={rangeSummary?.kept ?? 0} icon={Bookmark} color="bg-emerald-600" />
              <StatCard label="区间保存率" value={formatKeepRate(rangeSummary?.keepRate)} icon={TrendingUp} color="bg-violet-600" />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard label="区间失败" value={rangeSummary?.failed ?? 0} icon={XCircle} color="bg-red-700" />
              <StatCard label="区间进行中" value={rangeSummary?.pending ?? 0} icon={RefreshCw} color="bg-amber-600" />
              <StatCard label="待清理废图（当前）" value={keepRate?.wasteEligibleCount ?? wastePreview?.eligibleCount ?? 0} icon={Trash2} color="bg-red-600" />
              <StatCard label="已启用提供商" value={(stats.providers || []).filter(p => p.isActive).length} icon={CheckCircle} color="bg-emerald-700" />
            </div>
            <div className="card space-y-4 p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="font-semibold text-white">废图清理</h3>
                  <p className="mt-1 text-xs" style={{ color: '#8b6844' }}>
                    超过 {wastePreview?.minAgeMinutes ?? 5} 分钟未点击保存、也未加入画廊图组的成功图视为废图。清理只删文件，保留统计行，成图率分母不变。
                  </p>
                </div>
                <button type="button" onClick={() => void handleCleanupWaste()} disabled={cleaningWaste || !(wastePreview?.eligibleCount)} className="btn-primary flex items-center gap-2 px-4 py-2 text-sm disabled:opacity-50">
                  {cleaningWaste ? <RefreshCw size={14} className="animate-spin" /> : <Trash2 size={14} />}
                  一键清理废图
                </button>
              </div>
              <div className="grid gap-3 text-sm sm:grid-cols-3" style={{ color: '#f2e8d8' }}>
                <div>可清理 {wastePreview?.eligibleCount ?? 0} 张</div>
                <div>待确认 {keepRate?.pendingKeepCount ?? 0} 张</div>
                <div>已丢弃 {keepRate?.discardedCount ?? 0} 张</div>
              </div>
            </div>

            {modelTrends && (
              <div className="card p-6">
                <div className="mb-6"><h3 className="font-semibold" style={{ color: 'var(--theme-text)' }}>模型生成与保存趋势</h3><p className="mt-1 text-xs" style={{ color: 'var(--theme-text-muted)' }}>{modelTrends.range.start} 至 {modelTrends.range.end}</p></div>
                <UsageTrendChart data={modelTrends} />
              </div>
            )}

          </motion.div>
        )}

        {tab === 'accounts' && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="text-2xl font-bold text-white">账户消耗</h2>
                <p className="mt-1 text-xs" style={{ color: '#8b6844' }}>成功、失败、模型排行和账户消耗均按指定时间范围统计；今日额度占用保持自然日口径</p>
              </div>
              <form
                className="flex w-full max-w-sm items-center gap-2 sm:w-auto"
                onSubmit={event => { event.preventDefault(); void loadAccountUsage(1, accountSearch); }}
              >
                <label className="relative min-w-0 flex-1">
                  <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: '#a89070' }} />
                  <input
                    value={accountSearch}
                    onChange={event => setAccountSearch(event.target.value)}
                    className="input-field h-10 pl-9 text-sm"
                    maxLength={64}
                    placeholder="搜索用户名"
                    aria-label="搜索用户名"
                  />
                </label>
                <button type="submit" className="btn-primary h-10 px-4 text-sm">查询</button>
              </form>
            </div>
            <div className="card p-4"><DateRangeControl value={dateRange} onChange={setDateRange} onApply={() => void applyDateRange()} loading={loading} /><p className="mt-2 text-xs" style={{ color: '#8b6844' }}>当前区间：{accountUsage.range?.start || appliedDateRange.start} 至 {accountUsage.range?.end || appliedDateRange.end}</p></div>

            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <StatCard label="账户总数" value={accountUsage.total} icon={Users} color="bg-blue-600" />
              <StatCard label="本页今日额度占用" value={accountUsage.items.reduce((sum, item) => sum + item.usage.today, 0)} icon={TrendingUp} color="bg-violet-600" />
              <StatCard label="本页区间消耗" value={accountUsage.items.reduce((sum, item) => sum + item.usage.total, 0)} icon={Image} color="bg-emerald-700" />
              <StatCard label="本页区间失败" value={accountUsage.items.reduce((sum, item) => sum + item.usage.failed, 0)} icon={XCircle} color="bg-red-700" />
            </div>

            {/* 模型使用排行 + 筛选 */}
            <div className="card p-4 space-y-3">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <div className="text-sm font-semibold text-white">模型消耗排行</div>
                  <div className="text-xs" style={{ color: '#8b6844' }}>选择模型后可查看使用该模型的用户次数排行（含成功/失败）</div>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    className="input-field h-9 text-sm min-w-[260px]"
                    value={selectedModelKey}
                    onChange={e => void applyModelFilter(e.target.value)}
                    disabled={loadingModelUsage || !modelUsage}
                  >
                    <option value="">全部模型（查看各模型总览）</option>
                    {(modelUsage?.models || []).map(m => {
                      const key = `${m.provider}::${m.model}`;
                      const label = m.providerLabel || m.provider;
                      return <option key={key} value={key}>{label} / {m.model}</option>;
                    })}
                  </select>
                  <button type="button" onClick={() => void loadModelUsage(selectedModelKey || undefined)} className="btn-ghost h-9 px-3 text-sm" disabled={loadingModelUsage}>
                    {loadingModelUsage ? '加载中...' : '刷新'}
                  </button>
                </div>
              </div>

              {modelUsage && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm min-w-[640px]">
                    <thead>
                      <tr className="border-b border-surface-border/60">
                        <th className="text-left px-3 py-2" style={{ color: '#dea970' }}>模型</th>
                        <th className="text-left px-3 py-2" style={{ color: '#dea970' }}>总次数</th>
                        <th className="text-left px-3 py-2" style={{ color: '#dea970' }}>Top 用户（次数 / 成功 / 失败）</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(selectedModelKey
                        ? (modelUsage.rankings || []).filter(r => `${r.provider}::${r.model}` === selectedModelKey)
                        : (modelUsage.rankings || [])
                      ).slice(0, 8).map(r => (
                         <tr key={`${r.provider}::${r.model}`} className="border-b border-surface-border/30">
                            <td className="px-3 py-2 font-medium" style={{ color: 'var(--theme-text)' }}>{r.providerLabel || r.provider} / {r.model}</td>
                           <td className="px-3 py-2 font-semibold" style={{ color: 'var(--theme-text)' }}>{r.total}</td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                              {r.users.slice(0, 6).map((u, idx) => (
                                <span key={idx} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5" style={{ color: 'var(--theme-text-muted)', background: 'color-mix(in srgb, var(--theme-text) 6%, transparent)' }}>
                                  {u.username || '(未命名)'} <span style={{ color: 'var(--theme-text-subtle)' }}>×{u.count}</span>
                                  <span className="text-emerald-600">✓{u.completed}</span>
                                  <span className="text-red-500">✕{u.failed}</span>
                                </span>
                              ))}
                              {r.users.length === 0 && <span style={{ color: '#8b6844' }}>暂无数据</span>}
                            </div>
                          </td>
                        </tr>
                      ))}
                      {(!modelUsage.rankings || modelUsage.rankings.length === 0) && (
                        <tr><td colSpan={3} className="px-3 py-6 text-center" style={{ color: '#8b6844' }}>暂无模型使用记录</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <form onSubmit={handleCreateUser} className="card grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_130px_auto] sm:items-end">
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>新增用户名</span>
                <input
                  value={newUserUsername}
                  onChange={event => setNewUserUsername(event.target.value)}
                  className="input-field h-10 text-sm"
                  minLength={3}
                  maxLength={32}
                  pattern="[A-Za-z0-9][A-Za-z0-9_.-]*"
                  autoComplete="off"
                  required
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>初始密码</span>
                <input
                  type="password"
                  value={newUserPassword}
                  onChange={event => setNewUserPassword(event.target.value)}
                  className="input-field h-10 text-sm"
                  minLength={8}
                  maxLength={72}
                  autoComplete="new-password"
                  required
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>每日额度</span>
                <input
                  type="number"
                  value={newUserQuota}
                  onChange={event => setNewUserQuota(event.target.value)}
                  className="input-field h-10 text-sm"
                  min="0"
                  max="100000"
                  required
                />
              </label>
              <button type="submit" disabled={savingAccount === 'new'} className="btn-primary flex h-10 items-center justify-center gap-1.5 px-4 text-sm disabled:cursor-not-allowed disabled:opacity-60">
                {savingAccount === 'new' ? <RefreshCw size={14} className="animate-spin" /> : <Plus size={14} />}
                新增用户
              </button>
            </form>

            <div className="card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1140px] text-sm">
                   <thead>
                     <tr className="border-b border-surface-border">
                       {['账户', '状态', '每日额度', '今日额度', '区间消耗', '区间成功', '区间失败', '区间进行中', '区间模型使用', '区间最后使用', '操作'].map(header => (
                         <th key={header} className="px-4 py-3 text-left font-medium" style={{ color: '#dea970' }}>{header}</th>
                       ))}
                     </tr>
                   </thead>
                  <tbody>
                    {accountUsage.items.map(item => (
                      <tr key={item.id} className="border-b border-surface-border/30 transition-colors hover:bg-white/[0.03]">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                             <div className="font-medium" style={{ color: 'var(--theme-text)' }}>{item.username}</div>
                            <button
                              type="button"
                              onClick={() => openPasswordReset(item)}
                              disabled={savingAccount === `password:${item.id}`}
                              className="btn-ghost p-1.5 disabled:cursor-not-allowed disabled:opacity-50"
                              aria-label={`重置 ${item.username} 的密码`}
                              title="重置用户密码"
                            >
                              {savingAccount === `password:${item.id}` ? <RefreshCw size={14} className="animate-spin" /> : <Key size={14} />}
                            </button>
                          </div>
                          <div className="mt-0.5 text-[11px]" style={{ color: '#8b6844' }}>注册于 {new Date(item.createdAt).toLocaleDateString()}</div>
                        </td>
                        <td className="px-4 py-3">
                          <label className="inline-flex cursor-pointer items-center gap-2 text-xs" style={{ color: '#a89070' }}>
                            <input
                              type="checkbox"
                              checked={accountEdits[item.id]?.isActive ?? item.isActive}
                              onChange={event => updateAccountEdit(item, { isActive: event.target.checked })}
                              className="h-4 w-4 accent-[#c9874c]"
                            />
                            {accountEdits[item.id]?.isActive ?? item.isActive ? '正常' : '停用'}
                          </label>
                        </td>
                        <td className="px-4 py-3">
                          <input
                            type="number"
                            min="0"
                            max="100000"
                            value={accountEdits[item.id]?.dailyGenerationQuota ?? String(item.dailyGenerationQuota)}
                            onChange={event => updateAccountEdit(item, { dailyGenerationQuota: event.target.value })}
                            className="input-field h-8 w-24 px-2 py-1 text-sm"
                            aria-label={`${item.username} 每日额度`}
                          />
                        </td>
                         <td className="px-4 py-3 font-semibold" style={{ color: 'var(--theme-text)' }}>{item.usage.today}</td>
                         <td className="px-4 py-3 font-semibold" style={{ color: 'var(--theme-text)' }}>{item.usage.total}</td>
                         <td className="px-4 py-3 text-emerald-600">{item.usage.completed}</td>
                         <td className="px-4 py-3 text-red-500">{item.usage.failed}</td>
                          <td className="px-4 py-3 text-amber-600">{item.usage.pending}</td>
                          <td className="px-4 py-3 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
                            {(item.usage.models && item.usage.models.length > 0)
                              ? item.usage.models.slice(0, 3).map((m, i) => {
                                const pLabel = m.providerLabel || m.provider;
                                return <span key={i} className="mr-2 inline-block rounded px-1.5 py-0.5" style={{ background: 'color-mix(in srgb, var(--theme-text) 6%, transparent)' }}>{pLabel}/{m.model}×{m.count}</span>;
                              })
                              : <span style={{ color: 'var(--theme-text-faint)' }}>—</span>}
                          </td>
                         <td className="whitespace-nowrap px-4 py-3 text-xs" style={{ color: '#a89070' }}>
                           {item.usage.lastGeneratedAt ? new Date(item.usage.lastGeneratedAt).toLocaleString() : '尚未使用'}
                         </td>
                         <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleSaveUser(item.id)}
                            disabled={savingAccount === item.id}
                            className="btn-ghost p-1.5 disabled:cursor-not-allowed disabled:opacity-50"
                            aria-label={`保存 ${item.username} 的配置`}
                            title="保存用户配置"
                          >
                            {savingAccount === item.id ? <RefreshCw size={15} className="animate-spin" /> : <Save size={15} />}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteUser(item)}
                            disabled={savingAccount === `delete:${item.id}`}
                            className="flex h-8 w-8 items-center justify-center rounded-md text-red-400 transition-colors hover:bg-red-950/30 disabled:cursor-not-allowed disabled:opacity-50"
                            aria-label={`删除用户 ${item.username}`}
                            title="删除用户"
                          >
                            {savingAccount === `delete:${item.id}` ? <RefreshCw size={15} className="animate-spin" /> : <Trash2 size={15} />}
                          </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {accountUsage.items.length === 0 && (
                      <tr><td colSpan={11} className="px-4 py-14 text-center" style={{ color: '#8b6844' }}>暂无匹配账户</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between border-t border-surface-border px-4 py-3 text-xs" style={{ color: '#a89070' }}>
                <span>共 {accountUsage.total} 个账户，第 {accountUsage.page} / {accountUsage.totalPages} 页</span>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => void loadAccountUsage(accountUsage.page - 1)} disabled={accountUsage.page <= 1} className="btn-ghost p-1.5 disabled:cursor-not-allowed disabled:opacity-50" aria-label="上一页"><ChevronLeft size={16} /></button>
                  <button type="button" onClick={() => void loadAccountUsage(accountUsage.page + 1)} disabled={accountUsage.page >= accountUsage.totalPages} className="btn-ghost p-1.5 disabled:cursor-not-allowed disabled:opacity-50" aria-label="下一页"><ChevronRight size={16} /></button>
                </div>
              </div>
            </div>
          </motion.div>
        )}

        {passwordUser && (
          <OverlayPortal>
          <div className="admin-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="重置用户密码" onMouseDown={event => { if (event.target === event.currentTarget) closePasswordReset(); }}>
            <motion.form onSubmit={event => void handleResetUserPassword(event)} initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} className="admin-modal w-full max-w-md overflow-hidden rounded-lg border shadow-2xl">
              <header className="flex items-center justify-between border-b border-surface-border px-5 py-4">
                <div>
                  <p className="text-xs" style={{ color: '#c9874c' }}>重置登录密码</p>
                  <h3 className="mt-1 text-lg font-semibold text-white">{passwordUser.username}</h3>
                </div>
                <button type="button" onClick={() => closePasswordReset()} disabled={savingAccount === `password:${passwordUser.id}`} className="flex h-9 w-9 items-center justify-center rounded-md text-[#a89070] hover:bg-white/5 hover:text-white disabled:opacity-50" aria-label="关闭密码重置" title="关闭"><XCircle size={17} /></button>
              </header>
              <div className="space-y-4 p-5">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>新密码</span>
                  <input type="password" value={resetPassword} onChange={event => setResetPassword(event.target.value)} minLength={8} maxLength={72} autoComplete="new-password" required disabled={savingAccount === `password:${passwordUser.id}`} className="input-field h-10 text-sm" />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>确认新密码</span>
                  <input type="password" value={resetPasswordConfirm} onChange={event => setResetPasswordConfirm(event.target.value)} minLength={8} maxLength={72} autoComplete="new-password" required disabled={savingAccount === `password:${passwordUser.id}`} className="input-field h-10 text-sm" />
                </label>
                <p className="text-xs leading-5" style={{ color: '#8b6844' }}>密码重置后，该用户已有登录会话将失效。</p>
              </div>
              <footer className="flex justify-end gap-2 border-t border-surface-border px-5 py-4">
                <button type="button" onClick={() => closePasswordReset()} disabled={savingAccount === `password:${passwordUser.id}`} className="btn-ghost min-h-10 px-4 text-sm">取消</button>
                <button type="submit" disabled={savingAccount === `password:${passwordUser.id}`} className="btn-primary flex min-h-10 items-center gap-2 px-4 text-sm disabled:opacity-60">
                  {savingAccount === `password:${passwordUser.id}` ? <RefreshCw size={14} className="animate-spin" /> : <Key size={14} />}
                  重置密码
                </button>
              </footer>
            </motion.form>
          </div>
          </OverlayPortal>
        )}

        {!loading && tab === 'providers' && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-bold text-white">API 配置</h2>
              <div className="admin-segmented grid w-full grid-cols-2 items-center gap-1 rounded-md border p-1 sm:flex sm:w-auto">
                {(['sub2api', 'language', 'image', 'video'] as const).map(group => (
                  <button
                    key={group}
                    type="button"
                    onClick={() => {
                      setApiModelGroup(group);
                      setCustomProviderDraft(null);
                    }}
                    className={`admin-segment min-w-0 rounded-md px-2 py-1.5 text-xs transition-colors sm:px-3 ${apiModelGroup === group ? 'active' : ''}`}
                  >
                    {{ sub2api: 'Sub2API', language: '语言模型', image: '绘图模型', video: '视频模型' }[group]}
                  </button>
                ))}
              </div>
            </div>

            {apiModelGroup === 'sub2api' && (
              <Sub2ApiSyncEditor
                config={sub2ApiConfig}
                syncing={syncingSub2Api}
                importing={importingSub2Api}
                onChange={patch => setSub2ApiConfig(current => ({ ...current, ...patch }))}
                onSync={() => void handleSyncSub2Api()}
                onImport={payload => void handleImportSub2ApiModel(payload)}
              />
            )}

            {apiModelGroup === 'language' && <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div><h3 className="text-lg font-semibold text-white">语言模型供应商</h3><p className="mt-1 text-xs" style={{ color: '#a89070' }}>每个供应商独立保存 API Key、Base URL、协议和模型；同名模型可来自不同供应商。</p></div>
                <button type="button" onClick={() => setLanguageProviderDraft(current => current ? null : {
                  provider: '', displayName: '', kind: 'custom', apiKey: '', isActive: true,
                  models: [], capabilities: {}, baseUrl: '', apiProtocol: 'openai-messages',
                })} className="btn-ghost flex items-center gap-2 px-4 py-2 text-sm"><Plus size={14} />新增语言供应商</button>
              </div>
              <section className="card space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3"><div><span className="text-sm font-medium" style={{ color: '#dea970' }}>全局默认语言模型</span><p className="mt-1 text-xs" style={{ color: '#8b6844' }}>工作台、产品分析、文案和套图默认使用此供应商模型，用户仍可在功能页切换。</p></div><button type="button" onClick={() => void handleSaveLanguageDefault()} disabled={savingLanguageDefault} className="btn-primary flex items-center gap-1.5 px-3 py-1.5 text-xs">{savingLanguageDefault ? <RefreshCw size={13} className="animate-spin" /> : <Save size={13} />}保存默认模型</button></div>
                <select className="input-field w-full text-sm" value={languageCatalog.defaultModel} onChange={event => setLanguageCatalog(current => ({ ...current, defaultModel: event.target.value }))}><option value="">自动选择第一个可用模型</option>{languageCatalog.models.map(model => <option key={model} value={model}>{languageCatalog.labels[model] || model}</option>)}</select>
              </section>
              {languageProviderDraft && <LanguageProviderEditor initial={languageProviderDraft} onSave={handleSaveLanguageProvider} onDelete={handleDeleteLanguageProvider} />}
              {languageCatalog.providers.length > 0 ? <div className="space-y-4">{languageCatalog.providers.map(provider => <LanguageProviderEditor key={provider.provider} initial={provider} onSave={handleSaveLanguageProvider} onDelete={handleDeleteLanguageProvider} />)}</div> : <div className="card p-8 text-center"><Key size={36} className="mx-auto mb-3" style={{ color: '#8b6844' }} /><p style={{ color: '#dea970' }}>暂无新语言供应商，可新增或从 Sub2API 导入。</p></div>}
              {(languageModel.models.length > 0 || languageModel.apiKeyConfigured) && <details className="card p-4"><summary className="cursor-pointer text-sm font-medium" style={{ color: '#dea970' }}>旧语言配置兼容区</summary><p className="my-3 text-xs" style={{ color: '#8b6844' }}>旧文本/多模态配置会继续作为独立兼容供应商运行。建议新供应商验证成功后再清理旧模型。</p><LanguageModelEditor config={languageModel} saving={savingLanguageGroup} onChange={patch => setLanguageModel(current => ({ ...current, ...patch }))} onSave={() => void handleSaveLanguageModel()} /></details>}
            </div>}

            {isGenerationGroup && <>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setCustomProviderDraft(current => current ? null : {
                  provider: '', displayName: '', kind: 'custom', apiKey: '', isActive: true,
                  models: [], capabilities: {}, baseUrl: '', apiProtocol: defaultApiProtocol(mediaGroup),
                })}
                className="btn-ghost flex items-center gap-2 px-4 py-2 text-sm"
              >
                <Plus size={14} />新增{mediaGroup === 'image' ? '绘图' : '视频'} API 供应商
              </button>
            </div>

            {mediaGroup === 'image' && <div className="card space-y-3 p-4">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-medium" style={{ color: '#dea970' }}>默认生图模型</span>
                <button
                  type="button"
                  onClick={() => void handleSaveDefaultModel()}
                  disabled={savingDefaultModel}
                  className="btn-primary flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {savingDefaultModel ? <RefreshCw size={13} className="animate-spin" /> : <Save size={13} />}
                  保存默认模型
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs" style={{ color: '#a89070' }}>提供商</label>
                  <select
                    className="input-field w-full cursor-pointer py-2 text-sm"
                    value={defaultProviderName}
                    onChange={event => {
                      const providerName = event.target.value;
                      const provider = defaultProviderOptions.find(item => item.provider === providerName);
                      setSiteConf(previous => ({
                        ...previous,
                        default_provider: providerName,
                        default_model: provider?.models[0] ?? '',
                      }));
                    }}
                  >
                    <option value="">不设置默认模型</option>
                    {defaultProviderOptions.map(provider => (
                      <option key={provider.provider} value={provider.provider}>{provider.displayName || provider.provider}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs" style={{ color: '#a89070' }}>模型</label>
                  <select
                    className="input-field w-full cursor-pointer py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                    value={siteConf.default_model ?? ''}
                    disabled={!defaultProviderName}
                    onChange={event => setSiteConf(previous => ({ ...previous, default_model: event.target.value }))}
                  >
                    {!defaultProviderName && <option value="">先选择提供商</option>}
                    {defaultModelOptions.map(model => <option key={model} value={model}>{model}</option>)}
                  </select>
                </div>
              </div>
            </div>}

            {customProviderDraft && (
              <ProviderEditor
                initial={customProviderDraft}
                mediaGroup={mediaGroup}
                onSave={handleSaveProvider}
                onDelete={handleDeleteProvider}
              />
            )}

            {mediaProviders.length === 0 ? (
              <div className="card p-10 text-center">
                <Key size={48} className="mx-auto mb-4" style={{ color: '#8b6844' }} />
                <p className="" style={{ color: '#dea970' }}>暂无{mediaGroup === 'image' ? '绘图' : '视频'}模型提供商，点击上方按钮添加</p>
              </div>
            ) : (
              <div className="space-y-4">
                {mediaProviders.map(p => (
                  <ProviderEditor key={p.provider} initial={p} mediaGroup={mediaGroup} onSave={handleSaveProvider} onDelete={handleDeleteProvider} />
                ))}
              </div>
            )}
            </>}
          </motion.div>
        )}

        {!loading && tab === 'prompt-library' && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="max-w-5xl space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div><p className="text-xs font-semibold uppercase tracking-wider" style={{ color: '#c9874c' }}>CONTENT SOURCES</p><h2 className="mt-1 text-2xl font-bold text-white">提示词库配置</h2><p className="mt-2 max-w-2xl text-sm" style={{ color: '#a89070' }}>管理前台提示词库的数据来源。来源需要返回规范化 JSON 数组，每条记录至少包含 `title` 和 `prompt`。</p></div>
              <div className="flex gap-2"><button type="button" onClick={() => setPromptSources(current => [...current, { id: `custom-${Date.now()}`, name: '新提示词源', url: 'https://example.com/prompts.json', homepage: 'https://example.com', enabled: true, custom: true }])} className="btn-ghost flex items-center gap-2 px-3 py-2 text-sm"><Plus size={14} />新增来源</button><button type="button" disabled={savingPromptSources} onClick={() => void (async () => { setSavingPromptSources(true); try { const result = await updateAdminPromptLibrarySources(promptSources); setPromptSources(result.sources); toast.success('提示词来源配置已保存'); } catch (error) { toast.error(error instanceof Error ? error.message : '保存提示词来源失败'); } finally { setSavingPromptSources(false); } })()} className="btn-primary flex items-center gap-2 px-3 py-2 text-sm disabled:opacity-60">{savingPromptSources ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}保存配置</button></div>
            </div>
            <section className="card space-y-4 p-5 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-surface-border/60 pb-4">
                <div>
                  <h3 className="font-semibold text-white">国内加速代理</h3>
                  <p className="mt-1 max-w-2xl text-xs" style={{ color: '#8b6844' }}>开启后，GitHub / raw.githubusercontent.com 来源会通过加速前缀拉取，适合国内访问慢或超时。自定义非 GitHub 来源仍直连。保存后请再点「刷新全部来源」。</p>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-xs" style={{ color: '#dea970' }}>
                  <input
                    type="checkbox"
                    checked={promptFetchProxy.enabled}
                    onChange={event => setPromptFetchProxy(current => ({ ...current, enabled: event.target.checked }))}
                    className="h-4 w-4 accent-[#c9874c]"
                  />
                  走代理拉取
                </label>
              </div>
              <label className="block">
                <span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>加速前缀</span>
                <input
                  className="input-field h-9 text-xs font-mono"
                  value={promptFetchProxy.prefix}
                  onChange={event => setPromptFetchProxy(current => ({ ...current, prefix: event.target.value }))}
                  placeholder="https://ghfast.top/"
                />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[11px]" style={{ color: promptFetchProxy.enabled ? '#67d7c4' : '#8b6844' }}>
                  {promptFetchProxy.enabled ? '已开启：GitHub 来源将走加速前缀' : '当前直连 GitHub'}
                </p>
                <button
                  type="button"
                  disabled={savingPromptFetchProxy || savingPromptSources}
                  onClick={() => void (async () => {
                    setSavingPromptFetchProxy(true);
                    try {
                      const result = await updateAdminPromptLibraryFetchProxy(promptFetchProxy);
                      setPromptFetchProxy(result.fetchProxy);
                      toast.success(result.fetchProxy.enabled ? '已开启走代理拉取' : '已关闭走代理拉取');
                    } catch (error) {
                      toast.error(error instanceof Error ? error.message : '保存拉取代理失败');
                    } finally {
                      setSavingPromptFetchProxy(false);
                    }
                  })()}
                  className="btn-ghost flex items-center gap-2 px-3 py-2 text-xs disabled:opacity-60"
                >
                  {savingPromptFetchProxy ? <RefreshCw size={13} className="animate-spin" /> : <Save size={13} />}
                  保存代理设置
                </button>
              </div>
            </section>
            <section className="card space-y-4 p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border/60 pb-4"><div><h3 className="font-semibold text-white">来源列表</h3><p className="mt-1 text-xs" style={{ color: '#8b6844' }}>已启用来源会在用户端提示词库中自动拉取并缓存。</p></div><button type="button" disabled={refreshingPromptSources || savingPromptSources} onClick={() => void (async () => { setRefreshingPromptSources(true); try { const result = await refreshAdminPromptLibrary(); setPromptSourceStatuses(result.sources); toast.success(`已刷新 ${result.total} 条提示词${result.partial ? '，部分来源失败' : ''}`); } catch (error) { toast.error(error instanceof Error ? error.message : '刷新提示词库失败'); } finally { setRefreshingPromptSources(false); } })()} className="btn-ghost flex items-center gap-2 px-3 py-2 text-xs disabled:opacity-60">{refreshingPromptSources ? <RefreshCw size={13} className="animate-spin" /> : <RefreshCw size={13} />}刷新全部来源</button></div>
              <div className="space-y-4">
                {promptSources.map((source, index) => { const status = promptSourceStatuses.find(item => item.id === source.id); return <div key={source.id} className="rounded-lg border border-surface-border/70 p-4"><div className="flex flex-wrap items-start gap-3"><div className="flex min-w-0 flex-1 items-start gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md" style={{ color: source.enabled ? '#67d7c4' : '#8b6844', background: source.enabled ? 'rgba(103,215,196,0.1)' : 'rgba(139,104,68,0.1)' }}><Link2 size={16} /></span><div className="min-w-0 flex-1"><input className="input-field h-9 text-sm font-medium" value={source.name} onChange={event => setPromptSources(current => current.map((item, currentIndex) => currentIndex === index ? { ...item, name: event.target.value } : item))} maxLength={100} /><p className="mt-1 text-[11px]" style={{ color: '#8b6844' }}>{source.custom ? '自定义来源' : '内置来源，可编辑配置'}</p></div></div><button type="button" onClick={() => setPromptSources(current => current.map((item, currentIndex) => currentIndex === index ? { ...item, enabled: !item.enabled } : item))} className="btn-ghost flex items-center gap-1.5 px-2.5 py-1.5 text-xs">{source.enabled ? <ToggleRight size={15} /> : <ToggleLeft size={15} />}{source.enabled ? '已启用' : '已停用'}</button>{source.custom && <button type="button" onClick={() => setPromptSources(current => current.filter((_, currentIndex) => currentIndex !== index))} className="admin-icon-action danger" aria-label={`删除${source.name}`} title="删除来源"><Trash2 size={15} /></button>}</div><div className="mt-3 grid gap-3 md:grid-cols-2"><label><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>提示词 JSON 地址</span><input className="input-field h-9 text-xs font-mono" value={source.url} onChange={event => setPromptSources(current => current.map((item, currentIndex) => currentIndex === index ? { ...item, url: event.target.value } : item))} placeholder="https://example.com/prompts.json" /></label><label><span className="mb-1 block text-[11px]" style={{ color: '#a89070' }}>来源主页</span><input className="input-field h-9 text-xs font-mono" value={source.homepage} onChange={event => setPromptSources(current => current.map((item, currentIndex) => currentIndex === index ? { ...item, homepage: event.target.value } : item))} placeholder="https://example.com" /></label></div>{status && <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-surface-border/50 pt-3 text-[11px]" style={{ color: status.lastError ? '#f59e0b' : '#8b6844' }}><span>{status.lastError ? status.lastError : `已抓取 ${status.count} 条`}</span>{status.lastSuccessAt && <span>最近成功：{new Date(status.lastSuccessAt).toLocaleString()}</span>}</div>}</div>; })}
                {promptSources.length === 0 && <div className="border-l-2 border-surface-border px-4 py-4 text-sm" style={{ color: '#a89070' }}>暂无提示词来源，请新增一个来源或恢复默认来源。</div>}
              </div>
            </section>
          </motion.div>
        )}

        {!loading && tab === 'logs' && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-5">
            <h2 className="text-2xl font-bold text-white">生成日志</h2>
            <div className="card overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-surface-border">
                    {['类型', '提示词', '提供商', '状态', '耗时', '时间', '操作'].map(h => (
                      <th key={h} className="text-left font-medium px-4 py-3" style={{ color: '#dea970' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(logs as Array<{id: string; prompt: string; provider: string; status: string; duration: number; createdAt: string; thumbnailUrl?: string; imageUrl?: string; videoUrl?: string; kind?: 'image' | 'video'}>).map(log => (
                    <motion.tr key={`${log.kind || 'image'}-${log.id}`} className="border-b border-surface-border/30">
                      <td className="px-4 py-3 text-xs" style={{ color: '#dea970' }}>{log.kind === 'video' ? '视频' : '图片'}</td>
                      <td className="px-4 py-3 max-w-xs">
                        <div className="flex items-center gap-3">
                          {log.kind === 'video' ? (
                            log.videoUrl
                              ? <video src={log.videoUrl} className="h-8 w-12 rounded object-cover flex-shrink-0 bg-black" muted playsInline preload="metadata" />
                              : <span className="flex h-8 w-12 items-center justify-center rounded bg-black/30 text-[10px]" style={{ color: '#a89070' }}>视频</span>
                          ) : (log.thumbnailUrl || log.imageUrl) && (
                            <img src={log.thumbnailUrl || log.imageUrl} alt="" className="w-8 h-8 rounded object-cover flex-shrink-0" />
                          )}
                          <span className="line-clamp-1 text-xs" style={{ color: 'var(--theme-text-soft)' }}>{log.prompt}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3" style={{ color: '#dea970' }}>{log.provider}</td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs ${
                          log.status === 'completed' ? 'bg-emerald-600/20 text-emerald-400' :
                          log.status === 'failed'    ? 'bg-red-600/20 text-red-400' :
                          'bg-yellow-600/20 text-yellow-400'
                        }`}>
                          {log.status === 'completed' ? <CheckCircle size={10} /> : <XCircle size={10} />}
                          {log.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs" style={{ color: '#dea970' }}>{log.duration ? `${(log.duration/1000).toFixed(1)}s` : '-'}</td>
                      <td className="px-4 py-3 text-xs" style={{ color: '#8b6844' }}>{new Date(log.createdAt).toLocaleString()}</td>
                      <td className="px-4 py-3">
                        <button onClick={async () => {
                          try {
                            if (log.kind === 'video') await deleteVideo(log.id);
                            else await deleteImage(log.id);
                            await loadLogs(logsPage);
                            toast.success('已删除');
                          } catch (err: unknown) {
                            toast.error(err instanceof Error ? err.message : '删除失败');
                          }
                        }}
                          className="text-red-400 hover:text-red-300 p-1 rounded hover:bg-red-900/20">
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </motion.tr>
                  ))}
                  {logs.length === 0 && (
                    <tr><td colSpan={7} className="px-4 py-12 text-center" style={{ color: '#8b6844' }}>暂无日志</td></tr>
                  )}
                </tbody>
              </table>
              {logsTotalPages > 1 && (
                <div className="flex items-center justify-between border-t border-surface-border px-4 py-3 text-xs" style={{ color: '#a89070' }}>
                  <span>共 {logsTotal} 条，第 {logsPage} / {logsTotalPages} 页</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void loadLogs(logsPage - 1)}
                      disabled={loading || logsPage <= 1}
                      className="btn-ghost p-1.5 disabled:cursor-not-allowed disabled:opacity-50"
                      aria-label="上一页"
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadLogs(logsPage + 1)}
                      disabled={loading || logsPage >= logsTotalPages}
                      className="btn-ghost p-1.5 disabled:cursor-not-allowed disabled:opacity-50"
                      aria-label="下一页"
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        )}

        {!loading && false && tab === 'product-suite' && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="grid min-w-0 items-start gap-6 xl:grid-cols-[260px_minmax(0,1fr)]">
            <aside className="min-w-0 border-b border-surface-border/65 pb-4 xl:sticky xl:top-8 xl:border-b-0 xl:border-r xl:pb-0 xl:pr-5">
              <div className="mb-6">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div><p className="text-xs font-medium" style={{ color: '#c9874c' }}>平台 / 店铺</p><h2 className="mt-1 text-lg font-semibold text-white">视觉模板</h2></div>
                  <button type="button" onClick={() => { setPresetEditor('platform'); setSelectedSuitePresetId('new'); }} className="flex h-9 w-9 items-center justify-center rounded-md border border-[rgba(201,135,76,0.45)] text-[#e8c37a] hover:bg-[rgba(201,135,76,0.12)]" aria-label="新增平台或店铺模板" title="新增平台或店铺模板"><Plus size={15} /></button>
                </div>
                {suitePresets.length === 0 ? <p className="text-xs leading-5" style={{ color: '#8b6844' }}>新增店铺或平台后上传参考图，生成主图与子图的视觉模板。</p> : <div className="space-y-1.5">
                  {suitePresets.map(preset => <button key={preset.id} type="button" onClick={() => { setPresetEditor('platform'); setSelectedSuitePresetId(preset.id); }} className="w-full rounded-md border px-3 py-2.5 text-left transition-colors" style={presetEditor === 'platform' && selectedSuitePresetId === preset.id ? { borderColor: 'rgba(201,135,76,0.55)', background: 'rgba(201,135,76,0.13)' } : { borderColor: 'var(--theme-border)' }}>
                    <span className="block truncate text-sm font-medium text-white">{preset.name}</span>
                    <span className="mt-1 flex items-center justify-between gap-2 text-[11px]" style={{ color: '#a89070' }}><span>{preset.region === 'domestic' ? '国内' : '海外'} · {SUITE_PLATFORM_GROUPS.flatMap(group => group.options).find(option => option.value === preset.platform)?.label || preset.platform}</span><span style={{ color: preset.isActive ? '#67d7c4' : '#8b6844' }}>{preset.isActive ? '启用' : '停用'}</span></span>
                  </button>)}
                </div>}
              </div>

              <div>
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div><p className="text-xs font-medium" style={{ color: '#67d7c4' }}>产品一级分类</p><h2 className="mt-1 text-lg font-semibold text-white">分类模板</h2></div>
                  <button type="button" onClick={() => { setPresetEditor('category'); setSelectedCategoryPresetId('new'); }} className="flex h-9 w-9 items-center justify-center rounded-md border border-[rgba(103,215,196,0.4)] text-[#8ee7d7] hover:bg-[rgba(103,215,196,0.1)]" aria-label="新增一级分类模板" title="新增一级分类模板"><Plus size={15} /></button>
                </div>
                {categoryPresets.length === 0 ? <p className="text-xs leading-5" style={{ color: '#8b6844' }}>新增一级分类，为主图和使用场景子图预设类目方向。</p> : <div className="space-y-1.5">
                  {categoryPresets.map(preset => <button key={preset.id} type="button" onClick={() => { setPresetEditor('category'); setSelectedCategoryPresetId(preset.id); }} className="w-full rounded-md border px-3 py-2.5 text-left transition-colors" style={presetEditor === 'category' && selectedCategoryPresetId === preset.id ? { borderColor: 'rgba(103,215,196,0.55)', background: 'rgba(103,215,196,0.1)' } : { borderColor: 'var(--theme-border)' }}>
                    <span className="block truncate text-sm font-medium text-white">{preset.name}</span>
                    <span className="mt-1 flex items-center justify-between gap-2 text-[11px]" style={{ color: '#a89070' }}><span>{preset.subcategories.length} 个二级分类 · {preset.templates.length} 条通用模板</span><span style={{ color: preset.isActive ? '#67d7c4' : '#8b6844' }}>{preset.isActive ? '启用' : '停用'}</span></span>
                  </button>)}
                </div>}
              </div>
            </aside>
            <div className="min-w-0">
              {presetEditor === 'platform' ? <ProductSuitePresetEditor
                initial={selectedSuitePresetId && selectedSuitePresetId !== 'new' ? suitePresets.find(preset => preset.id === selectedSuitePresetId) || null : null}
                onSaved={preset => {
                  setSuitePresets(current => {
                    const exists = current.some(item => item.id === preset.id);
                    return exists ? current.map(item => item.id === preset.id ? preset : item) : [preset, ...current];
                  });
                  setSelectedSuitePresetId(preset.id);
                }}
                onDeleted={id => {
                  setSuitePresets(current => current.filter(preset => preset.id !== id));
                  setSelectedSuitePresetId(current => current === id ? null : current);
                }}
              /> : <ProductCategoryPresetEditor
                initial={selectedCategoryPresetId && selectedCategoryPresetId !== 'new' ? categoryPresets.find(preset => preset.id === selectedCategoryPresetId) || null : null}
                onSaved={preset => {
                  setCategoryPresets(current => {
                    const exists = current.some(item => item.id === preset.id);
                    return exists ? current.map(item => item.id === preset.id ? preset : item) : [preset, ...current];
                  });
                  setSelectedCategoryPresetId(preset.id);
                }}
                onDeleted={id => {
                  setCategoryPresets(current => current.filter(preset => preset.id !== id));
                  setSelectedCategoryPresetId(current => current === id ? null : current);
                }}
              />}
            </div>
          </motion.div>
        )}


        {!loading && tab === 'agent' && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="admin-agent-view max-w-6xl space-y-5">
            <div className="admin-agent-hero"><div><p className="admin-embedded-eyebrow">AGENT CONTROL / CODEX WORKER</p><h2 className="admin-embedded-title">Agent 与 Skill 库</h2><p className="admin-embedded-description">管理本地 Codex 编排能力，为电商视觉工坊提供可选择的任务 Skill。</p></div><span className="admin-embedded-status"><span />本机代理已接入</span></div>
            <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(300px,.6fr)]">
              <section className="card space-y-4 p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border/60 pb-4">
                  <div><h3 className="font-semibold text-white">Skill 库</h3><p className="mt-1 text-xs" style={{ color: '#8fa1b5' }}>可以下载 JSON 文件离线修改，也可以直接在线编辑。</p></div>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => void handleDownloadAgentSkills()} className="btn-ghost flex items-center gap-2 px-3 py-2 text-xs"><Download size={14} />下载全部</button>
                    <span className="admin-agent-count">{agentSkills.length} 个 Skill</span>
                  </div>
                </div>
                <div className="space-y-3">{agentSkills.map(skill => (
                  <article key={skill.id} className="admin-skill-row">
                    <div className="min-w-0 flex-1"><div className="flex items-center gap-2"><h4 className="truncate text-sm font-semibold text-white">{skill.name}</h4><code className="admin-skill-id">{skill.id}</code></div><p className="mt-1 text-xs" style={{ color: '#9aabbd' }}>{skill.description}</p><div className="mt-2 flex flex-wrap gap-1.5">{skill.taskPlan.slice(0, 5).map(step => <span key={step} className="admin-skill-chip">{step}</span>)}</div></div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button type="button" onClick={() => openAgentSkillEditor(skill)} className="admin-icon-action" title="在线编辑 Skill" aria-label={`编辑${skill.name}`}><Pencil size={15} /></button>
                      <button type="button" onClick={() => void handleDownloadAgentSkills(skill)} className="admin-icon-action" title="下载 Skill 文件" aria-label={`下载${skill.name}`}><Download size={15} /></button>
                      <button type="button" onClick={() => void (async () => { if (!window.confirm(`删除 Skill「${skill.name}」？`)) return; try { const result = await deleteAdminAgentSkill(skill.id); setAgentSkills(result.skills); toast.success('Skill 已删除'); } catch (error) { toast.error(error instanceof Error ? error.message : '删除失败'); } })()} className="admin-icon-action danger" title="删除 Skill" aria-label={`删除${skill.name}`}><Trash2 size={15} /></button>
                    </div>
                  </article>
                ))}</div>
                <div className="border-t border-surface-border/60 pt-4"><div className="flex flex-wrap gap-2"><input className="input-field min-w-0 flex-1 text-sm" value={agentSkillUrl} onChange={event => setAgentSkillUrl(event.target.value)} placeholder="粘贴 Skill JSON 地址" /><button type="button" disabled={importingAgentSkill || !agentSkillUrl.trim()} onClick={() => void (async () => { setImportingAgentSkill(true); try { const result = await importAdminSkillFromUrl(agentSkillUrl.trim()); setAgentSkills(result.skills); setAgentSkillUrl(''); toast.success('Skill 已从链接导入'); } catch (error) { toast.error(error instanceof Error ? error.message : '链接导入失败'); } finally { setImportingAgentSkill(false); } })()} className="btn-ghost px-3 text-sm disabled:opacity-50">{importingAgentSkill ? <RefreshCw size={14} className="animate-spin" /> : <Link2 size={14} />}导入链接</button><label className="btn-ghost flex cursor-pointer items-center gap-2 px-3 text-sm"><UploadCloud size={14} />导入文件<input type="file" accept="application/json,.json" className="hidden" onChange={event => { const file = event.target.files?.[0]; if (!file) return; void file.text().then(text => { const parsed = JSON.parse(text); const incoming = Array.isArray(parsed) ? parsed : parsed.skills; return updateAdminAgentSkills([...agentSkills, ...incoming]); }).then(result => { if (result) { setAgentSkills(result.skills); toast.success('Skill 文件已导入'); } }).catch(error => toast.error(error instanceof Error ? error.message : 'Skill 文件格式错误')); event.target.value = ''; }} /></label></div><p className="mt-2 text-[11px]" style={{ color: '#71849b' }}>JSON 支持单个 Skill 数组或 {`{"skills":[...]}`} 格式。</p></div>
              </section>
              <aside className="space-y-5"><section className="card p-5"><h3 className="font-semibold text-white">Codex Worker</h3><p className="mt-2 text-sm leading-6" style={{ color: '#9aabbd' }}>服务器通过本机代理统一调用 Codex。用户不会接触 Token，也不能执行任意 Shell 或读取服务器文件。</p><div className="mt-4 space-y-2 text-xs"><div className="admin-agent-meta"><span>连接方式</span><strong>本机 cc-switch-web</strong></div><div className="admin-agent-meta"><span>编排模型</span><strong>gpt-5.6-sol</strong></div><div className="admin-agent-meta"><span>权限模式</span><strong className="text-emerald-300">受控 JSON 任务</strong></div></div></section><section className="card p-5"><h3 className="font-semibold text-white">Skill 规则</h3><ul className="mt-3 space-y-2 text-xs leading-5" style={{ color: '#9aabbd' }}><li>只返回结构化任务计划</li><li>不访问项目文件和凭据</li><li>由现有多模态、绘图模型执行</li><li>生成结果自动归档到用户画廊</li></ul></section></aside>
            </div>
          </motion.div>
        )}

        {editingAgentSkillId && (
          <OverlayPortal>
          <div className="theme-portal fixed inset-0 z-[90] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm" onMouseDown={closeAgentSkillEditor} role="dialog" aria-modal="true" aria-label="在线编辑 Skill">
            <section className="flex max-h-[90dvh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-surface-border bg-[var(--theme-panel-strong)] shadow-2xl" onMouseDown={event => event.stopPropagation()}>
              <header className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border px-5 py-4">
                <div><h3 className="font-semibold text-white">在线编辑 Skill</h3><p className="mt-1 text-xs text-[var(--theme-text-muted)]">文件：{editingAgentSkillId}.json；ID 不允许修改，其他字段保存后立即生效。</p></div>
                <button type="button" onClick={closeAgentSkillEditor} disabled={savingAgentSkill} className="btn-ghost px-3 py-2 text-sm">关闭</button>
              </header>
              <textarea
                value={agentSkillDraft}
                onChange={event => setAgentSkillDraft(event.target.value)}
                spellCheck={false}
                 className="min-h-[420px] flex-1 resize-y p-5 font-mono text-[13px] leading-6 outline-none"
                 style={{ background: 'var(--theme-panel-strong)', color: 'var(--theme-text)' }}
                aria-label="Skill JSON 内容"
              />
              <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-surface-border px-5 py-4">
                <p className="text-xs text-[var(--theme-text-muted)]">必填：id、name、description、analysisFocus、taskPlan、qualityRules</p>
                <div className="flex gap-2"><button type="button" onClick={closeAgentSkillEditor} disabled={savingAgentSkill} className="btn-ghost px-4 py-2 text-sm">取消</button><button type="button" onClick={() => void saveAgentSkillDraft()} disabled={savingAgentSkill} className="btn-primary flex items-center gap-2 px-4 py-2 text-sm disabled:opacity-50">{savingAgentSkill ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}保存 Skill</button></div>
              </footer>
            </section>
          </div>
          </OverlayPortal>
        )}

        {!loading && tab === 'settings' && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="admin-settings-view max-w-5xl space-y-6">
            <h2 className="text-2xl font-bold text-white">站点设置</h2>

            <div className="card space-y-4 p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: '#67d7c4' }}>全局出站代理</p>
                  <p className="mt-1 text-xs" style={{ color: '#8b6844' }}>配置访问外部 API 时使用的代理。开启后绘图、对话、Sub2API、视频和图床请求会走此代理；本机地址仍直连。供应商自己的代理优先于全局代理。留空表示直连。</p>
                </div>
                <Globe size={18} style={{ color: '#67d7c4' }} />
              </div>
              <div className="flex items-center justify-between gap-3 rounded-lg border border-surface-border/60 px-3 py-2 text-xs" style={{ color: '#dea970' }}>
                <span>{outboundProxy.enabled && outboundProxy.url ? '已启用' : outboundProxy.url ? '已保存，当前直连' : '直连'}</span>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={outboundProxy.enabled}
                    onChange={event => setOutboundProxy(current => ({ ...current, enabled: event.target.checked }))}
                    className="h-4 w-4 accent-[#c9874c]"
                  />
                  启用代理
                </label>
              </div>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>代理 URL</span>
                <input
                  className="input-field text-sm font-mono"
                  value={outboundProxy.url}
                  onChange={event => setOutboundProxy(current => ({ ...current, url: event.target.value }))}
                  placeholder="socks5h://host:port 或 http://host:port"
                  autoComplete="off"
                />
              </label>
              <div className="grid gap-4 md:grid-cols-2">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>用户名</span>
                  <input
                    className="input-field text-sm"
                    value={outboundProxy.username}
                    onChange={event => setOutboundProxy(current => ({ ...current, username: event.target.value }))}
                    placeholder="可空"
                    autoComplete="off"
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>密码</span>
                  <div className="relative">
                    <input
                      className="input-field pr-10 text-sm"
                      type={showOutboundProxyPassword ? 'text' : 'password'}
                      value={outboundProxyPassword}
                      onChange={event => setOutboundProxyPassword(event.target.value)}
                      placeholder={outboundProxy.passwordConfigured ? '留空保持现有密码' : '可空'}
                      autoComplete="new-password"
                    />
                    <button type="button" onClick={() => setShowOutboundProxyPassword(value => !value)} className="absolute right-3 top-1/2 -translate-y-1/2" style={{ color: '#dea970' }} aria-label={showOutboundProxyPassword ? '隐藏密码' : '显示密码'}>
                      {showOutboundProxyPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </label>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void handleTestOutboundProxy()} disabled={testingOutboundProxy || savingOutboundProxy} className="admin-secondary-action flex items-center gap-2 rounded-md border px-4 py-2 text-sm disabled:opacity-60">
                  {testingOutboundProxy ? <RefreshCw size={14} className="animate-spin" /> : <Wifi size={14} />}
                  测试连通
                </button>
                <button type="button" onClick={() => void handleSaveOutboundProxy()} disabled={savingOutboundProxy || testingOutboundProxy} className="btn-primary flex items-center gap-2 px-4 py-2 text-sm disabled:opacity-60">
                  {savingOutboundProxy ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}
                  保存
                </button>
                <button type="button" onClick={() => void handleClearOutboundProxy()} disabled={savingOutboundProxy} className="btn-ghost px-4 py-2 text-sm disabled:opacity-60">清除</button>
              </div>
            </div>

            <form onSubmit={event => void handleChangeAdminPassword(event)} className="card space-y-4 p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: '#67d7c4' }}>账户安全</p>
                  <p className="mt-1 text-xs" style={{ color: '#8b6844' }}>当前管理员：{username}</p>
                </div>
                <Key size={18} style={{ color: '#67d7c4' }} />
              </div>
              <div className="grid gap-4 md:grid-cols-3">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>当前密码</span>
                  <input type="password" value={adminCurrentPassword} onChange={event => setAdminCurrentPassword(event.target.value)} maxLength={72} autoComplete="current-password" required disabled={changingAdminPassword} className="input-field h-10 text-sm" />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>新密码</span>
                  <input type="password" value={adminNewPassword} onChange={event => setAdminNewPassword(event.target.value)} minLength={12} maxLength={72} autoComplete="new-password" required disabled={changingAdminPassword} className="input-field h-10 text-sm" />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>确认新密码</span>
                  <input type="password" value={adminNewPasswordConfirm} onChange={event => setAdminNewPasswordConfirm(event.target.value)} minLength={12} maxLength={72} autoComplete="new-password" required disabled={changingAdminPassword} className="input-field h-10 text-sm" />
                </label>
              </div>
              <div className="flex justify-end border-t border-surface-border/60 pt-4">
                <button type="submit" disabled={changingAdminPassword} className="btn-primary flex min-h-10 items-center gap-2 px-4 text-sm disabled:opacity-60">
                  {changingAdminPassword ? <RefreshCw size={14} className="animate-spin" /> : <Key size={14} />}
                  修改管理员密码
                </button>
              </div>
            </form>

            {/* 基础配置 */}
            <div className="card p-6 space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: '#c9874c' }}>基础配置</p>
              {[
                { key: 'site_name',    label: '站点名称' },
                { key: 'site_desc',    label: '站点描述' },
                { key: 'max_daily_gen',label: '每日最大生成次数' },
              ].map(({ key, label }) => (
                <div key={key}>
                  <label className="text-xs mb-1.5 block font-medium" style={{ color: '#dea970' }}>{label}</label>
                  <input
                    className="input-field text-sm"
                    value={siteConf[key] ?? ''}
                    onChange={e => setSiteConf(prev => ({ ...prev, [key]: e.target.value }))}
                  />
                </div>
              ))}
              <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-surface-border p-3 text-sm" style={{ color: '#dea970' }}>
                <span>允许将新生成图片公开到画廊</span>
                <input
                  type="checkbox"
                  checked={siteConf.allow_public !== 'false'}
                  onChange={event => setSiteConf(previous => ({ ...previous, allow_public: String(event.target.checked) }))}
                  className="h-4 w-4 accent-[#c9874c]"
                />
              </label>
            </div>

            {/* 每日公告 */}
            <div className="card space-y-4 p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div><p className="text-xs font-semibold uppercase tracking-wider" style={{ color: '#c9874c' }}>每日公告</p><p className="mt-1 text-xs" style={{ color: '#8b6844' }}>普通用户登录后每日最多弹出一次；同一浏览器按用户账号隔离。</p></div>
                <label className="inline-flex cursor-pointer items-center gap-2 text-sm" style={{ color: '#dea970' }}><input type="checkbox" checked={siteConf.announcement_enabled === 'true'} onChange={event => setSiteConf(previous => ({ ...previous, announcement_enabled: String(event.target.checked) }))} className="h-4 w-4 accent-[#c9874c]" />启用公告</label>
              </div>
              <label className="block"><span className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>公告标题</span><input className="input-field text-sm" value={siteConf.announcement_title ?? ''} onChange={event => setSiteConf(previous => ({ ...previous, announcement_title: event.target.value }))} maxLength={80} placeholder="例如：平台更新通知" /></label>
              <label className="block"><span className="mb-1.5 flex items-center justify-between text-xs font-medium" style={{ color: '#dea970' }}><span>公告内容</span><span style={{ color: '#8b6844' }}>{(siteConf.announcement_content || '').length}/2000</span></span><textarea className="input-field min-h-40 resize-y text-sm leading-6" value={siteConf.announcement_content ?? ''} onChange={event => setSiteConf(previous => ({ ...previous, announcement_content: event.target.value }))} maxLength={2000} placeholder="填写需要向所有普通用户展示的公告内容，支持换行。" /></label>
              <p className="text-xs" style={{ color: '#8b6844' }}>公告随页面“保存全部设置”一起保存。停用后用户端不再弹出，但标题和内容会保留。</p>
            </div>

            {/* 图片存储配置 */}
            <div className="card p-6 space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: '#c9874c' }}>图片存储</p>

              {/* 当前生效目录 + 统计 */}
              {storageInfo && (
                <div className="rounded-xl p-3 text-xs space-y-1.5" style={{ background: 'rgba(201,135,76,0.07)', border: '1px solid rgba(201,135,76,0.18)' }}>
                  <div className="flex justify-between">
                    <span style={{ color: '#a89070' }}>当前生效目录</span>
                    <span className="min-w-0 break-all text-right font-mono" style={{ color: '#f2e8d8' }}>{storageInfo.uploadDir}</span>
                  </div>
                  <div className="flex justify-between">
                    <span style={{ color: '#a89070' }}>已存图片</span>
                    <span style={{ color: '#f2e8d8' }}>{storageInfo.completedCount} 张（含记录 {storageInfo.imageCount}）</span>
                  </div>
                </div>
              )}

              <div>
                <label className="text-xs mb-1.5 block font-medium" style={{ color: '#dea970' }}>
                  自定义存储目录
                  <span className="ml-2 text-xs" style={{ color: '#6b5030' }}>留空则用默认 ./uploads</span>
                </label>
                <input
                  className="input-field text-sm font-mono"
                  placeholder="例如 D:\\ai-images 或 ./uploads"
                  value={siteConf['upload_dir'] ?? ''}
                  onChange={e => setSiteConf(prev => ({ ...prev, 'upload_dir': e.target.value }))}
                />
                <p className="text-xs mt-1.5" style={{ color: '#8b6844' }}>
                  保存后立即生效，新图片存入此目录。旧图片不会自动迁移。
                </p>
              </div>
            </div>

            {/* 视频存储配置 */}
            <div className="card space-y-4 p-6">
              <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: '#67d7c4' }}>视频存储</p>

              {storageInfo && (
                <div className="space-y-1.5 rounded-lg border border-[rgba(103,215,196,0.18)] bg-[rgba(103,215,196,0.06)] p-3 text-xs">
                  <div className="flex items-start justify-between gap-3">
                    <span className="shrink-0" style={{ color: '#a89070' }}>当前生效目录</span>
                    <span className="min-w-0 break-all text-right font-mono" style={{ color: '#f2e8d8' }}>{storageInfo.videoUploadDir}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span style={{ color: '#a89070' }}>视频记录</span>
                    <span className="text-right" style={{ color: '#f2e8d8' }}>
                      已完成 {storageInfo.completedVideoCount} 条 · 已保存本地 {storageInfo.localVideoCount} 条 · 共 {storageInfo.videoCount} 条
                    </span>
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>
                  自定义视频保存目录
                  <span className="ml-2 text-xs" style={{ color: '#6b5030' }}>留空则用默认 ./videos</span>
                </label>
                <input
                  className="input-field text-sm font-mono"
                  placeholder="例如 D:\\ai-videos 或 ./videos"
                  value={siteConf.video_upload_dir ?? ''}
                  onChange={event => setSiteConf(previous => ({ ...previous, video_upload_dir: event.target.value }))}
                />
                <p className="mt-1.5 text-xs" style={{ color: '#8b6844' }}>
                  保存后立即生效。新完成的视频会下载到该目录，旧视频保留在原目录并可继续访问。
                </p>
              </div>
            </div>

            <div className="card space-y-4 p-6">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: '#c9874c' }}>视频参考图图床</p>
                <span className="flex items-center gap-1.5 text-xs" style={{ color: siteConf.imgbb_api_key_configured === 'true' ? '#67d7c4' : '#8b6844' }}>
                  {siteConf.imgbb_api_key_configured === 'true' ? <CheckCircle size={13} /> : <XCircle size={13} />}
                  {siteConf.imgbb_api_key_configured === 'true' ? '已配置' : '未配置'}
                </span>
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium" style={{ color: '#dea970' }}>ImgBB API Key</label>
                <input
                  className="input-field text-sm font-mono"
                  type="password"
                  autoComplete="new-password"
                  placeholder={siteConf.imgbb_api_key_configured === 'true' ? '留空保持现有密钥' : '输入 ImgBB API Key'}
                  value={siteConf.imgbb_api_key ?? ''}
                  onChange={event => setSiteConf(previous => ({ ...previous, imgbb_api_key: event.target.value, clear_imgbb_api_key: 'false' }))}
                />
              </div>
              {siteConf.imgbb_api_key_configured === 'true' && (
                <label className="flex cursor-pointer items-center gap-2 text-xs" style={{ color: '#a89070' }}>
                  <input
                    type="checkbox"
                    checked={siteConf.clear_imgbb_api_key === 'true'}
                    onChange={event => setSiteConf(previous => ({ ...previous, clear_imgbb_api_key: String(event.target.checked), imgbb_api_key: '' }))}
                    className="h-4 w-4 accent-[#c9874c]"
                  />
                  清除已保存的 ImgBB 密钥
                </label>
              )}
              <a href="https://api.imgbb.com/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs text-[#8ee7d7] hover:text-[#b6f3e8]">
                <ExternalLink size={12} />获取 ImgBB API Key
              </a>
            </div>

            {/* 限流配置 */}
            <div className="card p-6 space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: '#c9874c' }}>
                访问限流
                <span className="ml-2 text-xs font-normal" style={{ color: '#8b6844' }}>实时生效，无需重启</span>
              </p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="text-xs mb-1.5 block font-medium" style={{ color: '#dea970' }}>
                    全程序瞬时并发数
                  </label>
                  <input
                    className="input-field text-sm"
                    type="number"
                    min="1"
                    max="100"
                    placeholder="4"
                    value={siteConf['max_ai_concurrency'] ?? ''}
                    onChange={e => setSiteConf(prev => ({ ...prev, 'max_ai_concurrency': e.target.value }))}
                  />
                  <p className="text-xs mt-1" style={{ color: '#8b6844' }}>同时执行的 AI 请求上限，超过后自动排队</p>
                </div>
                <div>
                  <label className="text-xs mb-1.5 block font-medium" style={{ color: '#dea970' }}>
                    登录限流 (15 分钟内最多尝试)
                  </label>
                  <input
                    className="input-field text-sm"
                    type="number"
                    min="1"
                    max="1000"
                    placeholder="5"
                    value={siteConf['login_rate_limit'] ?? ''}
                    onChange={e => setSiteConf(prev => ({ ...prev, 'login_rate_limit': e.target.value }))}
                  />
                  <p className="text-xs mt-1" style={{ color: '#8b6844' }}>防暴力破解，推荐 3-10</p>
                </div>
                <div>
                  <label className="text-xs mb-1.5 block font-medium" style={{ color: '#dea970' }}>
                    生成限流 (每小时最多生成)
                  </label>
                  <input
                    className="input-field text-sm"
                    type="number"
                    min="1"
                    max="1000"
                    placeholder="20"
                    value={siteConf['generate_rate_limit'] ?? ''}
                    onChange={e => setSiteConf(prev => ({ ...prev, 'generate_rate_limit': e.target.value }))}
                  />
                  <p className="text-xs mt-1" style={{ color: '#8b6844' }}>限制单个访问来源的提交频率，推荐 20-50</p>
                </div>
              </div>
            </div>

            <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }}
              onClick={handleSaveSite}
              className="btn-primary flex items-center gap-2 py-2.5 px-5 text-sm">
              <Save size={14} />保存所有设置
            </motion.button>
          </motion.div>
        )}
        </div>
      </main>
    </div>
  );
}
