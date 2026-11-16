import { createHash, randomUUID } from 'crypto';
import { BUILT_IN_LABELS, parseProviderModels as parseModels, serialiseProvider, verificationForSave } from '../services/providerConfiguration';
import { Router, Request, Response } from 'express';
import { body, param, ValidationChain } from 'express-validator';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { handleValidationErrors } from '../middleware/validation';
import { prisma } from '../utils/prisma';
import { asyncHandler } from '../utils/asyncHandler';
import {
  decryptApiKey,
  decryptProxyUrl,
  encryptApiKey,
  encryptProxyUrl,
  maskApiKey,
} from '../utils/apiKeyCrypto';
import { isSupportedProxyUrl } from '../services/aiProviders/proxyFetch';
import { HttpError } from '../utils/httpError';
import { redactLogValue } from '../utils/logger';
import {
  customApiProtocols,
  customLanguageApiProtocols,
  CustomOpenAICompatibleProvider,
  getProvider,
  isCustomImageApiProtocol,
  isCustomLanguageApiProtocol,
  isCustomProviderName,
  isCustomVideoApiProtocol,
  isSupportedProvider,
  normalizeCustomApiProtocol,
  normalizeProviderName,
  parseCustomModelCapabilities,
  resolveProviderApiKey,
  supportedProviderNames,
} from '../services/aiProviders';
import { maskEditingSupported, ModelCapabilities } from '../services/aiProviders/types';
import {
  GenerationModelGroup,
  LanguageModelGroup,
  isLanguageModelGroup,
  modelSupportsGenerationGroup,
  normalizeLanguageModelGroup,
} from '../services/modelGroups';
import {
  decryptSiteConfigSecret,
  encryptSiteConfigSecret,
  LANGUAGE_MODEL_PROTOCOL_KEYS,
  MULTIMODAL_MODEL_KEYS,
  SUB2API_MODEL_SYNC_KEYS,
  TEXT_MODEL_KEYS,
} from '../utils/siteConfigSecret';
import { normalizeLanguageApiProtocol } from '../services/languageClient';
import { parseCapabilityVerification } from '../services/languageCapabilities';
import { verifyNativeWebSearch } from '../services/nativeWebSearchVerification';
import rateLimit from 'express-rate-limit';
import { loadLanguageModelConfig } from '../services/languageModelConfig';
import { Sub2ApiCatalogBinding, syncSub2ApiModels } from '../services/sub2apiModelSync';
import {
  imageAspectRatios,
  imageOutputOptions,
  imageModelPresetsKey,
  ImageModelPresets,
  loadProviderImagePresets,
  saveImageModelPresets,
} from '../services/imageModelPresets';
import { languageModelLabel } from '../services/languageModelConfig';
import { applicationProfile } from '../config/applicationEdition';

export const configRouter = Router();
// Retired before /admin/:provider can treat routing as a provider identifier.
configRouter.use('/admin/routing', (_req, res) => { res.status(404).json({ error: '模型路由已移除，请直接配置供应商模型' }); });

function normaliseBaseUrl(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().replace(/\/+$/, '') : null;
}

function normaliseProxyUrl(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return true;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function isHttpProxyUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return true;
  return isSupportedProxyUrl(value.trim());
}

function modelValidators(): ValidationChain[] {
  return [
    body('models').isArray({ max: 20 }).withMessage('models must be an array with at most 20 entries'),
    body('models.*')
      .isString().withMessage('each model must be a string')
      .trim()
      .isLength({ min: 1, max: 128 }).withMessage('each model must contain 1 to 128 characters'),
  ];
}

const apiKeyValidator = body('apiKey')
  .isString().withMessage('apiKey must be a string')
  .isLength({ max: 4096 }).withMessage('apiKey is too long');

const clearApiKeyValidator = body('clearApiKey')
  .optional()
  .isBoolean().withMessage('clearApiKey must be a boolean')
  .toBoolean();

const baseUrlValidator = body('baseUrl')
  .optional({ nullable: true })
  .isString().withMessage('baseUrl must be a string')
  .isLength({ max: 2048 }).withMessage('baseUrl is too long')
  .custom(isHttpUrl).withMessage('baseUrl must be an absolute HTTP(S) URL without credentials');

const proxyUrlValidator = body('proxyUrl')
  .optional({ nullable: true })
  .isString().withMessage('proxyUrl must be a string')
  .isLength({ max: 2048 }).withMessage('proxyUrl is too long')
  .custom(isHttpProxyUrl).withMessage('proxyUrl must be an HTTP(S) or SOCKS proxy URL without a path, query, or fragment');

const clearProxyUrlValidator = body('clearProxyUrl')
  .optional()
  .isBoolean().withMessage('clearProxyUrl must be a boolean')
  .toBoolean();

const customApiProtocolValidator = body('apiProtocol')
  .optional()
  .isString().withMessage('apiProtocol must be a string')
  .isIn([...customApiProtocols])
  .withMessage(`apiProtocol must be one of: ${customApiProtocols.join(', ')}`);

const providerNameParamValidation = param('provider')
  .isString()
  .customSanitizer(value => normalizeProviderName(String(value)))
  .matches(/^[a-z][a-z0-9_-]{0,63}$/)
  .withMessage('provider must be a lowercase provider name');

const supportedProviderParamValidation = param('provider')
  .custom(isSupportedProvider)
  .withMessage(`provider must be one of: ${supportedProviderNames.join(', ')}`);

const customProviderParamValidation = param('provider')
  .isString()
  .customSanitizer(value => String(value).trim().toLowerCase())
  .custom(isCustomProviderName)
  .withMessage('provider must be a custom provider identifier');

const capabilitiesValidator = body('capabilities')
  .custom(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('capabilities must be an object keyed by model');
    }
    for (const capability of Object.values(value as Record<string, unknown>)) {
      if (!capability || typeof capability !== 'object' || Array.isArray(capability)) {
        throw new Error('each model capability must be an object');
      }
      const record = capability as Record<string, unknown>;
      if (typeof record.textToImage !== 'boolean'
        || typeof record.imageToImage !== 'boolean'
        || typeof record.strength !== 'boolean') {
        throw new Error('each model capability must include boolean textToImage, imageToImage and strength values');
      }
      for (const field of ['maskEditing', 'mask', 'textToVideo', 'imageToVideo', 'keyframes', 'text', 'multimodal', 'streaming', 'structuredOutput', 'nativeWebSearch']) {
        if (record[field] !== undefined && typeof record[field] !== 'boolean') {
          throw new Error(`each model capability ${field} value must be a boolean`);
        }
      }
      if (record.maxToolCalls !== undefined && record.maxToolCalls !== null && (!Number.isInteger(record.maxToolCalls) || Number(record.maxToolCalls) < 1 || Number(record.maxToolCalls) > 100)) throw new Error('maxToolCalls 必须为 1-100 的整数或 null');
    }
    return true;
  });

function configuredCustomCapabilities(value: unknown, models: string[], apiProtocol: string): Record<string, ModelCapabilities> {
  const input = value as Record<string, ModelCapabilities>;
  const capabilities: Record<string, ModelCapabilities> = {};
  for (const model of models) {
    const capability = input[model];
    if (!capability) throw new HttpError(400, `Model ${model} must have capabilities configured`);
    const textToVideo = capability.textToVideo === true;
    const imageToVideo = capability.imageToVideo === true;
    const keyframes = capability.keyframes === true;
    const text = capability.text === true;
    const multimodal = capability.multimodal === true;
    if (!capability.textToImage && !capability.imageToImage && !textToVideo && !imageToVideo && !keyframes && !text && !multimodal) {
      throw new HttpError(400, `Model ${model} must have at least one language or generation capability`);
    }
    if (capability.maskEditing === true && (!capability.imageToImage || apiProtocol !== 'openai-images')) {
      throw new HttpError(400, `模型 ${model} 的蒙版能力需要同时开启图生图并使用 OpenAI Images 协议`);
    }
    if (capability.strength && !capability.imageToImage) {
      throw new HttpError(400, `Model ${model} cannot support strength without image-to-image`);
    }
    if (keyframes && !imageToVideo) {
      throw new HttpError(400, `Model ${model} cannot support keyframes without image-to-video`);
    }
    capabilities[model] = {
      textToImage: capability.textToImage,
      imageToImage: capability.imageToImage,
      strength: capability.strength,
      ...(capability.maskEditing === undefined ? {} : { maskEditing: capability.maskEditing }),
      textToVideo,
      imageToVideo,
      keyframes,
      ...(text ? { text: true } : {}),
      ...(multimodal ? { multimodal: true } : {}),
      ...(typeof capability.mask === 'boolean' ? { mask: capability.mask } : {}),
      ...(typeof capability.streaming === 'boolean' ? { streaming: capability.streaming } : {}),
      ...(typeof capability.structuredOutput === 'boolean' ? { structuredOutput: capability.structuredOutput } : {}),
      ...(typeof capability.nativeWebSearch === 'boolean' ? { nativeWebSearch: capability.nativeWebSearch } : {}),
      ...(capability.maxToolCalls === undefined ? {} : { maxToolCalls: capability.maxToolCalls }),
    };
  }
  return capabilities;
}

function publicProvider(config: {
  provider: string;
  displayName: string | null;
  models: string;
  capabilities: string | null;
  capabilityVerification?: string | null;
  apiProtocol?: string;
}, imagePresets: ImageModelPresets = {}) {
  const models = parseModels(config.models);
  const custom = isCustomProviderName(config.provider);
  const capabilities = custom
    ? parseCustomModelCapabilities(config.capabilities)
    : isSupportedProvider(config.provider) ? Object.fromEntries(models.flatMap(model => {
      const capability = getProvider(config.provider).getModelCapabilities(model);
      return capability ? [[model, capability]] : [];
    })) : {};
  return {
    provider: config.provider,
    label: custom ? config.displayName || config.provider : BUILT_IN_LABELS[config.provider] || config.provider,
    capabilityVerification: parseCapabilityVerification(config.capabilityVerification, models, config.apiProtocol || 'openai-messages'),
    models,
    aspectRatios: Object.fromEntries(models
      .filter(model => capabilities[model]?.textToImage || capabilities[model]?.imageToImage)
      .map(model => [model, imageAspectRatios(config.provider, model, imagePresets)])),
    imageOptions: Object.fromEntries(models.filter(model => capabilities[model]?.textToImage || capabilities[model]?.imageToImage).map(model => [model, imageOutputOptions(model, imagePresets)])),
    capabilities: Object.fromEntries(Object.entries(capabilities).map(([model, capability]) => [model, {
      ...capability,
      maskEditing: maskEditingSupported(capability, { protocol: config.apiProtocol, builtIn: !custom }),
    }])),
  };
}

import { videoOutputOptions } from '../services/videoOutputOptions';

function publicProviderForGroup(config: Parameters<typeof publicProvider>[0], group: GenerationModelGroup, imagePresets: ImageModelPresets) {
  const provider = publicProvider(config, imagePresets);
  const models = provider.models.filter(model => modelSupportsGenerationGroup(provider.capabilities[model], group));
  if (models.length === 0) return null;
  return {
    ...provider,
    models,
    aspectRatios: group === 'image'
      ? Object.fromEntries(models.map(model => [model, provider.aspectRatios[model]]))
      : undefined,
    imageOptions: group === 'image' ? Object.fromEntries(models.map(model => [model, provider.imageOptions[model]])) : undefined,
    videoOptions: group === 'video' ? Object.fromEntries(models.map(model => [model, videoOutputOptions(config.apiProtocol, model)])) : undefined,
    capabilities: Object.fromEntries(models.map(model => [model, provider.capabilities[model]])),
    group,
  };
}

function storedOrSubmittedApiKey(
  existing: { apiKey: string } | null,
  provider: string,
  submittedApiKey: string,
  clearApiKey = false,
): { apiKey: string; encryptedApiKey: string } {
  const currentPlaintext = existing ? decryptApiKey(existing.apiKey, provider) : '';
  const keepExisting = !clearApiKey && Boolean(existing) && (submittedApiKey === '' || submittedApiKey === maskApiKey(currentPlaintext));
  const apiKey = clearApiKey ? '' : keepExisting ? currentPlaintext : submittedApiKey;
  return { apiKey, encryptedApiKey: keepExisting ? existing!.apiKey : encryptApiKey(apiKey, provider) };
}

function resolvedProviderProxy(
  existing: { proxyUrl?: string | null } | null,
  provider: string,
  submittedProxyUrl: unknown,
  clearProxyUrl: unknown,
): { plaintext: string; encrypted: string | null } {
  const submitted = normaliseProxyUrl(submittedProxyUrl);
  const clear = clearProxyUrl === true;
  const proxyFieldsSubmitted = submittedProxyUrl !== undefined || clearProxyUrl !== undefined;

  if (provider !== 'gemini' && !isCustomProviderName(provider)) {
    if (proxyFieldsSubmitted) throw new HttpError(400, 'HTTP/SOCKS proxy configuration is supported for Gemini and custom providers only');
    return { plaintext: '', encrypted: null };
  }
  if (clear && submitted) {
    throw new HttpError(400, 'proxyUrl must be empty when clearProxyUrl is true');
  }

  const current = existing?.proxyUrl ? decryptProxyUrl(existing.proxyUrl, provider) : '';
  if (clear) return { plaintext: '', encrypted: null };
  if (!submitted) return { plaintext: current, encrypted: existing?.proxyUrl || null };
  return { plaintext: submitted, encrypted: encryptProxyUrl(submitted, provider) };
}

configRouter.get('/providers', asyncHandler(async (_req: Request, res: Response) => {
  const configs = await prisma.apiConfig.findMany({
    where: {
      isActive: true,
      OR: [
        { provider: { in: [...supportedProviderNames] } },
        { provider: { startsWith: 'custom-' } },
      ],
    },
    select: { provider: true, displayName: true, models: true, capabilities: true, apiProtocol: true, capabilityVerification: true },
  });
  const presets = await loadProviderImagePresets(configs.map(config => ({ provider: config.provider, models: parseModels(config.models) })));
  res.json(configs.map(config => publicProvider(config, presets.get(config.provider))));
}));

configRouter.get(
  '/providers/:group',
  param('group').isIn(['image', 'video']).withMessage('group must be image or video'),
  handleValidationErrors,
  asyncHandler(async (req: Request, res: Response) => {
    const group = req.params.group as GenerationModelGroup;
    const configs = await prisma.apiConfig.findMany({
      where: {
        isActive: true,
        OR: [
          { provider: { in: [...supportedProviderNames] } },
          { provider: { startsWith: 'custom-' } },
        ],
      },
      select: { provider: true, displayName: true, models: true, capabilities: true, apiProtocol: true, capabilityVerification: true },
    });
    const presets = await loadProviderImagePresets(configs.map(config => ({ provider: config.provider, models: parseModels(config.models) })));
    const channelProviders = configs.flatMap(config => {
      const provider = publicProviderForGroup(config, group, presets.get(config.provider) || {});
      return provider ? [provider] : [];
    });
    res.json(channelProviders);
  }),
);

configRouter.get('/site', asyncHandler(async (_req: Request, res: Response) => {
  const configs = await prisma.siteConfig.findMany({
    where: { key: { in: ['site_name', 'site_desc', 'default_provider', 'default_model', 'announcement_enabled', 'announcement_title', 'announcement_content', 'announcement_revision'] } },
    select: { key: true, value: true },
  });
  const site: Record<string, string> = Object.fromEntries(configs.map(config => [config.key, config.value]));
  if (site.default_provider === 'logical') { delete site.default_provider; delete site.default_model; }
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ...site, ...applicationProfile() });
}));

configRouter.use(authMiddleware);

const languageGroupValidator = param('group')
  .isIn(['language', 'text', 'multimodal'])
  .withMessage('group must be language');

function languageKeys(group?: LanguageModelGroup | 'text' | 'multimodal') {
  normalizeLanguageModelGroup(group);
  return TEXT_MODEL_KEYS;
}

function parseProtocolMap(value: string | undefined): Record<string, string> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).flatMap(([model, protocol]) => (
      model.trim() && isCustomLanguageApiProtocol(protocol) ? [[model.trim(), protocol]] : []
    )));
  } catch {
    return {};
  }
}

configRouter.get('/admin/sub2api', asyncHandler<AuthRequest>(async (_req, res: Response) => {
  const keys = SUB2API_MODEL_SYNC_KEYS;
  const configs = await prisma.siteConfig.findMany({
    where: { key: { in: [keys.baseUrl, keys.adminKey, keys.userId, keys.models, keys.catalog] } },
  });
  const values = Object.fromEntries(configs.map(config => [config.key, config.value]));
  let catalog: Array<Omit<Sub2ApiCatalogBinding, 'apiKey'>> = [];
  try {
    const decrypted = decryptSiteConfigSecret(values[keys.catalog] || '', keys.catalog);
    const parsed: unknown = decrypted ? JSON.parse(decrypted) : [];
    if (Array.isArray(parsed)) {
      catalog = parsed.flatMap(item => {
        if (!item || typeof item !== 'object') return [];
        const binding = item as Sub2ApiCatalogBinding;
        return typeof binding.id === 'string'
          && typeof binding.keyName === 'string'
          && typeof binding.model === 'string'
          && ['language', 'text', 'multimodal', 'image', 'video'].includes(binding.suggestedGroup)
          ? [{ id: binding.id, keyName: binding.keyName, model: binding.model, suggestedGroup: binding.suggestedGroup }]
          : [];
      });
    }
  } catch {
    catalog = [];
  }
  res.json({
    baseUrl: values[keys.baseUrl] || '',
    adminKey: '',
    adminKeyConfigured: Boolean(decryptSiteConfigSecret(values[keys.adminKey] || '', keys.adminKey)),
    userId: Number.parseInt(values[keys.userId] || '1', 10) || 1,
    models: parseModels(values[keys.models] || ''),
    catalog,
  });
}));

configRouter.post(
  '/admin/sub2api/sync',
  apiKeyValidator,
  body('baseUrl')
    .isString().trim().isLength({ min: 1, max: 2048 })
    .custom(isHttpUrl).withMessage('baseUrl must be an absolute HTTP(S) URL without credentials'),
  body('userId').isInt({ min: 1, max: 2_147_483_647 }).withMessage('userId must be a positive integer').toInt(),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const keys = SUB2API_MODEL_SYNC_KEYS;
    const existing = await prisma.siteConfig.findMany({
      where: { key: { in: [keys.adminKey] } },
    });
    const values = Object.fromEntries(existing.map(config => [config.key, config.value]));
    const submittedAdminKey = String(req.body.apiKey || '').trim();
    const storedAdminKey = decryptSiteConfigSecret(values[keys.adminKey] || '', keys.adminKey);
    const adminKey = submittedAdminKey || storedAdminKey;
    if (!adminKey) throw new HttpError(400, 'A Sub2API management key is required');
    const baseUrl = new URL(normaliseBaseUrl(req.body.baseUrl)!).origin;
    const userId = Number(req.body.userId);

    let result: Awaited<ReturnType<typeof syncSub2ApiModels>>;
    try {
      result = await syncSub2ApiModels(baseUrl, adminKey, userId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unknown Sub2API error';
      throw new HttpError(502, `Sub2API model sync failed: ${String(redactLogValue(detail)).slice(0, 500)}`);
    }

    const encryptedBindings = encryptSiteConfigSecret(JSON.stringify(result.bindings), keys.bindings);
    const encryptedCatalog = encryptSiteConfigSecret(JSON.stringify(result.catalog), keys.catalog);
    await prisma.$transaction([
      prisma.siteConfig.upsert({
        where: { key: keys.baseUrl },
        update: { value: baseUrl },
        create: { key: keys.baseUrl, value: baseUrl },
      }),
      prisma.siteConfig.upsert({
        where: { key: keys.adminKey },
        update: { value: encryptSiteConfigSecret(adminKey, keys.adminKey) },
        create: { key: keys.adminKey, value: encryptSiteConfigSecret(adminKey, keys.adminKey) },
      }),
      prisma.siteConfig.upsert({
        where: { key: keys.userId },
        update: { value: String(userId) },
        create: { key: keys.userId, value: String(userId) },
      }),
      prisma.siteConfig.upsert({
        where: { key: keys.models },
        update: { value: JSON.stringify(result.models) },
        create: { key: keys.models, value: JSON.stringify(result.models) },
      }),
      prisma.siteConfig.upsert({
        where: { key: keys.bindings },
        update: { value: encryptedBindings },
        create: { key: keys.bindings, value: encryptedBindings },
      }),
      prisma.siteConfig.upsert({
        where: { key: keys.catalog },
        update: { value: encryptedCatalog },
        create: { key: keys.catalog, value: encryptedCatalog },
      }),
    ]);
    res.json({
      success: true,
      models: result.models,
      activeKeyCount: result.activeKeyCount,
      failedKeyCount: result.failedKeyCount,
      warnings: result.warnings,
      catalog: result.catalog.map(item => ({ id: item.id, keyName: item.keyName, model: item.model, suggestedGroup: item.suggestedGroup })),
    });
  }),
);

configRouter.post(
  '/admin/sub2api/import',
  body('bindingId').isString().matches(/^[a-f0-9]{24}$/).withMessage('bindingId is invalid'),
  body('group').isIn(['language', 'text', 'multimodal', 'image', 'video']).withMessage('group is invalid'),
  body('apiProtocol').isIn([
    ...customLanguageApiProtocols, 'openai-images', 'openai-chat', 'agnes-video', 'grok-video',
  ]).withMessage('apiProtocol is invalid'),
  body('textToImage').optional().isBoolean().toBoolean(),
  body('imageToImage').optional().isBoolean().toBoolean(),
  body('strength').optional().isBoolean().toBoolean(),
  body('maskEditing').optional().isBoolean().toBoolean(),
  body('textToVideo').optional().isBoolean().toBoolean(),
  body('imageToVideo').optional().isBoolean().toBoolean(),
  body('keyframes').optional().isBoolean().toBoolean(),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const keys = SUB2API_MODEL_SYNC_KEYS;
    const configs = await prisma.siteConfig.findMany({
      where: { key: { in: [keys.baseUrl, keys.bindings, keys.catalog] } },
    });
    const values = Object.fromEntries(configs.map(config => [config.key, config.value]));
    const decryptedCatalog = decryptSiteConfigSecret(values[keys.catalog] || '', keys.catalog);
    const parsedCatalog: unknown = decryptedCatalog ? JSON.parse(decryptedCatalog) : [];
    const catalog = Array.isArray(parsedCatalog) ? parsedCatalog as Sub2ApiCatalogBinding[] : [];
    const binding = catalog.find(item => item.id === req.body.bindingId);
    if (!binding?.apiKey) throw new HttpError(404, 'The selected Sub2API model binding is no longer available; synchronize again');
    const requestedGroup = String(req.body.group);
    const group = isLanguageModelGroup(requestedGroup) ? 'language' : requestedGroup as 'image' | 'video';
    const apiProtocol = group === 'video' && /grok[-_.]?imagine[-_.]?video/i.test(binding.model)
      ? 'grok-video'
      : String(req.body.apiProtocol);
    const baseUrl = values[keys.baseUrl];
    if (!baseUrl) throw new HttpError(400, 'Configure and synchronize Sub2API before importing models');

    if (group === 'language' && !isCustomLanguageApiProtocol(apiProtocol)) {
      throw new HttpError(400, 'Language models require OpenAI Chat, OpenAI Completions, Anthropic Messages, or Gemini generateContent');
    }
    if (group === 'image' && !['openai-images', 'openai-chat'].includes(apiProtocol)) {
      throw new HttpError(400, 'Drawing models require OpenAI Images or OpenAI Chat Image protocol');
    }
    if (group === 'video' && !['agnes-video', 'grok-video'].includes(apiProtocol)) {
      throw new HttpError(400, 'Video models require Agnes Video or Grok Video protocol');
    }

    const providerHash = createHash('sha256')
      .update(`sub2api\0${binding.id}\0${group}\0${apiProtocol}`, 'utf8')
      .digest('hex')
      .slice(0, 24);
    const provider = `custom-${providerHash}`;
    const imageCapabilities = {
      textToImage: req.body.textToImage !== false,
      imageToImage: req.body.imageToImage === true,
      strength: req.body.strength === true,
      ...(req.body.maskEditing === undefined ? {} : { maskEditing: req.body.maskEditing === true }),
    };
    const videoCapabilities = {
      textToImage: false,
      imageToImage: false,
      strength: false,
      textToVideo: req.body.textToVideo !== false,
      imageToVideo: req.body.imageToVideo === true,
      keyframes: req.body.keyframes === true && req.body.imageToVideo === true,
    };
    const languageCapabilities = {
      textToImage: false,
      imageToImage: false,
      strength: false,
      text: true,
      multimodal: true,
    };
    const capabilities = group === 'language' ? languageCapabilities : group === 'image'
      ? configuredCustomCapabilities({ [binding.model]: imageCapabilities }, [binding.model], apiProtocol)[binding.model] : videoCapabilities;
    const displayName = `Sub2API · ${binding.keyName} · ${group === 'language' ? '语言' : group === 'image' ? '绘图' : '视频'}`.slice(0, 80);
    const encryptedApiKey = encryptApiKey(binding.apiKey, provider);
    await prisma.$transaction(async transaction => {
      await transaction.apiConfig.upsert({
        where: { provider },
        update: {
          displayName,
          apiKey: encryptedApiKey,
          isActive: true,
          models: JSON.stringify([binding.model]),
          capabilities: JSON.stringify({ [binding.model]: capabilities }),
          baseUrl: `${baseUrl}/v1`,
          apiProtocol,
        },
        create: {
          provider,
          displayName,
          apiKey: encryptedApiKey,
          isActive: true,
          models: JSON.stringify([binding.model]),
          capabilities: JSON.stringify({ [binding.model]: capabilities }),
          baseUrl: `${baseUrl}/v1`,
          apiProtocol,
        },
      });
      await saveImageModelPresets(transaction, provider, [binding.model], undefined);
    });
    res.json({ success: true, group, model: binding.model, provider });
  }),
);

configRouter.get('/admin/language-providers', asyncHandler<AuthRequest>(async (_req, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const configs = await prisma.apiConfig.findMany({
    where: { provider: { startsWith: 'custom-' } },
    orderBy: { createdAt: 'asc' },
  });
  const providers = configs
    .filter(config => isCustomLanguageApiProtocol(config.apiProtocol))
    .map(serialiseProvider);
  let current;
  try { current = await loadLanguageModelConfig('language'); } catch { current = null; }
  res.json({
    providers,
    defaultModel: current?.model || '',
    models: current?.models || [],
    labels: current ? Object.fromEntries(Object.entries(current.bindings).map(([selection, binding]) => [selection, languageModelLabel(binding)])) : {},
  });
}));

configRouter.put(
  '/admin/language-default',
  body('model').isString().trim().isLength({ max: 300 }).withMessage('model is invalid'),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const model = String(req.body.model || '').trim();
    if (model) {
      const config = await loadLanguageModelConfig('language');
      if (!config.bindings[model]) throw new HttpError(400, 'The selected language model binding is not available');
    }
    await prisma.siteConfig.upsert({
      where: { key: LANGUAGE_MODEL_PROTOCOL_KEYS.defaultBinding },
      update: { value: model },
      create: { key: LANGUAGE_MODEL_PROTOCOL_KEYS.defaultBinding, value: model },
    });
    res.json({ success: true, model });
  }),
);

configRouter.get(
  '/admin/language/:group',
  languageGroupValidator,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const group = normalizeLanguageModelGroup(req.params.group);
    const keys = languageKeys(group);
    const configs = await prisma.siteConfig.findMany({
      where: {
        key: {
          in: [
            keys.apiKey, keys.model, keys.models, keys.baseUrl,
            MULTIMODAL_MODEL_KEYS.apiKey, MULTIMODAL_MODEL_KEYS.model, MULTIMODAL_MODEL_KEYS.models, MULTIMODAL_MODEL_KEYS.baseUrl,
            LANGUAGE_MODEL_PROTOCOL_KEYS.protocol, LANGUAGE_MODEL_PROTOCOL_KEYS.protocols,
          ],
        },
      },
    });
    const values = Object.fromEntries(configs.map(config => [config.key, config.value]));
    const configured = Boolean(
      (values[keys.apiKey] && decryptSiteConfigSecret(values[keys.apiKey], keys.apiKey))
      || (values[MULTIMODAL_MODEL_KEYS.apiKey] && decryptSiteConfigSecret(values[MULTIMODAL_MODEL_KEYS.apiKey], MULTIMODAL_MODEL_KEYS.apiKey)),
    );
    const model = values[keys.model] || values[MULTIMODAL_MODEL_KEYS.model] || '';
    const models = [...new Set([
      model,
      ...parseModels(values[keys.models] || ''),
      ...parseModels(values[MULTIMODAL_MODEL_KEYS.models] || ''),
    ].filter(Boolean))];
    const protocolMap = parseProtocolMap(values[LANGUAGE_MODEL_PROTOCOL_KEYS.protocols]);
    const apiProtocol = normalizeLanguageApiProtocol(values[LANGUAGE_MODEL_PROTOCOL_KEYS.protocol] || protocolMap[model] || 'openai-messages');
    res.json({
      group,
      apiKey: '',
      apiKeyConfigured: configured,
      model,
      models,
      baseUrl: values[keys.baseUrl] || values[MULTIMODAL_MODEL_KEYS.baseUrl] || '',
      apiProtocol,
      protocols: protocolMap,
    });
  }),
);

configRouter.post(
  '/admin/language/:group/models',
  languageGroupValidator,
  apiKeyValidator,
  body('baseUrl')
    .isString().withMessage('baseUrl must be a string')
    .isLength({ min: 1, max: 2048 }).withMessage('baseUrl must contain 1 to 2048 characters')
    .custom(isHttpUrl).withMessage('baseUrl must be an absolute HTTP(S) URL without credentials'),
  body('apiProtocol').optional().isIn([...customLanguageApiProtocols]).withMessage('apiProtocol is invalid'),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const group = normalizeLanguageModelGroup(req.params.group);
    const keys = languageKeys(group);
    const existing = await prisma.siteConfig.findMany({
      where: { key: { in: [keys.apiKey, MULTIMODAL_MODEL_KEYS.apiKey] } },
    });
    const existingValues = Object.fromEntries(existing.map(item => [item.key, item.value]));
    const submittedApiKey = String(req.body.apiKey || '').trim();
    const storedApiKey = existingValues[keys.apiKey]
      ? decryptSiteConfigSecret(existingValues[keys.apiKey], keys.apiKey)
      : existingValues[MULTIMODAL_MODEL_KEYS.apiKey]
        ? decryptSiteConfigSecret(existingValues[MULTIMODAL_MODEL_KEYS.apiKey], MULTIMODAL_MODEL_KEYS.apiKey)
        : '';
    const apiKey = submittedApiKey || storedApiKey;
    if (!apiKey) throw new HttpError(400, 'An API key is required to discover language models');
    const apiProtocol = normalizeLanguageApiProtocol(req.body.apiProtocol);

    const models = await listCustomProviderModels(apiKey, normaliseBaseUrl(req.body.baseUrl), apiProtocol);
    res.json({ success: true, models });
  }),
);

configRouter.put(
  '/admin/language/:group',
  languageGroupValidator,
  apiKeyValidator,
  body('clearApiKey').optional().isBoolean().withMessage('clearApiKey must be a boolean').toBoolean(),
  body('model').isString().trim().isLength({ max: 128 }).withMessage('model must contain at most 128 characters'),
  body('models').optional().isArray({ max: 500 }).withMessage('models must be an array with at most 500 entries'),
  body('models.*').optional().isString().trim().isLength({ min: 1, max: 128 }).withMessage('each model must contain 1 to 128 characters'),
  body('baseUrl').isString().trim().isLength({ min: 1, max: 2048 }).custom(isHttpUrl).withMessage('baseUrl must be an HTTP(S) URL'),
  body('apiProtocol').optional().isIn([...customLanguageApiProtocols]).withMessage('apiProtocol is invalid'),
  body('protocols').optional().isObject().withMessage('protocols must be an object'),
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const group = normalizeLanguageModelGroup(req.params.group);
    const keys = languageKeys(group);
    const existingRecords = await prisma.siteConfig.findMany({
      where: { key: { in: [keys.apiKey, MULTIMODAL_MODEL_KEYS.apiKey] } },
    });
    const existingValues = Object.fromEntries(existingRecords.map(item => [item.key, item.value]));
    const existing = existingRecords.find(item => item.key === keys.apiKey) || null;
    const submittedApiKey = String(req.body.apiKey || '');
    const clearApiKey = req.body.clearApiKey === true;
    const submittedModels: string[] = [];
    if (Array.isArray(req.body.models)) {
      for (const item of req.body.models) {
        const model = String(item).trim();
        if (model) submittedModels.push(model);
      }
    }
    const models = [...new Set(submittedModels)];
    const requestedModel = String(req.body.model || '').trim();
    let selectedModel = '';
    if (models.includes(requestedModel)) selectedModel = requestedModel;
    else if (models.length > 0) selectedModel = models[0]!;
    const defaultProtocol = normalizeLanguageApiProtocol(req.body.apiProtocol);
    const protocolMap: Record<string, string> = {};
    if (req.body.protocols && typeof req.body.protocols === 'object' && !Array.isArray(req.body.protocols)) {
      for (const [model, protocol] of Object.entries(req.body.protocols as Record<string, unknown>)) {
        if (model.trim() && isCustomLanguageApiProtocol(protocol)) protocolMap[model.trim()] = protocol;
      }
    }
    for (const model of models) {
      if (!protocolMap[model]) protocolMap[model] = defaultProtocol;
    }
    const updates = [
      prisma.siteConfig.upsert({
        where: { key: keys.model },
        update: { value: selectedModel },
        create: { key: keys.model, value: selectedModel },
      }),
      prisma.siteConfig.upsert({
        where: { key: keys.models },
        update: { value: JSON.stringify(models) },
        create: { key: keys.models, value: JSON.stringify(models) },
      }),
      prisma.siteConfig.upsert({
        where: { key: keys.baseUrl },
        update: { value: normaliseBaseUrl(req.body.baseUrl)! },
        create: { key: keys.baseUrl, value: normaliseBaseUrl(req.body.baseUrl)! },
      }),
      prisma.siteConfig.upsert({
        where: { key: LANGUAGE_MODEL_PROTOCOL_KEYS.protocol },
        update: { value: selectedModel ? (protocolMap[selectedModel] || defaultProtocol) : defaultProtocol },
        create: { key: LANGUAGE_MODEL_PROTOCOL_KEYS.protocol, value: selectedModel ? (protocolMap[selectedModel] || defaultProtocol) : defaultProtocol },
      }),
      prisma.siteConfig.upsert({
        where: { key: LANGUAGE_MODEL_PROTOCOL_KEYS.protocols },
        update: { value: JSON.stringify(protocolMap) },
        create: { key: LANGUAGE_MODEL_PROTOCOL_KEYS.protocols, value: JSON.stringify(protocolMap) },
      }),
    ];
    if (submittedApiKey || clearApiKey) {
      const value = submittedApiKey ? encryptSiteConfigSecret(submittedApiKey, keys.apiKey) : '';
      updates.push(prisma.siteConfig.upsert({
        where: { key: keys.apiKey },
        update: { value },
        create: { key: keys.apiKey, value },
      }));
    } else if (!existing) {
      const legacyPlain = existingValues[MULTIMODAL_MODEL_KEYS.apiKey]
        ? decryptSiteConfigSecret(existingValues[MULTIMODAL_MODEL_KEYS.apiKey], MULTIMODAL_MODEL_KEYS.apiKey)
        : '';
      updates.push(prisma.siteConfig.upsert({
        where: { key: keys.apiKey },
        update: {},
        create: {
          key: keys.apiKey,
          value: legacyPlain ? encryptSiteConfigSecret(legacyPlain, keys.apiKey) : '',
        },
      }));
    }
    await prisma.$transaction(updates);
    res.json({ success: true, group });
  }),
);

configRouter.get('/admin/all', asyncHandler<AuthRequest>(async (_req, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const configs = await prisma.apiConfig.findMany();
  const presets = await loadProviderImagePresets(configs.map(config => ({ provider: config.provider, models: parseModels(config.models) })));
  res.json(configs.map(config => ({ ...serialiseProvider(config), imagePresets: presets.get(config.provider) || {} })));
}));

configRouter.post(
  '/admin/:provider/test',
  providerNameParamValidation,
  supportedProviderParamValidation,
  apiKeyValidator,
  baseUrlValidator,
  proxyUrlValidator,
  clearProxyUrlValidator,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const providerName = req.params.provider;
    const submitted = req.body as {
      apiKey: string;
      baseUrl?: string | null;
      proxyUrl?: string | null;
      clearProxyUrl?: boolean;
    };
    const existing = await prisma.apiConfig.findUnique({ where: { provider: providerName } });
    const stored = storedOrSubmittedApiKey(existing, providerName, submitted.apiKey);
    const apiKey = resolveProviderApiKey(providerName, stored.apiKey);
    if (!apiKey) {
      res.status(400).json({ error: 'An API key is required to test the provider connection' });
      return;
    }
    const baseUrl = submitted.baseUrl === undefined ? existing?.baseUrl || null : normaliseBaseUrl(submitted.baseUrl);
    const proxy = resolvedProviderProxy(existing, providerName, submitted.proxyUrl, submitted.clearProxyUrl);
    if (providerName === 'gemini' && !proxy.plaintext) {
      res.status(400).json({ error: 'Gemini requires an HTTP proxy configuration' });
      return;
    }
    try {
      const models = await getProvider(providerName).listModels({ apiKey, baseUrl, proxyUrl: proxy.plaintext });
      res.json({ success: true, models });
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unknown provider error';
      throw new HttpError(502, `Connection test failed: ${String(redactLogValue(detail)).slice(0, 500)}`);
    }
  }),
);

configRouter.put(
  '/admin/:provider',
  providerNameParamValidation,
  supportedProviderParamValidation,
  apiKeyValidator,
  clearApiKeyValidator,
  body('isActive').isBoolean().withMessage('isActive must be a boolean').toBoolean(),
  ...modelValidators(),
  baseUrlValidator,
  proxyUrlValidator,
  clearProxyUrlValidator,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const provider = req.params.provider;
    const {
      apiKey: submittedApiKey,
      clearApiKey,
      isActive,
      baseUrl,
      proxyUrl,
      clearProxyUrl,
    } = req.body as {
      apiKey: string;
      clearApiKey?: boolean;
      isActive: boolean;
      baseUrl?: string | null;
      proxyUrl?: string | null;
      clearProxyUrl?: boolean;
    };
    const models = [...new Set((req.body.models as string[]).map(model => model.trim()))];
    const existing = await prisma.apiConfig.findUnique({ where: { provider } });
    const { apiKey: configuredApiKey, encryptedApiKey } = storedOrSubmittedApiKey(existing, provider, submittedApiKey, clearApiKey);
    const apiKey = resolveProviderApiKey(provider, configuredApiKey);
    const proxy = resolvedProviderProxy(existing, provider, proxyUrl, clearProxyUrl);
    if (isActive && (!apiKey || models.length === 0)) {
      res.status(400).json({ error: 'An active provider requires an API key and at least one model' });
      return;
    }
    if (provider === 'gemini' && isActive && !proxy.plaintext) {
      res.status(400).json({ error: 'An active Gemini provider requires an HTTP proxy configuration' });
      return;
    }
    const config = await prisma.$transaction(async transaction => {
      const saved = await transaction.apiConfig.upsert({
        where: { provider },
        update: {
          apiKey: encryptedApiKey,
          isActive,
          models: JSON.stringify(models),
          baseUrl: normaliseBaseUrl(baseUrl),
          proxyUrl: proxy.encrypted,
        },
        create: {
          provider,
          apiKey: encryptedApiKey,
          isActive,
          models: JSON.stringify(models),
          baseUrl: normaliseBaseUrl(baseUrl),
          proxyUrl: proxy.encrypted,
        },
      });
      await saveImageModelPresets(transaction, provider, models, req.body.imagePresets);
      return saved;
    });
    res.json({ success: true, provider: config.provider, isActive: config.isActive });
  }),
);

async function saveCustomProvider(
  provider: string,
  existing: { apiKey: string; apiProtocol?: string | null; proxyUrl?: string | null; baseUrl?: string | null; capabilities?: string | null; capabilityVerification?: string | null } | null,
  bodyValue: Record<string, unknown>,
) {
  const displayName = typeof bodyValue.displayName === 'string' ? bodyValue.displayName.trim() : '';
  const submittedApiKey = bodyValue.apiKey as string;
  const isActive = bodyValue.isActive as boolean;
  const models = [...new Set((bodyValue.models as string[]).map(model => model.trim()))];
  const baseUrl = normaliseBaseUrl(bodyValue.baseUrl);
  const apiProtocol = bodyValue.apiProtocol === undefined
    ? normalizeCustomApiProtocol(existing?.apiProtocol)
    : normalizeCustomApiProtocol(bodyValue.apiProtocol);
  const capabilities = configuredCustomCapabilities(bodyValue.capabilities, models, apiProtocol);
  const { apiKey, encryptedApiKey } = storedOrSubmittedApiKey(existing, provider, submittedApiKey, bodyValue.clearApiKey === true);
  const proxy = resolvedProviderProxy(existing, provider, bodyValue.proxyUrl, bodyValue.clearProxyUrl);
  const hasImageModels = Object.values(capabilities)
    .some(capability => capability.textToImage || capability.imageToImage);
  const hasVideoModels = Object.values(capabilities)
    .some(capability => capability.textToVideo || capability.imageToVideo || capability.keyframes);
  const hasLanguageModels = Object.values(capabilities)
    .some(capability => capability.text === true || capability.multimodal === true);
  if (!displayName) throw new HttpError(400, 'A custom provider display name is required');
  if (isActive && !baseUrl) throw new HttpError(400, 'An active custom provider requires a Base URL');
  if (isActive && !apiKey.trim()) throw new HttpError(400, 'An active custom provider requires an API key');
  if (isActive && models.length === 0) throw new HttpError(400, 'An active custom provider requires at least one model');
  if (hasImageModels && !isCustomImageApiProtocol(apiProtocol)) {
    throw new HttpError(400, `API protocol ${apiProtocol} does not support image model capabilities`);
  }
  if (hasVideoModels && !isCustomVideoApiProtocol(apiProtocol)) {
    throw new HttpError(400, `API protocol ${apiProtocol} does not support video model capabilities`);
  }
  if (hasLanguageModels && !isCustomLanguageApiProtocol(apiProtocol)) {
    throw new HttpError(400, `API protocol ${apiProtocol} does not support language model capabilities`);
  }
  if (hasLanguageModels && (hasImageModels || hasVideoModels)) {
    throw new HttpError(400, 'Language providers must be configured separately from image and video providers');
  }

  const data = {
    displayName,
    apiKey: encryptedApiKey,
    isActive,
    models: JSON.stringify(models),
    capabilities: JSON.stringify(capabilities),
    capabilityVerification: JSON.stringify(verificationForSave({ existing, models, protocol: apiProtocol, capabilities, baseUrl, credentialChanged: bodyValue.clearApiKey === true || Boolean(submittedApiKey && submittedApiKey !== maskApiKey(existing ? decryptApiKey(existing.apiKey, provider) : '')) || proxy.encrypted !== (existing?.proxyUrl || null), submitted: bodyValue.capabilityVerification })),
    baseUrl,
    apiProtocol,
    proxyUrl: proxy.encrypted,
  };
  return { data, isActive, models };
}

const customProviderSaveValidators = [
  body('displayName').isString().trim().isLength({ min: 1, max: 80 }).withMessage('displayName must contain 1 to 80 characters'),
  apiKeyValidator,
  clearApiKeyValidator,
  body('isActive').isBoolean().withMessage('isActive must be a boolean').toBoolean(),
  ...modelValidators(),
  capabilitiesValidator,
  baseUrlValidator,
  customApiProtocolValidator,
  proxyUrlValidator,
  clearProxyUrlValidator,
];

async function listCustomProviderModels(
  apiKey: string,
  baseUrl: string | null,
  apiProtocol = normalizeCustomApiProtocol(undefined),
): Promise<string[]> {
  if (!apiKey || !baseUrl) {
    throw new HttpError(400, 'An API key and Base URL are required to test the provider connection');
  }
  try {
    return await new CustomOpenAICompatibleProvider({}, apiProtocol).listModels({ apiKey, baseUrl });
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown provider error';
    throw new HttpError(502, `Connection test failed: ${String(redactLogValue(detail)).slice(0, 500)}`);
  }
}

async function deleteProviderConfig(provider: string): Promise<void> {
  await prisma.$transaction(async transaction => {
    const defaultProvider = await transaction.siteConfig.findUnique({
      where: { key: 'default_provider' },
      select: { value: true },
    });

    await transaction.apiConfig.delete({ where: { provider } });
    await transaction.siteConfig.deleteMany({ where: { key: imageModelPresetsKey(provider) } });
    const languageDefault = await transaction.siteConfig.findUnique({
      where: { key: LANGUAGE_MODEL_PROTOCOL_KEYS.defaultBinding },
      select: { value: true },
    });
    if (languageDefault?.value.startsWith(`${provider}::`)) {
      await transaction.siteConfig.upsert({
        where: { key: LANGUAGE_MODEL_PROTOCOL_KEYS.defaultBinding },
        update: { value: '' },
        create: { key: LANGUAGE_MODEL_PROTOCOL_KEYS.defaultBinding, value: '' },
      });
    }

    if (normalizeProviderName(defaultProvider?.value || '') !== provider) return;

    await transaction.siteConfig.upsert({
      where: { key: 'default_provider' },
      update: { value: '' },
      create: { key: 'default_provider', value: '' },
    });
    await transaction.siteConfig.upsert({
      where: { key: 'default_model' },
      update: { value: '' },
      create: { key: 'default_model', value: '' },
    });
  });
}

configRouter.post(
  '/admin/custom/connection-test',
  apiKeyValidator,
  baseUrlValidator,
  customApiProtocolValidator,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const apiKey = String(req.body.apiKey || '');
    const baseUrl = normaliseBaseUrl(req.body.baseUrl);
    const apiProtocol = normalizeCustomApiProtocol(req.body.apiProtocol);
    const models = await listCustomProviderModels(apiKey, baseUrl, apiProtocol);
    res.json({ success: true, models });
  }),
);

configRouter.post(
  '/admin/custom',
  ...customProviderSaveValidators,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const provider = `custom-${randomUUID()}`;
    const { data, isActive, models } = await saveCustomProvider(provider, null, req.body as Record<string, unknown>);
    await prisma.$transaction(async transaction => {
      await transaction.apiConfig.create({ data: { provider, ...data } });
      await saveImageModelPresets(transaction, provider, models, req.body.imagePresets);
    });
    res.status(201).json({ success: true, provider, isActive });
  }),
);

configRouter.put(
  '/admin/custom/:provider',
  customProviderParamValidation,
  ...customProviderSaveValidators,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const provider = req.params.provider;
    const existing = await prisma.apiConfig.findUnique({ where: { provider } });
    if (!existing) throw new HttpError(404, `Provider ${provider} not found`);
    const { data, isActive, models } = await saveCustomProvider(provider, existing, req.body as Record<string, unknown>);
    await prisma.$transaction(async transaction => {
      await transaction.apiConfig.update({ where: { provider }, data });
      await saveImageModelPresets(transaction, provider, models, req.body.imagePresets);
    });
    res.json({ success: true, provider, isActive });
  }),
);

const nativeSearchProbeLimit = rateLimit({ windowMs: 60_000, limit: 3, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: '联网验证过于频繁，请稍后重试' } });
configRouter.post('/admin/custom/:provider/verify-web-search', nativeSearchProbeLimit, customProviderParamValidation,
  body('model').isString().trim().isLength({ min: 1, max: 300 }), handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const verification = await verifyNativeWebSearch(req.params.provider, req.body.model);
    res.json({ success: true, model: req.body.model, verification });
  }));

configRouter.post(
  '/admin/custom/:provider/test',
  customProviderParamValidation,
  apiKeyValidator,
  baseUrlValidator,
  customApiProtocolValidator,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const provider = req.params.provider;
    const submitted = req.body as { apiKey: string; baseUrl?: string | null; apiProtocol?: string };
    const existing = await prisma.apiConfig.findUnique({ where: { provider } });
    if (!existing) throw new HttpError(404, `Provider ${provider} not found`);
    const { apiKey } = storedOrSubmittedApiKey(existing, provider, submitted.apiKey);
    const baseUrl = submitted.baseUrl === undefined ? existing.baseUrl : normaliseBaseUrl(submitted.baseUrl);
    const apiProtocol = submitted.apiProtocol === undefined
      ? normalizeCustomApiProtocol(existing.apiProtocol)
      : normalizeCustomApiProtocol(submitted.apiProtocol);
    const models = await listCustomProviderModels(apiKey, baseUrl, apiProtocol);
    res.json({ success: true, models });
  }),
);

configRouter.delete(
  '/admin/custom/:provider',
  customProviderParamValidation,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const provider = req.params.provider;
    const existing = await prisma.apiConfig.findUnique({ where: { provider }, select: { id: true } });
    if (!existing) throw new HttpError(404, `Provider ${provider} not found`);
    await deleteProviderConfig(provider);
    res.json({ success: true });
  }),
);

configRouter.delete(
  '/admin/:provider',
  providerNameParamValidation,
  supportedProviderParamValidation,
  handleValidationErrors,
  asyncHandler<AuthRequest>(async (req, res: Response) => {
    const provider = req.params.provider;
    const existing = await prisma.apiConfig.findUnique({ where: { provider }, select: { id: true } });
    if (!existing) {
      res.status(404).json({ error: `Provider ${provider} not found` });
      return;
    }
    await deleteProviderConfig(provider);
    res.json({ success: true });
  }),
);
