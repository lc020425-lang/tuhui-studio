import { Router, Request, Response } from 'express';
import { body } from 'express-validator';
import { asyncHandler } from '../utils/asyncHandler';
import { handleValidationErrors } from '../middleware/validation';
import { HttpError } from '../utils/httpError';
import { logger } from '../utils/logger';
import rateLimit from 'express-rate-limit';
import { loadLanguageModelConfig, resolveLanguageModel } from '../services/languageModelConfig';
import { withAiConcurrencyLimit } from '../services/aiConcurrency';
import { languageChatErrorMessage, requestLanguageChat } from '../services/languageClient';
import { FEATURE_MODEL_GROUP } from '../services/modelGroups';
import { prisma } from '../utils/prisma';
import { resolveImageStorageDirectory } from '../services/imageStorage';
import {
  PRODUCT_SUITE_PLATFORMS,
  productCategoryTemplatesForSelection,
  readProductSuiteReferenceImages,
  serializeProductCategoryPreset,
  serializeProductSuitePreset,
} from '../services/productSuitePresets';
import {
  analyzeProductImage,
  generateProductCopy,
  generateMultiScenePrompts,
  generateProductSuitePrompts,
  getEcommerceSkills,
  loadConfiguredEcommerceSkills,
  generateVisionPrompt,
  isSupportedVisionImageDataUri,
  MAX_MULTI_SCENE_COUNT,
  MIN_MULTI_SCENE_COUNT,
  ProductCopyRequest,
  ProductSuitePromptRequest,
  VisionPromptRequest,
} from '../services/visionPrompt';
import {
  requireUserPermission,
  userAuthMiddleware,
  UserAuthRequest,
} from '../middleware/auth';

export const promptRouter = Router();
promptRouter.use(userAuthMiddleware);

// 限流：每分钟最多 20 次（防止滥用豆包额度）
const promptRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7' as const,
  legacyHeaders: false,
  message: { error: '请求过于频繁，请稍后再试' },
});

// Vision requests send two images to an external model, so keep their quota
// separate and deliberately lower than the text-only prompt helper.
const visionPromptRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7' as const,
  legacyHeaders: false,
  message: { error: 'Too many visual prompt requests; try again later' },
});

// ─── 电商场景 & 产品类目配置 ──────────────────────────────────────────────────
const SCENES: Record<string, string> = {
  white_bg:    '纯白背景产品平铺图',
  lifestyle:   '生活场景产品展示图',
  detail:      '细节特写图',
  model_wear:  '模特穿戴/使用图',
  group_shot:  '套装/多件组合图',
  banner:      '电商 Banner 主图',
  '3d_render': '3D 渲染质感图',
  outdoor:     '户外/自然光实拍风格',
};

const CATEGORIES: Record<string, string> = {
  clothing:    '服装/服饰',
  shoes:       '鞋靴',
  bag:         '包包/箱包',
  jewelry:     '珠宝/首饰',
  cosmetics:   '美妆/护肤品',
  food:        '食品/饮料',
  electronics: '3C 数码/家电',
  furniture:   '家居/家具',
  stationery:  '文具/办公用品',
  toy:         '玩具/潮玩',
  sports:      '运动/户外用品',
  other:       '其他产品',
};

const STYLES: Record<string, string> = {
  clean:      '简洁商业风',
  luxury:     '高端奢侈感',
  fresh:      '清新自然风',
  bold:       '大胆撞色潮流',
  minimalist: '极简留白',
  warm:       '暖系温馨风',
  tech:       '科技感/未来感',
};

// 公开接口：返回可用的下拉选项，供前端渲染
promptRouter.get('/options', requireUserPermission('canUseWorkspace'), (_req: Request, res: Response) => {
  res.json({ scenes: SCENES, categories: CATEGORIES, styles: STYLES });
});

promptRouter.get('/ecommerce-skills', requireUserPermission('canUseProductSuite'), asyncHandler(async (_req: Request, res: Response) => {
  res.json({ skills: await loadConfiguredEcommerceSkills() });
}));

async function languageModelOptions() {
  const config = await loadLanguageModelConfig(FEATURE_MODEL_GROUP.textPrompt);
  return {
    defaultModel: config.model,
    models: config.models,
    labels: Object.fromEntries(Object.entries(config.bindings).map(([selection, binding]) => [
      selection,
      `${binding.providerLabel} / ${binding.model}`,
    ])),
  };
}

promptRouter.get(
  '/text-models',
  requireUserPermission('canUseWorkspace'),
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(await languageModelOptions());
  }),
);

promptRouter.get(
  '/language-models',
  requireUserPermission('canUseWorkspace'),
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(await languageModelOptions());
  }),
);

promptRouter.get(
  '/multimodal-models',
  requireUserPermission('canUseProductTools'),
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(await languageModelOptions());
  }),
);

// Image one is the product source used later by the generation flow. Image two
// is only a visual reference for composition and style extraction.
promptRouter.post(
  '/img2img',
  requireUserPermission('canUseWorkspace'),
  visionPromptRateLimit,
  body('product').isString().trim().isLength({ min: 1, max: 200 }).withMessage('product must contain 1 to 200 characters'),
  body('scene').optional().isIn(Object.keys(SCENES)).withMessage('scene is not supported'),
  body('category').optional().isIn(Object.keys(CATEGORIES)).withMessage('category is not supported'),
  body('style').optional().isIn(Object.keys(STYLES)).withMessage('style is not supported'),
  body('extra').optional().isString().trim().isLength({ max: 200 }).withMessage('extra must contain at most 200 characters'),
  body('productImage')
    .isString().withMessage('productImage must be a string')
    .bail()
    .custom(isSupportedVisionImageDataUri).withMessage('productImage must be a PNG, JPEG, or WebP data URI within the size limit'),
  body('referenceImage')
    .isString().withMessage('referenceImage must be a string')
    .bail()
    .custom(isSupportedVisionImageDataUri).withMessage('referenceImage must be a PNG, JPEG, or WebP data URI within the size limit'),
  handleValidationErrors,
  asyncHandler(async (req: Request, res: Response) => {
    const result = await generateVisionPrompt(req.body as VisionPromptRequest);
    res.json(result);
  }),
);

promptRouter.post(
  '/product-analysis',
  requireUserPermission('canUseProductTools'),
  visionPromptRateLimit,
  body('productImage')
    .isString().withMessage('productImage must be a string')
    .bail()
    .custom(isSupportedVisionImageDataUri).withMessage('productImage must be a PNG, JPEG, or WebP data URI within the size limit'),
  body('model').optional().isString().trim().isLength({ min: 1, max: 300 }).withMessage('model is not supported'),
  handleValidationErrors,
  asyncHandler(async (req: Request, res: Response) => {
    const result = await analyzeProductImage(req.body.productImage as string, req.body.model as string | undefined);
    res.json(result);
  }),
);

promptRouter.post(
  '/product-copy',
  requireUserPermission('canUseProductTools'),
  visionPromptRateLimit,
  body('productImage')
    .isString().withMessage('productImage must be a string')
    .bail()
    .custom(isSupportedVisionImageDataUri).withMessage('productImage must be a PNG, JPEG, or WebP data URI within the size limit'),
  body('productName').optional().isString().trim().isLength({ max: 100 }).withMessage('productName must contain at most 100 characters'),
  body('platform').optional().isIn(['general', 'taobao', 'jd', 'douyin', 'xiaohongshu']).withMessage('platform is not supported'),
  body('tone').optional().isIn(['professional', 'concise', 'lifestyle']).withMessage('tone is not supported'),
  body('extra').optional().isString().trim().isLength({ max: 300 }).withMessage('extra must contain at most 300 characters'),
  body('model').optional().isString().trim().isLength({ min: 1, max: 300 }).withMessage('model is not supported'),
  handleValidationErrors,
  asyncHandler(async (req: Request, res: Response) => {
    const result = await generateProductCopy(req.body as ProductCopyRequest);
    res.json(result);
  }),
);

promptRouter.post(
  '/multi-scene',
  requireUserPermission('canUseWorkspace'),
  visionPromptRateLimit,
  body('productPrompt').isString().trim().isLength({ min: 1, max: 4000 }).withMessage('productPrompt must contain 1 to 4000 characters'),
  body('count').isInt({ min: MIN_MULTI_SCENE_COUNT, max: MAX_MULTI_SCENE_COUNT }).withMessage(`count must be an integer from ${MIN_MULTI_SCENE_COUNT} to ${MAX_MULTI_SCENE_COUNT}`).toInt(),
  body('extra').optional().isString().trim().isLength({ max: 500 }).withMessage('extra must contain at most 500 characters'),
  body('productImages').optional().isArray({ min: 1, max: 5 }).withMessage('productImages must contain 1 to 5 images'),
  body('productImages.*')
    .isString().withMessage('each product image must be a string')
    .bail()
    .custom(isSupportedVisionImageDataUri).withMessage('each product image must be a PNG, JPEG, or WebP data URI within the size limit'),
  handleValidationErrors,
  asyncHandler(async (req: Request, res: Response) => {
    const result = await generateMultiScenePrompts({
      productPrompt: req.body.productPrompt as string,
      count: req.body.count as number,
      extra: typeof req.body.extra === 'string' ? req.body.extra : undefined,
      productImages: Array.isArray(req.body.productImages) ? req.body.productImages as string[] : undefined,
    });
    res.json(result);
  }),
);

promptRouter.post(
  '/product-suite',
  requireUserPermission('canUseProductSuite'),
  visionPromptRateLimit,
  body('product').isString().trim().isLength({ min: 1, max: 200 }).withMessage('product must contain 1 to 200 characters'),
  body('platform').isIn(PRODUCT_SUITE_PLATFORMS).withMessage('platform is not supported'),
  body('skillId').optional().isString().matches(/^[a-z0-9][a-z0-9_-]{2,63}$/).withMessage('skillId is not supported'),
  body('count').isInt({ min: 2, max: 14 }).withMessage('count must be an integer from 2 to 14').toInt(),
  body('mainCount').optional().isInt({ min: 1, max: 5 }).toInt(),
  body('detailCount').optional().isInt({ min: 0, max: 9 }).toInt(),
  body('extra').optional().isString().trim().isLength({ max: 500 }).withMessage('extra must contain at most 500 characters'),
  body('productImage')
    .isString().withMessage('productImage must be a string')
    .bail()
    .custom(isSupportedVisionImageDataUri).withMessage('productImage must be a PNG, JPEG, or WebP data URI within the size limit'),
  body('presetId').optional().isUUID().withMessage('presetId must be a UUID'),
  body('categoryPresetId').optional().isUUID().withMessage('categoryPresetId must be a UUID'),
  body('subcategoryId')
    .optional()
    .isString().withMessage('subcategoryId must be a string')
    .matches(/^[a-zA-Z0-9_-]{1,80}$/).withMessage('subcategoryId is invalid'),
  body('referenceImages').optional().isArray({ min: 1, max: 4 }).withMessage('referenceImages must contain 1 to 4 images'),
  body('referenceImages.*')
    .isString().withMessage('each reference image must be a string')
    .bail()
    .custom(isSupportedVisionImageDataUri).withMessage('each reference image must be a PNG, JPEG, or WebP data URI within the size limit'),
  body().custom(value => {
    const hasPreset = typeof value?.presetId === 'string' && value.presetId.length > 0;
    const hasCategoryPreset = typeof value?.categoryPresetId === 'string' && value.categoryPresetId.length > 0;
    const hasSubcategory = typeof value?.subcategoryId === 'string' && value.subcategoryId.length > 0;
    const hasReferences = Array.isArray(value?.referenceImages) && value.referenceImages.length > 0;
    if (hasSubcategory && !hasCategoryPreset) {
      throw new Error('categoryPresetId is required when subcategoryId is provided');
    }
    if (!hasPreset && !hasCategoryPreset && !hasReferences) {
      throw new Error('presetId, categoryPresetId, or referenceImages is required');
    }
    return true;
  }),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const usesSharedPreset = Boolean(req.body.presetId || req.body.categoryPresetId || req.body.subcategoryId);
    if (usesSharedPreset && !req.userPermissions?.canUseSharedPresets) {
      throw new HttpError(403, '当前账户没有管理员预设使用权限');
    }
    let referenceImages = Array.isArray(req.body.referenceImages) ? req.body.referenceImages as string[] : [];
    let platformTemplates: ProductSuitePromptRequest['platformTemplates'];
    let categoryTemplates: ProductSuitePromptRequest['categoryTemplates'];
    if (req.body.presetId) {
      const record = await prisma.productSuitePreset.findFirst({
        where: { id: req.body.presetId as string, isActive: true },
      });
      if (!record) throw new HttpError(404, 'Product suite preset not found or disabled');
      const preset = serializeProductSuitePreset(record);
      if (preset.platform !== req.body.platform) {
        throw new HttpError(400, 'The selected preset does not match the target platform');
      }
      const storageDirectory = await resolveImageStorageDirectory(record.storageDir, preset.referenceImages);
      referenceImages = await readProductSuiteReferenceImages(preset.id, preset.referenceImages, storageDirectory);
      platformTemplates = preset.templates;
    }
    if (req.body.categoryPresetId) {
      const record = await prisma.productCategoryPreset.findFirst({
        where: { id: req.body.categoryPresetId as string, isActive: true },
      });
      if (!record) throw new HttpError(404, 'Product category preset not found or disabled');
      const category = serializeProductCategoryPreset(record);
      categoryTemplates = productCategoryTemplatesForSelection(category, req.body.subcategoryId);
    }
    const result = await generateProductSuitePrompts({
      ...(req.body as ProductSuitePromptRequest),
      referenceImages,
      platformTemplates,
      categoryTemplates,
    });
    res.json(result);
  }),
);

promptRouter.get(
  '/product-suite/presets',
  requireUserPermission('canUseProductSuite'),
  requireUserPermission('canUseSharedPresets'),
  asyncHandler(async (_req: Request, res: Response) => {
  const presets = await prisma.productSuitePreset.findMany({
    where: { isActive: true },
    orderBy: [{ region: 'asc' }, { name: 'asc' }],
  });
  res.json(presets.map(serializeProductSuitePreset));
  }),
);

promptRouter.get(
  '/product-suite/category-presets',
  requireUserPermission('canUseProductSuite'),
  requireUserPermission('canUseSharedPresets'),
  asyncHandler(async (_req: Request, res: Response) => {
  const presets = await prisma.productCategoryPreset.findMany({
    where: { isActive: true },
    orderBy: { name: 'asc' },
  });
  res.json(presets.map(serializeProductCategoryPreset));
  }),
);

// 主接口：调豆包生成提示词
promptRouter.post(
  '/generate',
  requireUserPermission('canUseWorkspace'),
  promptRateLimit,
  body('product').isString().trim().isLength({ min: 1, max: 200 }).withMessage('请输入产品名称（最多200字）'),
  body('model').optional().isString().trim().isLength({ min: 1, max: 300 }).withMessage('文本模型不合法'),
  body('scene').optional().isIn(Object.keys(SCENES)).withMessage('场景不合法'),
  body('category').optional().isIn(Object.keys(CATEGORIES)).withMessage('类目不合法'),
  body('style').optional().isIn(Object.keys(STYLES)).withMessage('风格不合法'),
  body('extra').optional().isString().trim().isLength({ max: 200 }).withMessage('补充说明最多200字'),
  handleValidationErrors,
  asyncHandler(async (req: Request, res: Response) => {
    const languageConfig = await loadLanguageModelConfig(FEATURE_MODEL_GROUP.textPrompt);
    const { apiKey, baseUrl, model, apiProtocol } = resolveLanguageModel(languageConfig, req.body.model);

    const { product, scene, category, style, extra } = req.body as {
      product: string; model?: string; scene?: string; category?: string; style?: string; extra?: string;
    };

    const sceneLabel    = scene    ? SCENES[scene]      : '通用电商展示图';
    const categoryLabel = category ? CATEGORIES[category]: '';
    const styleLabel    = style    ? STYLES[style]      : '';

    const systemPrompt = `你是一名专业的电商产品图 AI 绘图提示词工程师。
你的任务是根据用户提供的产品信息，生成高质量、可直接用于 AI 绘图模型的中文提示词。

要求：
1. 输出纯中文提示词，不含解释、不含标号
2. 描述顺序：主体产品 → 背景/环境 → 光线 → 构图 → 画面风格 → 质量词缀
3. 质量词缀固定结尾：产品摄影，商业拍摄，高分辨率，锐利对焦，超高清
4. 提示词长度控制在 80-150 字
5. 只输出提示词本身，不要任何前后说明文字`;

    const userMessage = [
      `产品名称：${product}`,
      categoryLabel  ? `产品类目：${categoryLabel}` : '',
      `展示场景：${sceneLabel}`,
      styleLabel     ? `画面风格：${styleLabel}` : '',
      extra          ? `补充要求：${extra}` : '',
    ].filter(Boolean).join('\n');

    const t0 = Date.now();
    const result = await withAiConcurrencyLimit(() => requestLanguageChat({
      model,
      apiKey,
      baseUrl,
      apiProtocol,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userMessage },
      ],
      temperature: 0.7,
      maxTokens: 300,
      timeoutMs: 30_000,
    }));

    if (!result.ok) {
      const msg = languageChatErrorMessage(result.payload, result.status, '语言模型请求失败');
      logger.error(`Language model error: ${msg}`);
      throw new HttpError(502, `语言模型错误：${msg}`);
    }

    const text = result.content;
    if (!text) throw new HttpError(502, '语言模型未返回有效内容，请重试');

    logger.info(`Prompt generated in ${Date.now() - t0}ms`);
    res.json({ prompt: text });
  }),
);
