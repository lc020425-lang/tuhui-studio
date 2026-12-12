import { prisma } from '../../utils/prisma';
import {
  getProvider,
  isCustomProviderName,
  normalizeCustomApiProtocol,
  parseCustomModelCapabilities,
  supportedProviderNames,
} from '../../services/aiProviders';
import { maskEditingSupported, type ModelCapabilities } from '../../services/aiProviders/types';
import { isGifCapableImageModel, isGptImageModel } from '../../services/aiProviders/customOpenAICompatible';
import { imageAspectRatios, imageOutputOptions, loadProviderImagePresets } from '../../services/imageModelPresets';
import { readableProviderName } from '../../services/providerLabels';
import { buildModelCatalogView, type CatalogModelEntryView, type ModelCatalogView } from './catalog.view';

function parseStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).map(item => item.trim())
      : [];
  } catch {
    return [];
  }
}

export async function getUnifiedModelCatalog(): Promise<ModelCatalogView> {
  const [configs, siteRows] = await Promise.all([
    prisma.apiConfig.findMany({
      where: {
        isActive: true,
        OR: [
          { provider: { in: [...supportedProviderNames] } },
          { provider: { startsWith: 'custom-' } },
        ],
      },
      select: {
        provider: true,
        displayName: true,
        models: true,
        capabilities: true,
        apiProtocol: true,
      },
    }),
    prisma.siteConfig.findMany({
      where: { key: { in: ['default_provider', 'default_model'] } },
      select: { key: true, value: true },
    }),
  ]);

  const site = new Map(siteRows.map(row => [row.key, row.value]));
  const presetsByProvider = await loadProviderImagePresets(
    configs.map(config => ({ provider: config.provider, models: parseStringArray(config.models) })),
  );

  const entries: CatalogModelEntryView[] = [];

  for (const config of configs) {
    const models = parseStringArray(config.models);
    const custom = isCustomProviderName(config.provider);
    const protocol = custom ? normalizeCustomApiProtocol(config.apiProtocol) : undefined;
    const customCaps = custom ? parseCustomModelCapabilities(config.capabilities) : {};
    const builtInProvider = !custom ? getProvider(config.provider) : null;
    const presets = presetsByProvider.get(config.provider) || {};
    const providerLabel = readableProviderName(config.provider, config.displayName);

    for (const model of models) {
      const cap: ModelCapabilities | null = custom
        ? (customCaps[model] || null)
        : (builtInProvider?.getModelCapabilities(model) || null);
      if (!cap) continue;

      const isVideo = Boolean(cap.textToVideo || cap.imageToVideo);
      const isImage = Boolean(cap.textToImage || cap.imageToImage);
      if (!isImage && !isVideo) continue;

      const outputOptions = isImage ? imageOutputOptions(model, presets) : { resolutions: [], qualities: [] };
      const aspectRatios = isImage ? imageAspectRatios(config.provider, model, presets) : [];
      const supportsMultiReference = isImage && Boolean(cap.imageToImage) && (
        custom
        || config.provider === 'gemini'
        || (config.provider === 'openai' && isGptImageModel(model))
      );
      const supportsNativeMask = isImage && maskEditingSupported(cap, { protocol, builtIn: !custom });
      const resolutions = outputOptions.resolutions;

      entries.push({
        provider: config.provider,
        providerLabel,
        model,
        displayName: model,
        group: isVideo && !isImage ? 'video' : 'image',
        capabilities: cap,
        aspectRatios,
        qualities: outputOptions.qualities,
        resolutions,
        supportsMultiReference,
        supportsNativeMask,
        supportsHighResolution: isImage && (resolutions.includes('2k') || resolutions.includes('4k')),
        supportsGif: isImage && isGifCapableImageModel(model),
      });
    }
  }

  const defaultProvider = site.get('default_provider') === 'logical' ? null : (site.get('default_provider') || null);
  const defaultModel = defaultProvider ? (site.get('default_model') || null) : null;

  return buildModelCatalogView({
    entries,
    defaultProvider,
    defaultModel,
  });
}
