import { apiClient as api } from '../../core/http/client';
import type { ImageAspectRatio } from '../workspace/contracts';

export interface PromptOptions {
  product: string;
  model?: string;
  scene?: string;
  category?: string;
  style?: string;
  extra?: string;
}
export interface PromptDropdownOptions {
  scenes: Record<string, string>;
  categories: Record<string, string>;
  styles: Record<string, string>;
  productUnderstanding?: { enabled: boolean; available: boolean };
}
export const getPromptOptions = () =>
  api.get<PromptDropdownOptions>('/prompt/options', { timeout: 5_000 }).then(r => r.data);

// 商品需求识别：一张商品图 + 文字需求 → 结构化理解 + 可直接生图的提示词
export interface ProductUnderstandingOptions {
  productImage: string;
  requirement: string;
  scene?: string;
  category?: string;
  style?: string;
}
export interface ProductUnderstandingResult {
  understanding: {
    productName: string;
    category: string;
    materials: string[];
    colors: string[];
    sellingPoints: string[];
    targetAudience: string;
    scene: string;
    mustKeep: string[];
  };
  prompt: string;
  negativePrompt: string;
}
export const understandProductRequest = (data: ProductUnderstandingOptions) =>
  api.post<ProductUnderstandingResult>('/prompt/product-understanding', data, { timeout: 70_000 }).then(r => r.data);

export interface TextPromptModelOptions {
  defaultModel: string;
  models: string[];
  labels: Record<string, string>;
}

export const getTextPromptModels = () =>
  api.get<TextPromptModelOptions>('/prompt/language-models', { timeout: 5_000 }).then(r => r.data);

export const getMultimodalPromptModels = () =>
  api.get<TextPromptModelOptions>('/prompt/multimodal-models', { timeout: 5_000 }).then(r => r.data);

export const generateTextPrompt = (data: PromptOptions) =>
  api.post<{ prompt: string }>('/prompt/generate', data, { timeout: 35_000 }).then(r => r.data);

interface ReferenceImageAnalysis {
  composition: string;
  lighting: string;
  palette: string;
  background: string;
  camera: string;
  visualStyle: string;
  transferableElements: string[];
  avoid: string[];
}

export interface Img2ImgPromptResult {
  analysis: ReferenceImageAnalysis;
  prompt: string;
  negativePrompt: string;
}

export interface Img2ImgPromptOptions extends PromptOptions {
  productImage: string;
  referenceImage: string;
}

export const generateMultimodalImg2ImgPrompt = (data: Img2ImgPromptOptions) =>
  api.post<Img2ImgPromptResult>('/prompt/img2img', data, { timeout: 70_000 }).then(r => r.data);

type ProductAnalysisDimensionKey =
  | 'subjectClarity'
  | 'composition'
  | 'lighting'
  | 'background'
  | 'commercialReadiness';

interface ProductAnalysisDimension {
  key: ProductAnalysisDimensionKey;
  label: string;
  score: number;
  comment: string;
}

export interface ProductImageAnalysisResult {
  productName: string;
  category: string;
  visualSummary: string;
  overallScore: number;
  dimensions: ProductAnalysisDimension[];
  strengths: string[];
  improvements: string[];
}

export const analyzeProductImageWithMultimodal = (data: { productImage: string; model?: string }) =>
  api.post<ProductImageAnalysisResult>(
    '/prompt/product-analysis',
    data,
    { timeout: 70_000 },
  ).then(r => r.data);

export interface ProductCopyOptions {
  productImage: string;
  productName?: string;
  platform?: 'general' | 'taobao' | 'jd' | 'douyin' | 'xiaohongshu';
  tone?: 'professional' | 'concise' | 'lifestyle';
  extra?: string;
  model?: string;
}

export interface ProductCopyResult {
  titles: string[];
  description: string;
  sellingPoints: string[];
  keywords: string[];
  audience: string;
}

export const generateProductCopyWithMultimodal = (data: ProductCopyOptions) =>
  api.post<ProductCopyResult>('/prompt/product-copy', data, { timeout: 70_000 }).then(r => r.data);

export type ProductSuitePlatform =
  | 'taobao' | 'jd' | 'douyin' | 'xiaohongshu' | 'pinduoduo'
  | 'amazon' | 'shopify' | 'ebay' | 'etsy' | 'tiktok' | 'shopee'
  | 'temu' | 'shein' | 'aliexpress' | 'walmart' | 'lazada';

export interface ProductSuitePromptOptions {
  product: string;
  platform: ProductSuitePlatform;
  count: number;
  mainCount?: number;
  detailCount?: number;
  extra?: string;
  productImage: string;
  referenceImages?: string[];
  presetId?: string;
  categoryPresetId?: string;
  subcategoryId?: string;
  webSearch?: boolean;
}

export interface ProductSuitePromptItem {
  imageType: 'main' | 'sub';
  scene: string;
  goal: string;
  prompt: string;
  negativePrompt: string;
  size: '1024x1024' | '1792x1024' | '1024x1792';
  aspectRatio?: ImageAspectRatio;
  conversionDriver?: 'visual' | 'pain' | 'emotion';
  onImageHeadline?: string;
  supportLabels?: string[];
  styleLock?: string;
}

export interface TrendSearchHit {
  title: string;
  url: string;
  snippet: string;
  imageUrl?: string;
}

export interface TrendReferenceImage {
  url: string;
  title: string;
  sourceUrl: string;
}

export interface TrendStyle {
  id: string;
  name: string;
  cues: string;
  avoid: string;
  sourceTitles: string[];
}

export interface TrendBrief {
  platform: string;
  category: string;
  queriedAt: string;
  query: string;
  skipped?: boolean;
  reason?: string;
  styles: TrendStyle[];
  hits: TrendSearchHit[];
  images: TrendReferenceImage[];
}

export interface ProductSuitePromptResult {
  platform: string;
  prompts: ProductSuitePromptItem[];
  trendBrief?: TrendBrief;
  categoryBoard?: string;
}

export interface EcommerceSkill {
  id: string;
  name: string;
  description: string;
  analysisFocus: string[];
  taskPlan: string[];
  qualityRules: string[];
}

export const getEcommerceSkills = () =>
  api.get<{ skills: EcommerceSkill[] }>('/prompt/ecommerce-skills').then(r => r.data);

export const generateProductSuitePromptsWithMultimodal = (data: ProductSuitePromptOptions & { skillId?: string }) =>
  api.post<ProductSuitePromptResult>('/prompt/product-suite', data, { timeout: 120_000 }).then(r => r.data);
