import sharp from 'sharp';
import { platformLabel, platformRulesPrompt, platformShotRatio } from './platformCatalog';
import { HttpError } from '../utils/httpError';
import { logger } from '../utils/logger';
import { loadLanguageModelConfig, resolveLanguageModel, type ResolvedLanguageModel } from './languageModelConfig';
import { prisma } from '../utils/prisma';
import { withAiConcurrencyLimit } from './aiConcurrency';
import { FEATURE_MODEL_GROUP } from './modelGroups';
import { languageChatErrorMessage, requestLanguageChat, type LanguageChatMessage } from './languageClient';
import { CATEGORY_SHOT_NOTE, formatTrendBriefForPrompt, loadTrendReferenceImages, type TrendBrief } from './trendSearch';
import { composeImageReferenceBoard } from './imageReferenceBoard';
import { researchSuiteStyles } from './mcp/tools';

const ALLOWED_IMAGE_MIME_TYPES = new Map<string, SupportedImageFormat>([
  ['image/png', 'png'],
  ['image/jpeg', 'jpeg'],
  ['image/webp', 'webp'],
] as const);

const MAX_IMAGE_INPUT_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_DATA_URI_BYTES = 7 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const MAX_NORMALIZED_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_NORMALIZED_DIMENSION = 2048;
const MAX_ANALYSIS_ITEM_COUNT = 8;
const MAX_SUITE_REFERENCE_IMAGES = 4;

const DATA_URI_PATTERN = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

type SupportedImageFormat = 'png' | 'jpeg' | 'webp';

export interface VisionPromptRequest {
  product: string;
  scene?: string;
  category?: string;
  style?: string;
  extra?: string;
  productImage: string;
  referenceImage: string;
}

interface VisionPromptAnalysis {
  composition: string;
  lighting: string;
  palette: string;
  background: string;
  camera: string;
  visualStyle: string;
  transferableElements: string[];
  avoid: string[];
}

export interface VisionPromptResult {
  analysis: VisionPromptAnalysis;
  prompt: string;
  negativePrompt: string;
}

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

export interface ProductCopyRequest {
  productImage: string;
  productName?: string;
  platform?: string;
  tone?: string;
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

export interface EcommerceSkill {
  id: string;
  name: string;
  description: string;
  analysisFocus: string[];
  taskPlan: string[];
  qualityRules: string[];
}

export const ECOMMERCE_SKILLS: readonly EcommerceSkill[] = [
  {
    id: 'main-detail-commerce',
    name: '电商主图＋详情图',
    description: '先识别商品事实，再拆分主图、卖点图、细节图和场景图。',
    analysisFocus: ['商品主体与材质', '核心卖点与可验证功能', '适合电商转化的构图和信息层级'],
    taskPlan: ['产品事实分析', '检索目标平台品类热门风格类型', '主图任务拆分', '详情图任务拆分', '生成提示词与负面约束', '批量生图与结果整理'],
    qualityRules: ['商品主体必须保持一致', '不得凭空添加品牌、文字或不存在的功能', '主图清晰突出主体，详情图展示真实使用价值'],
  },
  {
    id: 'product-hero',
    name: '高转化商品主图',
    description: '围绕点击率和首屏识别度，生成多套主图方向。',
    analysisFocus: ['商品轮廓和识别点', '第一眼视觉焦点', '背景、留白与平台展示比例'],
    taskPlan: ['商品识别', '主视觉方向拆分', '背景与光线规划', '主图提示词生成', '主图批量生成'],
    qualityRules: ['商品完整可见', '视觉焦点集中', '避免复杂背景和无依据装饰'],
  },
  {
    id: 'detail-story',
    name: '详情页卖点故事',
    description: '围绕材质、功能、使用场景和信任感拆解详情图。',
    analysisFocus: ['材质与工艺细节', '用户使用场景', '可视化卖点和信任要素'],
    taskPlan: ['产品细节识别', '卖点分组', '详情场景拆分', '分镜提示词生成', '详情图批量生成'],
    qualityRules: ['细节必须来自产品图', '禁止夸大功效', '每张图表达一个清晰卖点'],
  },
  {
    id: 'ecom-details-image',
    name: 'Ecom Details · Campaign Style Lock',
    description: '来自 liangdabiao/ecom-details-image：锁定整套视觉语言，按转化驱动力规划主图、PDP 详情图、社媒和营销素材。',
    analysisFocus: ['判断视觉驱动、痛点驱动或情感价值驱动', '识别产品事实、受众、平台和核心转化目标', '建立固定色板、冷暖调、光线、背景、字体和布局的 Campaign Style Lock', '匹配主图、生活方式、细节特写、信息图、UGC、场景和营销素材类型'],
    taskPlan: ['建立视觉简报与转化驱动力诊断', '检索目标平台品类热门风格类型', '生成 Campaign Style Lock 并原样应用到全部分镜', '规划商品主图和 PDP 详情页图片序列', '按每张图的目标生成精简可执行 Prompt', '调用参考图生图并保持产品一致性', '检查整套图的色板、光线、背景和布局漂移'],
    qualityRules: ['商品事实只来自产品图和用户确认信息', '固定 2-3 个主色与 1 个强调色并使用明确色值', '每张图明确产品占比和至少 45% 留白', '每条 Prompt 包含具体负面约束，禁止假 Logo、水印和无证据承诺', '整套图禁止色板、字体、光线、背景和图标风格漂移', '一张图只表达一个主要转化目标'],
  },
];

export const ECOMMERCE_SKILLS_CONFIG_KEY = 'ecommerce_agent_skills';

export function normalizeEcommerceSkill(value: unknown): EcommerceSkill | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const id = typeof item.id === 'string' ? item.id.trim().toLowerCase() : '';
  const name = typeof item.name === 'string' ? item.name.trim().slice(0, 100) : '';
  const description = typeof item.description === 'string' ? item.description.trim().slice(0, 300) : '';
  const list = (input: unknown, max: number) => Array.isArray(input) ? input.filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean).slice(0, max) : [];
  if (!/^[a-z0-9][a-z0-9_-]{2,63}$/.test(id) || !name || !description) return null;
  const analysisFocus = list(item.analysisFocus, 12);
  const taskPlan = list(item.taskPlan, 12);
  const qualityRules = list(item.qualityRules, 12);
  if (!analysisFocus.length || !taskPlan.length || !qualityRules.length) return null;
  return { id, name, description, analysisFocus, taskPlan, qualityRules };
}

export function getEcommerceSkills(): EcommerceSkill[] {
  return ECOMMERCE_SKILLS.map(skill => ({ ...skill, analysisFocus: [...skill.analysisFocus], taskPlan: [...skill.taskPlan], qualityRules: [...skill.qualityRules] }));
}

/**
 * Suite skills now live in the Agent Skill library (workspace "suite"); the legacy
 * `ecommerce_agent_skills` site config is migrated into it on first use and is only
 * read directly when the library is unavailable.
 */
export async function loadConfiguredEcommerceSkills(): Promise<EcommerceSkill[]> {
  try {
    const { listAgentSkills, suiteSkillShape } = await import('./agentSkills');
    const library = (await listAgentSkills({ workspace: 'suite', enabledOnly: true }))
      .map(suiteSkillShape)
      .flatMap(skill => {
        const normalized = skill ? normalizeEcommerceSkill(skill) : null;
        return normalized ? [normalized] : [];
      });
    if (library.length) return library;
  } catch (error) {
    logger.warn(`Agent skill library unavailable; using legacy ecommerce skills: ${error instanceof Error ? error.message : String(error)}`);
  }
  return loadLegacyEcommerceSkills();
}

async function loadLegacyEcommerceSkills(): Promise<EcommerceSkill[]> {
  const stored = await prisma.siteConfig.findUnique({ where: { key: ECOMMERCE_SKILLS_CONFIG_KEY } });
  if (!stored?.value) return getEcommerceSkills();
  try {
    const parsed: unknown = JSON.parse(stored.value);
    if (!Array.isArray(parsed)) return getEcommerceSkills();
    const skills = parsed.map(normalizeEcommerceSkill).filter((skill): skill is EcommerceSkill => Boolean(skill));
    const defaults = getEcommerceSkills();
    return skills.length > 0
      ? [...skills, ...defaults.filter(defaultSkill => !skills.some(skill => skill.id === defaultSkill.id))]
      : defaults;
  } catch {
    return getEcommerceSkills();
  }
}

export interface ProductSuitePromptRequest {
  product: string;
  platform: string;
  count: number;
  mainCount?: number;
  detailCount?: number;
  skillId?: string;
  extra?: string;
  productImage: string;
  productImages?: string[];
  referenceImages: string[];
  platformTemplates?: ProductSuitePromptItem[];
  categoryTemplates?: ProductSuitePromptItem[];
  webSearch?: boolean;
}

export interface ProductSuiteTemplateRequest {
  name: string;
  platform: string;
  count: number;
  referenceImages: string[];
}

export interface ProductSuitePromptItem {
  imageType: 'main' | 'sub';
  scene: string;
  goal: string;
  prompt: string;
  negativePrompt: string;
  size: '1024x1024' | '1792x1024' | '1024x1792';
  aspectRatio?: string;
  conversionDriver?: 'visual' | 'pain' | 'emotion';
  onImageHeadline?: string;
  supportLabels?: string[];
  styleLock?: string;
}

export interface ProductSuitePromptResult {
  platform: string;
  prompts: ProductSuitePromptItem[];
  trendBrief?: TrendBrief;
  categoryBoard?: string;
}

type VisionModelConfig = ResolvedLanguageModel;

const PRODUCT_ANALYSIS_DIMENSIONS: Array<{
  key: ProductAnalysisDimensionKey;
  label: string;
}> = [
  { key: 'subjectClarity', label: '主体清晰度' },
  { key: 'composition', label: '构图表现' },
  { key: 'lighting', label: '光线质感' },
  { key: 'background', label: '背景控制' },
  { key: 'commercialReadiness', label: '电商转化力' },
];

function visionUserContent(text: string, images: string[]): LanguageChatMessage['content'] {
  return [
    { type: 'text', text },
    ...images.map(image => ({ type: 'image_url' as const, image_url: { url: image } })),
  ];
}

/**
 * The route performs this cheap check before Sharp reads the image. It prevents
 * oversized and malformed base64 payloads from reaching image decoding.
 */
export function isSupportedVisionImageDataUri(value: unknown): value is string {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > MAX_IMAGE_DATA_URI_BYTES) {
    return false;
  }
  const match = DATA_URI_PATTERN.exec(value);
  return Boolean(match && match[2].length % 4 === 0);
}

function imageDataUriParts(value: string, field: string): { mimeType: string; image: Buffer } {
  if (!isSupportedVisionImageDataUri(value)) {
    throw new HttpError(400, `${field} must be a PNG, JPEG, or WebP data URI within the size limit`);
  }

  const match = DATA_URI_PATTERN.exec(value);
  if (!match) {
    throw new HttpError(400, `${field} must be a PNG, JPEG, or WebP data URI within the size limit`);
  }

  const image = Buffer.from(match[2], 'base64');
  if (image.length === 0 || image.length > MAX_IMAGE_INPUT_BYTES) {
    throw new HttpError(400, `${field} exceeds the 5 MB image size limit`);
  }
  return { mimeType: match[1], image };
}

async function normalizeToJpeg(image: Buffer, maxDimension: number): Promise<Buffer> {
  const normalized = await sharp(image, {
    limitInputPixels: MAX_IMAGE_PIXELS,
    failOn: 'error',
    animated: false,
  })
    .rotate()
    .resize({
      width: maxDimension,
      height: maxDimension,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 86, progressive: true, chromaSubsampling: '4:4:4' })
    .toBuffer();

  if (normalized.length <= MAX_NORMALIZED_IMAGE_BYTES) return normalized;

  return sharp(normalized, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'error' })
    .jpeg({ quality: 72, progressive: true, chromaSubsampling: '4:2:0' })
    .toBuffer();
}

/**
 * Verify the real image format and dimensions, then make a compact, upright
 * JPEG data URI for the vision provider. Input images are never persisted.
 */
export async function normalizeVisionImage(value: string, field: string, maxDimension = MAX_NORMALIZED_DIMENSION): Promise<string> {
  const { mimeType, image } = imageDataUriParts(value, field);
  const expectedFormat = ALLOWED_IMAGE_MIME_TYPES.get(mimeType);

  try {
    const metadata = await sharp(image, {
      limitInputPixels: MAX_IMAGE_PIXELS,
      failOn: 'error',
      animated: false,
    }).metadata();
    const actualFormat = metadata.format as SupportedImageFormat | undefined;
    const pixelCount = (metadata.width || 0) * (metadata.height || 0);

    if (
      !expectedFormat
      || actualFormat !== expectedFormat
      || !metadata.width
      || !metadata.height
      || pixelCount <= 0
      || pixelCount > MAX_IMAGE_PIXELS
    ) {
      throw new Error('Image metadata is invalid');
    }

    const normalized = await normalizeToJpeg(image, maxDimension);
    if (normalized.length === 0 || normalized.length > MAX_NORMALIZED_IMAGE_BYTES) {
      throw new Error('Normalized image is too large');
    }
    return `data:image/jpeg;base64,${normalized.toString('base64')}`;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, `${field} must contain a valid PNG, JPEG, or WebP image`);
  }
}

async function loadVisionModelConfig(requestedModel?: string): Promise<VisionModelConfig> {
  const config = await loadLanguageModelConfig(FEATURE_MODEL_GROUP.productAnalysis);
  return resolveLanguageModel(config, requestedModel);
}

function buildSystemPrompt(): string {
  return `You are a visual prompt engineer for product image-to-image generation.
The user sends two images in this exact order:
1. Product image: it is the only authoritative product subject. Preserve its visible shape, material, colour, proportions, and product-specific details.
2. Reference image: use it only to extract transferable composition, framing, lighting, palette, atmosphere, background approach, and visual style.

Never copy or recreate the reference image's product, person, face, text, logo, watermark, trademark, or brand identity. Do not replace the product-image subject with anything from the reference image.
Write the final prompt and negative prompt in Chinese. Respect the optional product information as supporting context, but image one remains authoritative for product details.

Return one JSON object only, without markdown or commentary, with exactly this shape:
{
  "analysis": {
    "composition": "string",
    "lighting": "string",
    "palette": "string",
    "background": "string",
    "camera": "string",
    "visualStyle": "string",
    "transferableElements": ["string"],
    "avoid": ["string"]
  },
  "prompt": "string",
  "negativePrompt": "string"
}`;
}

function buildUserMessage(request: VisionPromptRequest): string {
  return [
    `Product name: ${request.product}`,
    request.category ? `Product category: ${request.category}` : '',
    request.scene ? `Target scene: ${request.scene}` : '',
    request.style ? `Requested style: ${request.style}` : '',
    request.extra ? `Additional requirements: ${request.extra}` : '',
    'Image one is the product image. Image two is the reference image.',
  ].filter(Boolean).join('\n');
}

function readString(value: unknown, path: string, minLength: number, maxLength: number): string {
  if (typeof value !== 'string') throw new Error(`${path} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length < minLength || trimmed.length > maxLength) {
    throw new Error(`${path} must contain ${minLength} to ${maxLength} characters`);
  }
  return trimmed;
}

function readStringList(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.length > MAX_ANALYSIS_ITEM_COUNT) {
    throw new Error(`${path} must be an array with at most ${MAX_ANALYSIS_ITEM_COUNT} items`);
  }
  return value.map((item, index) => readString(item, `${path}[${index}]`, 1, 240));
}

function readStringListWithin(
  value: unknown,
  path: string,
  minItems: number,
  maxItems: number,
  maxItemLength = 240,
): string[] {
  if (!Array.isArray(value) || value.length < minItems || value.length > maxItems) {
    throw new Error(`${path} must contain ${minItems} to ${maxItems} items`);
  }
  return value.map((item, index) => readString(item, `${path}[${index}]`, 1, maxItemLength));
}

function readScore(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) {
    throw new Error(`${path} must be an integer from 0 to 100`);
  }
  return value;
}

function hasExactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const actualKeys = Object.keys(value).sort();
  const expectedKeys = [...keys].sort();
  return actualKeys.length === expectedKeys.length
    && actualKeys.every((key, index) => key === expectedKeys[index]);
}

function unwrapJsonFence(content: string): string {
  const trimmed = content.trim();
  const match = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(trimmed)
    || /^```(?:json)?\s*([\s\S]*?)```\s*$/i.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

/** Parse and validate the provider output before exposing it to the client. */
export function parseVisionPromptResponse(content: string): VisionPromptResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(unwrapJsonFence(content));
  } catch {
    throw new HttpError(502, 'The visual prompt model returned invalid structured data');
  }

  try {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('response must be an object');
    }
    const response = parsed as Record<string, unknown>;
    if (!hasExactKeys(response, ['analysis', 'prompt', 'negativePrompt'])) {
      throw new Error('response has an unexpected shape');
    }
    if (!response.analysis || typeof response.analysis !== 'object' || Array.isArray(response.analysis)) {
      throw new Error('analysis must be an object');
    }
    const analysis = response.analysis as Record<string, unknown>;
    if (!hasExactKeys(analysis, [
      'composition',
      'lighting',
      'palette',
      'background',
      'camera',
      'visualStyle',
      'transferableElements',
      'avoid',
    ])) {
      throw new Error('analysis has an unexpected shape');
    }

    return {
      analysis: {
        composition: readString(analysis.composition, 'analysis.composition', 1, 600),
        lighting: readString(analysis.lighting, 'analysis.lighting', 1, 600),
        palette: readString(analysis.palette, 'analysis.palette', 1, 600),
        background: readString(analysis.background, 'analysis.background', 1, 600),
        camera: readString(analysis.camera, 'analysis.camera', 1, 600),
        visualStyle: readString(analysis.visualStyle, 'analysis.visualStyle', 1, 600),
        transferableElements: readStringList(analysis.transferableElements, 'analysis.transferableElements'),
        avoid: readStringList(analysis.avoid, 'analysis.avoid'),
      },
      prompt: readString(response.prompt, 'prompt', 1, 4_000),
      negativePrompt: readString(response.negativePrompt, 'negativePrompt', 1, 2_000),
    };
  } catch {
    throw new HttpError(502, 'The visual prompt model returned invalid structured data');
  }
}

export async function generateVisionPrompt(request: VisionPromptRequest): Promise<VisionPromptResult> {
  const config = await loadVisionModelConfig();
  const [productImage, referenceImage] = await Promise.all([
    normalizeVisionImage(request.productImage, 'productImage'),
    normalizeVisionImage(request.referenceImage, 'referenceImage'),
  ]);

  const startedAt = Date.now();
  const result = await withAiConcurrencyLimit(() => requestLanguageChat({
    model: config.model,
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    apiProtocol: config.apiProtocol,
    messages: [
      { role: 'system', content: buildSystemPrompt() },
      {
        role: 'user',
        content: visionUserContent(buildUserMessage(request), [productImage, referenceImage]),
      },
    ],
    temperature: 0.2,
    maxTokens: 1_200,
    jsonMode: true,
    timeoutMs: 120_000,
  }));

  if (!result.ok) {
    logger.error(`Visual prompt model error (${result.status})`);
    throw new HttpError(502, languageChatErrorMessage(result.payload, result.status, '视觉提示词模型请求失败'));
  }

  const content = result.content;
  if (!content) {
    throw new HttpError(502, 'The visual prompt model returned no structured data');
  }

  const parsed = parseVisionPromptResponse(content);
  logger.info(`Visual img2img prompt generated in ${Date.now() - startedAt}ms`);
  return parsed;
}

function productAnalysisSystemPrompt(): string {
  return `You are a senior ecommerce product-image reviewer. Evaluate only what is visibly supported by the image. Do not invent a brand, material, function, specification, certification, or promotional claim.

Score these five dimensions independently with an integer from 0 to 100:
- subjectClarity: product visibility, focus, completeness, and recognisability
- composition: framing, balance, spacing, angle, and hierarchy
- lighting: exposure, shadow control, texture, and colour accuracy
- background: cleanliness, distraction control, and separation from the product
- commercialReadiness: suitability as a main ecommerce image and ability to communicate value quickly

Write all user-facing strings in concise Chinese. Give practical improvements that a designer or photographer can execute.
Return one JSON object only, without markdown or commentary, with exactly this shape:
{
  "productName": "string",
  "category": "string",
  "visualSummary": "string",
  "dimensions": [
    { "key": "subjectClarity", "score": 0, "comment": "string" },
    { "key": "composition", "score": 0, "comment": "string" },
    { "key": "lighting", "score": 0, "comment": "string" },
    { "key": "background", "score": 0, "comment": "string" },
    { "key": "commercialReadiness", "score": 0, "comment": "string" }
  ],
  "strengths": ["string"],
  "improvements": ["string"]
}`;
}

function productCopySystemPrompt(): string {
  return `You are a professional Chinese ecommerce copywriter. Inspect the product image and create accurate, conversion-oriented copy based only on visible evidence and the user's optional context.

Rules:
1. Never invent a brand, model number, material, dimension, function, certification, origin, discount, efficacy, or guarantee.
2. Do not use absolute or legally risky claims such as 最, 第一, 顶级, 100%, 永久, 治愈, or guaranteed results.
3. Produce three meaningfully different Chinese title options suitable for the requested platform.
4. Keep descriptive words concrete and useful for search or merchandising, not empty hype.
5. The description must read naturally and may mention uncertainty conservatively when the image does not establish a fact.

Return one JSON object only, without markdown or commentary, with exactly this shape:
{
  "titles": ["string", "string", "string"],
  "description": "string",
  "sellingPoints": ["string"],
  "keywords": ["string"],
  "audience": "string"
}`;
}

function productSuiteSystemPrompt(): string {
  return `You are the ecom-pdp conversion and image-pack engine. Follow this workflow exactly before writing any image prompt.

1. Resolve facts by priority: confirmed user requirement, authoritative product images, supplied context, then conservative inference. Product shape, colour, material, construction, logo, labels, packaging, accessories and functions may never be invented.
2. Diagnose exactly one primary conversion driver: visual, pain, or emotion. Every frame must serve it.
3. Build a Buyer Reason Card internally: target buyer, purchase trigger, belief shift, one primary selling reason, visible proof, and risk reversal. If evidence is absent, do not invent hard data, certification, review, price, warranty or performance claims.
4. Build one Campaign Style Lock and repeat it verbatim at the beginning of every prompt. It must define visual direction, 2-3 fixed colours plus one accent colour, temperature, font-placeholder system, background, lighting, layout, icon style, product scale and placement. Use clean premium ecommerce photography, generous whitespace and stable product identity.
5. Apply the Image Copy Gate before each prompt: one frame objective, one 3-7 word headline, up to four concise support labels, and no long paragraph. Ask the image model for readable headline placeholders rather than fabricated brand copy when exact text is uncertain.
6. The first requested block is the main-image stack and optimizes CTR. The following block is the PDP detail stack and optimizes CVR. Compose each block at the aspect ratio given in the user message. Do not mention pixel dimensions. Include distinct mechanism, benefit, usage, scenario, comparison, trust/proof-placeholder and FAQ/risk-reversal jobs when count permits. Do not produce decorative duplicate frames.
7. The authoritative product images all depict the same real product. Style references are never product identity references: borrow only composition, lighting, palette, background, camera language, whitespace and layout; never copy their products, people, logos, text, packaging or brand.
8. If a platform-category style brief is supplied, treat it as current marketplace style-type research only. Adapt composition, lighting, palette, background and camera language. Never copy a researched product, shop, person, logo, package or on-image text.
9. Prompts must be executable English image prompts. User-facing scene, goal and headline may be concise Chinese. Every prompt must preserve the real product and repeat the exact same Campaign Style Lock.

Return one strict JSON object only:
{
  "prompts": [
    {
      "imageType": "main | sub",
      "scene": "concise Chinese frame name",
      "goal": "concise Chinese conversion job",
      "prompt": "complete executable English prompt beginning with the shared Campaign Style Lock",
      "negativePrompt": "specific exclusions including product drift and unsupported claims",
      "size": "1024x1024 | 1024x1792",
      "conversionDriver": "visual | pain | emotion",
      "onImageHeadline": "3-7 word headline",
      "supportLabels": ["short label"],
      "styleLock": "the exact shared Campaign Style Lock"
    }
  ]
}
Return exactly the requested count, use exactly the requested main/detail split, keep exactly one shared styleLock string, and include no markdown or commentary.`;
}

function productSuiteTemplateSystemPrompt(): string {
  return `You are a senior ecommerce art director creating reusable main-image and supporting-image templates for a target store.
All supplied images are visual references. Extract only reusable composition, lighting, palette, background, camera language, shot sequence, and merchandising intent. Never copy or name their products, people, logos, text, prices, or brand identity.

Create a coherent, product-neutral template set for the requested ecommerce platform and store. The first item must be the only main-image template: it is designed to improve click-through rate, keeps 待生成商品 fully clear and approximately 70% of the frame, and uses either a clean white background or a shallow-depth-of-field blurred background. Every remaining item must be a supporting-image template designed to improve conversion through believable product-use scenarios and context. Each prompt must use the phrase "待生成商品" for the future product subject and must explicitly preserve that future product's actual shape, proportions, colour, material, construction, and visible details. Do not assume a category, material, function, accessory, claim, specification, model, or person.

Write all strings in concise Chinese. Return exactly the requested number of items as one JSON object only, with no markdown or commentary:
{
  "prompts": [
    {
      "imageType": "main | sub",
      "scene": "short reusable shot name",
      "goal": "merchandising purpose",
      "prompt": "complete product-neutral Chinese image-generation template",
      "negativePrompt": "Chinese exclusions for this shot",
      "size": "1024x1024 | 1792x1024 | 1024x1792"
    }
  ]
}
Use only the three exact size values above. Do not put text, logos, watermarks, prices, or UI overlays in generated images.`;
}

const SUITE_PLATFORM_LABELS: Record<string, string> = {
  taobao: '淘宝 / 天猫',
  jd: '京东',
  douyin: '抖音电商',
  xiaohongshu: '小红书',
  pinduoduo: '拼多多',
  amazon: 'Amazon',
  shopify: 'Shopify / 独立站',
  ebay: 'eBay',
  etsy: 'Etsy',
  tiktok: 'TikTok Shop',
  shopee: 'Shopee / Lazada',
};

function suitePlatformLabel(platform: string): string {
  return SUITE_PLATFORM_LABELS[platform] || platformLabel(platform);
}

async function requestProductVisionContent(
  config: VisionModelConfig,
  systemPrompt: string,
  userMessage: string,
  productImage: string | string[],
  maxTokens: number,
): Promise<string> {
  const productImages = Array.isArray(productImage) ? productImage : [productImage];
  const result = await withAiConcurrencyLimit(() => requestLanguageChat({
    model: config.model,
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    apiProtocol: config.apiProtocol,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: visionUserContent(userMessage, productImages) },
    ],
    temperature: 0.25,
    maxTokens,
    jsonMode: true,
    timeoutMs: 120_000,
  }));

  if (!result.ok) {
    logger.error(`Product vision model error (${result.status})`);
    throw new HttpError(502, languageChatErrorMessage(result.payload, result.status, '产品视觉模型请求失败'));
  }

  if (!result.content) {
    throw new HttpError(502, 'The product vision model returned no structured data');
  }
  return result.content;
}

export function parseProductImageAnalysisResponse(content: string): ProductImageAnalysisResult {
  try {
    const parsed = JSON.parse(unwrapJsonFence(content)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('response must be an object');
    const response = parsed as Record<string, unknown>;
    if (!hasExactKeys(response, [
      'productName', 'category', 'visualSummary', 'dimensions', 'strengths', 'improvements',
    ])) throw new Error('response has an unexpected shape');

    if (!Array.isArray(response.dimensions) || response.dimensions.length !== PRODUCT_ANALYSIS_DIMENSIONS.length) {
      throw new Error('dimensions must contain all scoring dimensions');
    }

    const dimensionsByKey = new Map<ProductAnalysisDimensionKey, ProductAnalysisDimension>();
    response.dimensions.forEach((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`dimensions[${index}] is invalid`);
      const dimension = item as Record<string, unknown>;
      if (!hasExactKeys(dimension, ['key', 'score', 'comment'])) throw new Error(`dimensions[${index}] has an unexpected shape`);
      const definition = PRODUCT_ANALYSIS_DIMENSIONS.find(candidate => candidate.key === dimension.key);
      if (!definition || dimensionsByKey.has(definition.key)) throw new Error(`dimensions[${index}].key is invalid`);
      dimensionsByKey.set(definition.key, {
        key: definition.key,
        label: definition.label,
        score: readScore(dimension.score, `dimensions[${index}].score`),
        comment: readString(dimension.comment, `dimensions[${index}].comment`, 1, 300),
      });
    });

    const dimensions = PRODUCT_ANALYSIS_DIMENSIONS.map(definition => {
      const dimension = dimensionsByKey.get(definition.key);
      if (!dimension) throw new Error(`dimension ${definition.key} is missing`);
      return dimension;
    });
    const overallScore = Math.round(
      dimensions.reduce((total, dimension) => total + dimension.score, 0) / dimensions.length,
    );

    return {
      productName: readString(response.productName, 'productName', 1, 100),
      category: readString(response.category, 'category', 1, 100),
      visualSummary: readString(response.visualSummary, 'visualSummary', 1, 600),
      overallScore,
      dimensions,
      strengths: readStringListWithin(response.strengths, 'strengths', 1, 6),
      improvements: readStringListWithin(response.improvements, 'improvements', 1, 6),
    };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'The product analysis model returned invalid structured data');
  }
}

export function parseProductCopyResponse(content: string): ProductCopyResult {
  try {
    const parsed = JSON.parse(unwrapJsonFence(content)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('response must be an object');
    const response = parsed as Record<string, unknown>;
    if (!hasExactKeys(response, ['titles', 'description', 'sellingPoints', 'keywords', 'audience'])) {
      throw new Error('response has an unexpected shape');
    }

    return {
      titles: readStringListWithin(response.titles, 'titles', 3, 3, 120),
      description: readString(response.description, 'description', 1, 1_200),
      sellingPoints: readStringListWithin(response.sellingPoints, 'sellingPoints', 2, 6),
      keywords: readStringListWithin(response.keywords, 'keywords', 4, 12, 40),
      audience: readString(response.audience, 'audience', 1, 240),
    };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'The product copy model returned invalid structured data');
  }
}


export async function analyzeProductImage(
  productImageInput: string,
  requestedModel?: string,
): Promise<ProductImageAnalysisResult> {
  const config = await loadVisionModelConfig(requestedModel);
  const productImage = await normalizeVisionImage(productImageInput, 'productImage');
  const startedAt = Date.now();
  const content = await requestProductVisionContent(
    config,
    productAnalysisSystemPrompt(),
    '请分析这张产品图，按照规定的五项维度评分，并给出可执行的优化建议。',
    productImage,
    1_200,
  );
  const result = parseProductImageAnalysisResponse(content);
  logger.info(`Product image analysed in ${Date.now() - startedAt}ms`);
  return result;
}

export interface ProductUnderstandingRequest {
  productImage: string;
  requirement: string;
  scene?: string;
  category?: string;
  style?: string;
}

export interface ProductUnderstanding {
  productName: string;
  category: string;
  materials: string[];
  colors: string[];
  sellingPoints: string[];
  targetAudience: string;
  scene: string;
  mustKeep: string[];
}

export interface ProductUnderstandingResult {
  understanding: ProductUnderstanding;
  prompt: string;
  negativePrompt: string;
}

function productUnderstandingSystemPrompt(): string {
  return `你是电商商品图的资深策划。用户会上传一张商品图，并给出文字需求。你要先看清图中的商品，再理解用户想要什么，最后输出一条可以直接用于图生图的提示词。

只依据图片中可见的信息和用户文字。不要编造品牌、认证、功效、规格、材质、销量或优惠信息；无法从图中确认的字段写“未确认”。用户文字与图片冲突时，以图片中的商品外观为准。

Return one JSON object only, without markdown or commentary, with exactly this shape:
{
  "understanding": {
    "productName": "string",
    "category": "string",
    "materials": ["string"],
    "colors": ["string"],
    "sellingPoints": ["string"],
    "targetAudience": "string",
    "scene": "string",
    "mustKeep": ["string"]
  },
  "prompt": "string",
  "negativePrompt": "string"
}

Rules:
- materials, colors, sellingPoints and mustKeep each contain 1 to 5 short items; every item stays under 40 characters.
- mustKeep lists the product details the generation has to preserve: shape, structure, colour blocking, texture and logo position.
- prompt is written in Chinese, covers subject, scene, lighting, composition and material feel, and stays under 600 characters. Do not add marketing slogans unless the user supplied the exact wording.
- negativePrompt is written in Chinese and names what to avoid: distorted product, extra text, watermark, wrong colour, deformed structure, low quality.
`;
}

function buildProductUnderstandingMessage(request: ProductUnderstandingRequest): string {
  return [
    `用户需求: ${request.requirement}`,
    request.category ? `商品类目: ${request.category}` : '',
    request.scene ? `目标场景: ${request.scene}` : '',
    request.style ? `期望风格: ${request.style}` : '',
    '图一是商品图，商品外观以它为准。',
  ].filter(Boolean).join('\n');
}

export function parseProductUnderstandingResponse(content: string): ProductUnderstandingResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(unwrapJsonFence(content));
  } catch {
    throw new HttpError(502, 'The product understanding model returned invalid structured data');
  }

  try {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('response must be an object');
    const response = parsed as Record<string, unknown>;
    if (!hasExactKeys(response, ['understanding', 'prompt', 'negativePrompt'])) throw new Error('response has an unexpected shape');
    if (!response.understanding || typeof response.understanding !== 'object' || Array.isArray(response.understanding)) {
      throw new Error('understanding must be an object');
    }
    const understanding = response.understanding as Record<string, unknown>;
    if (!hasExactKeys(understanding, [
      'productName', 'category', 'materials', 'colors', 'sellingPoints', 'targetAudience', 'scene', 'mustKeep',
    ])) throw new Error('understanding has an unexpected shape');

    return {
      understanding: {
        productName: readString(understanding.productName, 'productName', 1, 60),
        category: readString(understanding.category, 'category', 1, 60),
        materials: readStringListWithin(understanding.materials, 'materials', 1, 5, 40),
        colors: readStringListWithin(understanding.colors, 'colors', 1, 5, 40),
        sellingPoints: readStringListWithin(understanding.sellingPoints, 'sellingPoints', 1, 5, 40),
        targetAudience: readString(understanding.targetAudience, 'targetAudience', 1, 80),
        scene: readString(understanding.scene, 'scene', 1, 80),
        mustKeep: readStringListWithin(understanding.mustKeep, 'mustKeep', 1, 5, 40),
      },
      prompt: readString(response.prompt, 'prompt', 1, 600),
      negativePrompt: readString(response.negativePrompt, 'negativePrompt', 1, 400),
    };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'The product understanding model returned invalid structured data');
  }
}

export async function understandProductRequest(request: ProductUnderstandingRequest): Promise<ProductUnderstandingResult> {
  const config = await loadVisionModelConfig();
  const productImage = await normalizeVisionImage(request.productImage, 'productImage');
  const startedAt = Date.now();
  const content = await requestProductVisionContent(
    config,
    productUnderstandingSystemPrompt(),
    buildProductUnderstandingMessage(request),
    productImage,
    1_400,
  );
  const result = parseProductUnderstandingResponse(content);
  logger.info(`Product requirement understood in ${Date.now() - startedAt}ms`);
  return result;
}

/** Reports whether the multimodal channel is usable, without throwing at the caller. */
export async function isProductUnderstandingConfigured(): Promise<boolean> {
  try {
    const config = await loadVisionModelConfig();
    return Boolean(config.model && config.apiKey);
  } catch {
    return false;
  }
}

export async function generateProductCopy(request: ProductCopyRequest): Promise<ProductCopyResult> {
  const config = await loadVisionModelConfig(request.model);
  const productImage = await normalizeVisionImage(request.productImage, 'productImage');
  const platformLabels: Record<string, string> = {
    general: '通用电商平台',
    taobao: '淘宝 / 天猫',
    jd: '京东',
    douyin: '抖音电商',
    xiaohongshu: '小红书',
  };
  const toneLabels: Record<string, string> = {
    professional: '专业可信',
    concise: '简洁有力',
    lifestyle: '生活方式感',
  };
  const userMessage = [
    `目标平台：${platformLabels[request.platform || 'general'] || platformLabels.general}`,
    `文案语气：${toneLabels[request.tone || 'professional'] || toneLabels.professional}`,
    request.productName ? `商品名称或已知品类：${request.productName}` : '',
    request.extra ? `已确认的商品信息：${request.extra}` : '',
    '请根据图片与以上已确认信息生成电商标题、商品描述、卖点、描述关键词和目标人群。',
  ].filter(Boolean).join('\n');

  const startedAt = Date.now();
  const content = await requestProductVisionContent(
    config,
    productCopySystemPrompt(),
    userMessage,
    productImage,
    1_500,
  );
  const result = parseProductCopyResponse(content);
  logger.info(`Product ecommerce copy generated in ${Date.now() - startedAt}ms`);
  return result;
}

export function parseProductSuitePromptResponse(
  content: string,
  expectedCount: number,
  platform: string,
): ProductSuitePromptResult {
  try {
    const parsed = JSON.parse(unwrapJsonFence(content)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('response must be an object');
    const response = parsed as Record<string, unknown>;
    if (!hasExactKeys(response, ['prompts']) || !Array.isArray(response.prompts)) {
      throw new Error('response has an unexpected shape');
    }
    if (response.prompts.length !== expectedCount) {
      throw new Error('response has an unexpected prompt count');
    }

    const allowedSizes = new Set<ProductSuitePromptItem['size']>([
      '1024x1024',
      '1792x1024',
      '1024x1792',
    ]);
    const prompts = response.prompts.map((item, index): ProductSuitePromptItem => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`prompts[${index}] is invalid`);
      }
      const prompt = item as Record<string, unknown>;
      const requiredKeys = ['scene', 'goal', 'prompt', 'negativePrompt', 'size'];
      if (!requiredKeys.every(key => Object.prototype.hasOwnProperty.call(prompt, key))) {
        throw new Error(`prompts[${index}] has an unexpected shape`);
      }
      const size = readString(prompt.size, `prompts[${index}].size`, 1, 20) as ProductSuitePromptItem['size'];
      if (!allowedSizes.has(size)) throw new Error(`prompts[${index}].size is invalid`);
      const imageType = prompt.imageType === 'main' ? 'main' : 'sub';
      const conversionDriver = ['visual', 'pain', 'emotion'].includes(String(prompt.conversionDriver))
        ? prompt.conversionDriver as ProductSuitePromptItem['conversionDriver']
        : undefined;
      const supportLabels = Array.isArray(prompt.supportLabels)
        ? prompt.supportLabels.filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean).slice(0, 4)
        : undefined;
      return {
        imageType,
        scene: readString(prompt.scene, `prompts[${index}].scene`, 1, 80),
        goal: readString(prompt.goal, `prompts[${index}].goal`, 1, 160),
        prompt: readString(prompt.prompt, `prompts[${index}].prompt`, 1, 4_000),
        negativePrompt: readString(prompt.negativePrompt, `prompts[${index}].negativePrompt`, 1, 2_000),
        size,
        conversionDriver,
        onImageHeadline: typeof prompt.onImageHeadline === 'string' ? prompt.onImageHeadline.trim().slice(0, 100) : undefined,
        supportLabels,
        styleLock: typeof prompt.styleLock === 'string' ? prompt.styleLock.trim().slice(0, 1_500) : undefined,
      };
    });

    return { platform: suitePlatformLabel(platform), prompts };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'The product suite model returned invalid structured data');
  }
}

export async function generateProductSuitePrompts(
  request: ProductSuitePromptRequest,
): Promise<ProductSuitePromptResult> {
  if (request.referenceImages.length > MAX_SUITE_REFERENCE_IMAGES) {
    throw new HttpError(400, `At most ${MAX_SUITE_REFERENCE_IMAGES} reference images are supported`);
  }

  const config = await loadVisionModelConfig();
  const skills = await loadConfiguredEcommerceSkills();
  const skill = skills.find(item => item.id === request.skillId) || skills[0];
  const authoritativeProductImages = request.productImages?.length ? request.productImages : [request.productImage];
  const normalizedImages = await Promise.all([
    ...authoritativeProductImages.map((image, index) => normalizeVisionImage(image, `productImages[${index}]`)),
    ...request.referenceImages.map((image, index) => normalizeVisionImage(image, `referenceImages[${index}]`)),
  ]);
  const mainCount = Math.max(1, Math.min(request.mainCount || Math.min(5, request.count), request.count));
  const detailCount = Math.max(0, request.detailCount ?? request.count - mainCount);
  const trendBrief = await researchSuiteStyles(suitePlatformLabel(request.platform), request.product, Boolean(request.webSearch));
  const trendPrompt = formatTrendBriefForPrompt(trendBrief);
  const normalizedTrendImages: string[] = [];
  if (!trendBrief.skipped) {
    const trendImages = await loadTrendReferenceImages(trendBrief, 2);
    for (let index = 0; index < trendImages.length; index += 1) {
      try {
        normalizedTrendImages.push(await normalizeVisionImage(trendImages[index], `trendImages[${index}]`));
      } catch (error) {
        logger.warn(`Skipped category product photo ${index + 1}: ${error instanceof Error ? error.message : 'invalid image'}`);
      }
    }
  }
  let categoryBoard: string | undefined;
  if (normalizedTrendImages.length) {
    try {
      categoryBoard = await composeImageReferenceBoard([
        ...authoritativeProductImages.slice(0, 5),
        normalizedTrendImages[0],
      ]);
    } catch (error) {
      logger.warn(`Category reference board skipped: ${error instanceof Error ? error.message : 'invalid image'}`);
    }
  }
  if (trendBrief.skipped) {
    logger.info(`Product suite style research skipped: ${trendBrief.reason || 'unknown'}`);
  } else {
    logger.info(`Product suite style research returned ${trendBrief.styles.length} styles and ${normalizedTrendImages.length} category photos`);
  }
  const userMessage = [
    `Product name or category: ${request.product}`,
    `Target platform: ${suitePlatformLabel(request.platform)}`,
    platformRulesPrompt(request.platform),
    `Required image pack: ${mainCount} main images followed by ${detailCount} PDP detail images; total ${request.count}.`,
    `Main indices 1-${mainCount}: imageType main, aspect ratio ${platformShotRatio(request.platform, 'main')}. Detail indices ${mainCount + 1}-${request.count}: imageType sub, aspect ratio ${platformShotRatio(request.platform, 'detail')}.`,
    'Compose to those aspect ratios only. Do not write pixel dimensions into prompts. The size field stays an internal label: main 1024x1024, detail 1024x1792.',
    `Active Agent Skill: ${skill.name} (${skill.id})`,
    `Skill analysis focus: ${skill.analysisFocus.join('、')}`,
    `Skill task plan: ${skill.taskPlan.join(' -> ')}`,
    `Skill quality rules: ${skill.qualityRules.join('；')}`,
    request.extra ? `Confirmed product information and creative requirements: ${request.extra}` : '',
    trendPrompt,
    request.platformTemplates?.length
      ? `Platform or store template group to adapt for this product (structure and visual direction only):\n${JSON.stringify(request.platformTemplates)}`
      : '',
    request.categoryTemplates?.length
      ? `Selected product category template groups to adapt for this product. Preserve only their category-relevant usage direction; do not invent facts beyond the actual product image:\n${JSON.stringify(request.categoryTemplates)}`
      : '',
    `The first ${authoritativeProductImages.length} image(s) are authoritative views of the same real product. Use all of them to preserve exact shape, proportions, colour, material, construction, logos, labels, and visible accessories.`,
    request.referenceImages.length > 0
      ? `The next ${request.referenceImages.length} image(s) are user style references only. Extract composition, lighting, palette, background, camera language, whitespace, and layout; never copy their products, people, logos, text, packaging, or brand identity.`
      : '',
    normalizedTrendImages.length
      ? `The last ${normalizedTrendImages.length} image(s) are real category product photos from web search. Borrow only lighting, background, composition, and camera. Never copy their product, logo, packaging, people, or text. The uploaded product is the only product identity.`
      : request.referenceImages.length
        ? ''
        : 'No style reference image was supplied; create a coherent commercial direction from the product facts, platform, Skill, and confirmed requirement only.',
    'Derive a Buyer Reason Card and one primary conversion driver before planning frames. Build one exact Campaign Style Lock and repeat it verbatim as the opening paragraph of every prompt.',
    'Main stack jobs should follow the chosen driver and cover hero hook, key mechanism/feature, benefit proof, scenario/comparison, and trust/offer when count permits.',
    'PDP detail jobs should cover above-fold promise, pain/desire, mechanism, benefit stack, usage steps, scenario, independent comparison, trust/proof placeholder, and FAQ/risk reversal when count permits.',
    `Return exactly ${request.count} distinct prompts with exactly ${mainCount} main and ${detailCount} sub items.`, 
  ].filter(Boolean).join('\n');

  const startedAt = Date.now();
  const content = await requestProductVisionContent(
    config,
    productSuiteSystemPrompt(),
    userMessage,
    [...normalizedImages, ...normalizedTrendImages],
    7_200,
  );
  const result = parseProductSuitePromptResponse(content, request.count, request.platform);
  logger.info(`Product suite prompts generated in ${Date.now() - startedAt}ms`);
  return {
    ...result,
    prompts: result.prompts.map((item, index) => ({
      ...item,
      aspectRatio: platformShotRatio(request.platform, index < mainCount ? 'main' : 'detail'),
      prompt: normalizedTrendImages.length && !item.prompt.includes(CATEGORY_SHOT_NOTE)
        ? `${item.prompt}\n\n${CATEGORY_SHOT_NOTE}`.slice(0, 4000)
        : item.prompt,
    })),
    trendBrief,
    categoryBoard,
  };
}

export async function generateProductSuiteTemplates(
  request: ProductSuiteTemplateRequest,
): Promise<ProductSuitePromptItem[]> {
  if (request.referenceImages.length < 1 || request.referenceImages.length > MAX_SUITE_REFERENCE_IMAGES) {
    throw new HttpError(400, `Reference images must contain 1 to ${MAX_SUITE_REFERENCE_IMAGES} images`);
  }

  const config = await loadVisionModelConfig();
  const normalizedImages = await Promise.all(request.referenceImages.map((image, index) => (
    normalizeVisionImage(image, `referenceImages[${index}]`)
  )));
  const userMessage = [
    `Target store: ${request.name}`,
    `Base ecommerce platform: ${suitePlatformLabel(request.platform)}`,
    `Required reusable template count: ${request.count}`,
    'All supplied images are references from the target visual direction.',
    `Return exactly ${request.count} reusable, product-neutral prompt templates as a complete ecommerce image set.`,
  ].join('\n');

  const startedAt = Date.now();
  const content = await requestProductVisionContent(
    config,
    productSuiteTemplateSystemPrompt(),
    userMessage,
    normalizedImages,
    4_800,
  );
  const result = parseProductSuitePromptResponse(content, request.count, request.platform);
  logger.info(`Product suite preset templates generated in ${Date.now() - startedAt}ms`);
  return result.prompts;
}
