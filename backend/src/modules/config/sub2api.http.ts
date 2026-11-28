import { createHash } from 'crypto';
import { parseProviderModels as parseModels } from '../../services/providerConfiguration';
import { Router, Response } from 'express';
import { body } from 'express-validator';
import { AuthRequest } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { prisma } from '../../utils/prisma';
import { asyncHandler } from '../../utils/asyncHandler';
import { encryptApiKey } from '../../utils/apiKeyCrypto';
import { HttpError } from '../../utils/httpError';
import { customLanguageApiProtocols, isCustomLanguageApiProtocol } from '../../services/aiProviders';
import { isLanguageModelGroup } from '../../services/modelGroups';
import { decryptSiteConfigSecret, encryptSiteConfigSecret, SUB2API_MODEL_SYNC_KEYS } from '../../utils/siteConfigSecret';
import { Sub2ApiCatalogBinding, syncSub2ApiModels } from '../../services/sub2apiModelSync';
import { saveImageModelPresets } from '../../services/imageModelPresets';
import { isHttpUrl, apiKeyValidator } from './validation';
import { normaliseBaseUrl, configuredCustomCapabilities, sanitizeConnectionTestError, urlOriginOrNull } from './providerConfig.service';

export function registerSub2ApiRoutes(configRouter: Router): void {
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
        where: { key: { in: [keys.adminKey, keys.baseUrl] } },
      });
      const values = Object.fromEntries(existing.map(config => [config.key, config.value]));
      const submittedAdminKey = String(req.body.apiKey || '').trim();
      const storedAdminKey = decryptSiteConfigSecret(values[keys.adminKey] || '', keys.adminKey);
      const baseUrl = new URL(normaliseBaseUrl(req.body.baseUrl)!).origin;
      const storedOrigin = urlOriginOrNull(values[keys.baseUrl]);
      if (!submittedAdminKey && storedAdminKey && storedOrigin && baseUrl !== storedOrigin) {
        throw new HttpError(400, '修改 Sub2API 地址后请重新输入管理密钥');
      }
      const adminKey = submittedAdminKey || storedAdminKey;
      if (!adminKey) throw new HttpError(400, 'A Sub2API management key is required');
      const userId = Number(req.body.userId);

      let result: Awaited<ReturnType<typeof syncSub2ApiModels>>;
      try {
        result = await syncSub2ApiModels(baseUrl, adminKey, userId);
      } catch (error) {
        throw new HttpError(502, `Sub2API model sync failed: ${sanitizeConnectionTestError(error)}`);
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
      ...customLanguageApiProtocols, 'openai-images', 'openai-chat', 'openai-video', 'grok-video', 'gemini-video', 'agnes-video',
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
        : group === 'video' && /gemini[-_.]?omni|genie[-_.]?\d/i.test(binding.model)
          ? 'gemini-video'
          : String(req.body.apiProtocol);
      const baseUrl = values[keys.baseUrl];
      if (!baseUrl) throw new HttpError(400, 'Configure and synchronize Sub2API before importing models');

      if (group === 'language' && !isCustomLanguageApiProtocol(apiProtocol)) {
        throw new HttpError(400, 'Language models require OpenAI Chat, OpenAI Completions, Anthropic Messages, or Gemini generateContent');
      }
      if (group === 'image' && !['openai-images', 'openai-chat'].includes(apiProtocol)) {
        throw new HttpError(400, 'Drawing models require OpenAI Images or OpenAI Chat Image protocol');
      }
      if (group === 'video' && !['openai-video', 'grok-video', 'gemini-video', 'agnes-video'].includes(apiProtocol)) {
        throw new HttpError(400, 'Video models require OpenAI Video, Grok Video, Gemini Video, or Agnes Video protocol');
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
}
