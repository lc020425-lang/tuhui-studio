import { randomUUID } from 'crypto';
import { parseProviderModels as parseModels, serialiseProvider } from '../../services/providerConfiguration';
import { Router, Response } from 'express';
import { body } from 'express-validator';
import { AuthRequest } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { prisma } from '../../utils/prisma';
import { asyncHandler } from '../../utils/asyncHandler';
import { HttpError } from '../../utils/httpError';
import { getProvider, normalizeCustomApiProtocol, resolveProviderApiKey } from '../../services/aiProviders';
import { getGlobalOutboundProxyUrl } from '../../services/aiProviders/proxyFetch';
import { verifyNativeWebSearch } from '../../services/nativeWebSearchVerification';
import rateLimit from 'express-rate-limit';
import { loadProviderImagePresetsWithWarnings } from '../../services/imageModelPresets';
import { modelValidators, apiKeyValidator, clearApiKeyValidator, baseUrlValidator, proxyUrlValidator, clearProxyUrlValidator, customApiProtocolValidator, providerNameParamValidation, supportedProviderParamValidation, customProviderParamValidation, customProviderSaveValidators } from './validation';
import { normaliseBaseUrl, sanitizeConnectionTestError, storedOrSubmittedApiKey, resolvedProviderProxy, listCustomProviderModels, deleteProviderConfig, createCustomProvider, updateCustomProvider, saveBuiltInProvider, urlOriginOrNull } from './providerConfig.service';

const BUILTIN_PROVIDER_DEFAULT_ORIGINS: Readonly<Record<string, string>> = {
  openai: 'https://api.openai.com',
  gemini: 'https://generativelanguage.googleapis.com',
  grok: 'https://api.x.ai',
  doubao: 'https://ark.cn-beijing.volces.com',
  aicat: 'https://988665.xyz',
};

export function registerProviderConfigRoutes(configRouter: Router): void {
  configRouter.get('/admin/all', asyncHandler<AuthRequest>(async (_req, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const configs = await prisma.apiConfig.findMany();
    const { presets, warnings } = await loadProviderImagePresetsWithWarnings(
      configs.map(config => ({ provider: config.provider, models: parseModels(config.models) })),
    );
    res.json(configs.map(config => ({
      ...serialiseProvider(config),
      imagePresets: presets.get(config.provider) || {},
      ...(warnings.has(config.provider) ? { presetWarning: warnings.get(config.provider) } : {}),
    })));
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
      const existingOrigin = urlOriginOrNull(existing?.baseUrl) || BUILTIN_PROVIDER_DEFAULT_ORIGINS[providerName] || null;
      const targetOrigin = urlOriginOrNull(baseUrl) || BUILTIN_PROVIDER_DEFAULT_ORIGINS[providerName] || null;
      const usedStoredOrEnvKey = stored.reusedStored || (!submitted.apiKey.trim() && Boolean(apiKey));
      if (usedStoredOrEnvKey && submitted.baseUrl !== undefined && targetOrigin !== existingOrigin) {
        throw new HttpError(400, '修改 Base URL 后请重新输入 API Key 再进行连接测试');
      }
      const proxy = resolvedProviderProxy(existing, providerName, submitted.proxyUrl, submitted.clearProxyUrl);
      if (providerName === 'gemini' && !proxy.plaintext && !getGlobalOutboundProxyUrl()) {
        res.status(400).json({ error: 'Gemini requires an HTTP proxy configuration' });
        return;
      }
      try {
        const models = await getProvider(providerName).listModels({ apiKey, baseUrl, proxyUrl: proxy.plaintext });
        res.json({ success: true, models });
      } catch (error) {
        throw new HttpError(502, `Connection test failed: ${sanitizeConnectionTestError(error)}`);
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
      const config = await saveBuiltInProvider(req.params.provider, req.body);
      res.json({ success: true, provider: config.provider, isActive: config.isActive });
    }),
  );

  configRouter.post(
    '/admin/custom/connection-test',
    apiKeyValidator,
    baseUrlValidator,
    customApiProtocolValidator,
    proxyUrlValidator,
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const apiKey = String(req.body.apiKey || '');
      const baseUrl = normaliseBaseUrl(req.body.baseUrl);
      const apiProtocol = normalizeCustomApiProtocol(req.body.apiProtocol);
      const proxyUrl = typeof req.body.proxyUrl === 'string' && req.body.proxyUrl.trim() ? req.body.proxyUrl.trim() : null;
      const models = await listCustomProviderModels(apiKey, baseUrl, apiProtocol, proxyUrl);
      res.json({ success: true, models });
    }),
  );

  configRouter.post(
    '/admin/custom',
    ...customProviderSaveValidators,
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const provider = `custom-${randomUUID()}`;
      const { isActive } = await createCustomProvider(provider, req.body);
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
      const { isActive } = await updateCustomProvider(provider, req.body);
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
    proxyUrlValidator,
    clearProxyUrlValidator,
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const provider = req.params.provider;
      const submitted = req.body as {
        apiKey: string;
        baseUrl?: string | null;
        apiProtocol?: string;
        proxyUrl?: string | null;
        clearProxyUrl?: boolean;
      };
      const existing = await prisma.apiConfig.findUnique({ where: { provider } });
      if (!existing) throw new HttpError(404, `Provider ${provider} not found`);
      const { apiKey, reusedStored } = storedOrSubmittedApiKey(existing, provider, submitted.apiKey);
      const baseUrl = submitted.baseUrl === undefined ? existing.baseUrl : normaliseBaseUrl(submitted.baseUrl);
      if (reusedStored && submitted.baseUrl !== undefined && urlOriginOrNull(baseUrl) !== urlOriginOrNull(existing.baseUrl)) {
        throw new HttpError(400, '修改 Base URL 后请重新输入 API Key 再进行连接测试');
      }
      const apiProtocol = submitted.apiProtocol === undefined
        ? normalizeCustomApiProtocol(existing.apiProtocol)
        : normalizeCustomApiProtocol(submitted.apiProtocol);
      const proxy = resolvedProviderProxy(existing, provider, submitted.proxyUrl, submitted.clearProxyUrl);
      const models = await listCustomProviderModels(apiKey, baseUrl, apiProtocol, proxy.plaintext || null);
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
}
