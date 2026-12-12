import { getUnifiedModelCatalog } from '../catalog/catalog.service';
import { BUILT_IN_LABELS, parseProviderModels as parseModels } from '../../services/providerConfiguration';
import { Router, Request, Response } from 'express';
import { param } from 'express-validator';
import { handleValidationErrors } from '../../middleware/validation';
import { prisma } from '../../utils/prisma';
import { asyncHandler } from '../../utils/asyncHandler';
import { getProvider, isCustomProviderName, isSupportedProvider, parseCustomModelCapabilities, supportedProviderNames } from '../../services/aiProviders';
import { isGifCapableImageModel } from '../../services/aiProviders/customOpenAICompatible';
import { maskEditingSupported } from '../../services/aiProviders/types';
import { GenerationModelGroup, modelSupportsGenerationGroup } from '../../services/modelGroups';
import { parseCapabilityVerification } from '../../services/languageCapabilities';
import { imageAspectRatios, imageOutputOptions, ImageModelPresets, loadProviderImagePresets } from '../../services/imageModelPresets';
import { applicationProfile } from '../../config/applicationEdition';
import { configuredRegisterEmailDomain } from '../../utils/corporateEmail';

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
    ...(config.apiProtocol ? { apiProtocol: config.apiProtocol } : {}),
    capabilityVerification: parseCapabilityVerification(config.capabilityVerification, models, config.apiProtocol || 'openai-messages'),
    models,
    gifModels: models.filter(model => (capabilities[model]?.textToImage || capabilities[model]?.imageToImage) && isGifCapableImageModel(model)),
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

function publicProviderForGroup(config: Parameters<typeof publicProvider>[0], group: GenerationModelGroup, imagePresets: ImageModelPresets) {
  const provider = publicProvider(config, imagePresets);
  const models = provider.models.filter(model => modelSupportsGenerationGroup(provider.capabilities[model], group));
  if (models.length === 0) return null;
  return {
    ...provider,
    models,
    gifModels: group === 'image' ? models.filter(model => isGifCapableImageModel(model)) : undefined,
    aspectRatios: group === 'image'
      ? Object.fromEntries(models.map(model => [model, provider.aspectRatios[model]]))
      : undefined,
    imageOptions: group === 'image' ? Object.fromEntries(models.map(model => [model, provider.imageOptions[model]])) : undefined,
    capabilities: Object.fromEntries(models.map(model => [model, provider.capabilities[model]])),
    group,
  };
}

export function registerPublicConfigRoutes(configRouter: Router): void {
  configRouter.get('/catalog', asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await getUnifiedModelCatalog());
  }));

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
      const presets = group === 'image'
        ? await loadProviderImagePresets(configs.map(config => ({ provider: config.provider, models: parseModels(config.models) })))
        : new Map<string, ImageModelPresets>();
      const channelProviders = configs.flatMap(config => {
        const provider = publicProviderForGroup(config, group, presets.get(config.provider) || {});
        return provider ? [provider] : [];
      });
      res.json(channelProviders);
    }),
  );

  configRouter.get('/site', asyncHandler(async (_req: Request, res: Response) => {
    const configs = await prisma.siteConfig.findMany({
      where: {
        key: {
          in: [
            'site_name',
            'site_desc',
            'default_provider',
            'default_model',
            'announcement_enabled',
            'announcement_title',
            'announcement_content',
            'announcement_revision',
            'infinite_canvas_enabled',
            'infinite_canvas_url',
            'register_auto_approve',
          ],
        },
      },
      select: { key: true, value: true },
    });
    const site: Record<string, string> = Object.fromEntries(configs.map(config => [config.key, config.value]));
    if (site.default_provider === 'logical') { delete site.default_provider; delete site.default_model; }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...site, ...applicationProfile(), register_email_domain: configuredRegisterEmailDomain() });
  }));
}
