import { parseProviderModels as parseModels, serialiseProvider } from '../../services/providerConfiguration';
import { Router, Response } from 'express';
import { body, param } from 'express-validator';
import { AuthRequest } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { prisma } from '../../utils/prisma';
import { asyncHandler } from '../../utils/asyncHandler';
import { HttpError } from '../../utils/httpError';
import { customLanguageApiProtocols, isCustomLanguageApiProtocol } from '../../services/aiProviders';
import { LanguageModelGroup, normalizeLanguageModelGroup } from '../../services/modelGroups';
import { decryptSiteConfigSecret, encryptSiteConfigSecret, LANGUAGE_MODEL_PROTOCOL_KEYS, MULTIMODAL_MODEL_KEYS, TEXT_MODEL_KEYS } from '../../utils/siteConfigSecret';
import { normalizeLanguageApiProtocol } from '../../services/languageClient';
import { loadLanguageModelConfig } from '../../services/languageModelConfig';
import { languageModelLabel } from '../../services/languageModelConfig';
import { isHttpUrl, apiKeyValidator } from './validation';
import { normaliseBaseUrl, listCustomProviderModels, urlOriginOrNull } from './providerConfig.service';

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

export function registerLanguageConfigRoutes(configRouter: Router): void {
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
        where: { key: { in: [keys.apiKey, keys.baseUrl, MULTIMODAL_MODEL_KEYS.apiKey, MULTIMODAL_MODEL_KEYS.baseUrl] } },
      });
      const existingValues = Object.fromEntries(existing.map(item => [item.key, item.value]));
      const submittedApiKey = String(req.body.apiKey || '').trim();
      const storedApiKey = existingValues[keys.apiKey]
        ? decryptSiteConfigSecret(existingValues[keys.apiKey], keys.apiKey)
        : existingValues[MULTIMODAL_MODEL_KEYS.apiKey]
          ? decryptSiteConfigSecret(existingValues[MULTIMODAL_MODEL_KEYS.apiKey], MULTIMODAL_MODEL_KEYS.apiKey)
          : '';
      const targetBaseUrl = normaliseBaseUrl(req.body.baseUrl);
      const storedBaseUrl = existingValues[keys.baseUrl] || existingValues[MULTIMODAL_MODEL_KEYS.baseUrl] || '';
      if (!submittedApiKey && storedApiKey && urlOriginOrNull(targetBaseUrl) !== urlOriginOrNull(storedBaseUrl)) {
        throw new HttpError(400, '修改 Base URL 后请重新输入 API Key 再拉取模型列表');
      }
      const apiKey = submittedApiKey || storedApiKey;
      if (!apiKey) throw new HttpError(400, 'An API key is required to discover language models');
      const apiProtocol = normalizeLanguageApiProtocol(req.body.apiProtocol);

      const models = await listCustomProviderModels(apiKey, targetBaseUrl, apiProtocol);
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
}
