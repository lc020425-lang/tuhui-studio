import { createHash } from 'node:crypto';
import type { ModelCapabilities } from '../../services/aiProviders/types';
import { isGifCapableImageModel } from '../../services/aiProviders/customOpenAICompatible';

export interface CatalogModelEntryView {
  provider: string;
  providerLabel: string;
  model: string;
  displayName: string;
  group: 'image' | 'video';
  capabilities: ModelCapabilities;
  aspectRatios: string[];
  qualities: string[];
  resolutions: Array<'1k' | '2k' | '4k'>;
  supportsMultiReference: boolean;
  supportsNativeMask: boolean;
  supportsHighResolution: boolean;
  supportsGif?: boolean;
}

export interface ModelCatalogView {
  schemaVersion: 1;
  revision: string;
  generatedAt: string;
  defaults: {
    imageProvider: string | null;
    imageModel: string | null;
  };
  capabilities: {
    imageUpscaleSupported: boolean;
    maxReferenceImages: number;
    supportedOutputFormats: ReadonlyArray<'png' | 'jpeg' | 'webp' | 'gif'>;
    gifModels: string[];
    highResolutionImageModels: string[];
    multiReferenceModels: string[];
    nativeMaskModels: string[];
  };
  models: CatalogModelEntryView[];
}

/**
 * Pure presenter function inspired by chatgpt2api's `ModelCatalogView`
 * (`services/model_catalog_service.py`). Produces a deterministic, SHA-revisioned
 * catalog view so frontend clients can cache by `revision` and inspect fine-grained
 * model capabilities without guessing from model names.
 */
export function buildModelCatalogView(input: {
  entries: CatalogModelEntryView[];
  defaultProvider?: string | null;
  defaultModel?: string | null;
  generatedAt?: string;
}): ModelCatalogView {
  const sortedEntries = [...input.entries].sort((a, b) =>
    `${a.provider}:${a.model}`.localeCompare(`${b.provider}:${b.model}`),
  );
  const highResolutionImageModels = sortedEntries
    .filter(item => item.group === 'image' && item.supportsHighResolution)
    .map(item => `${item.provider}/${item.model}`);
  const multiReferenceModels = sortedEntries
    .filter(item => item.group === 'image' && item.supportsMultiReference)
    .map(item => `${item.provider}/${item.model}`);
  const nativeMaskModels = sortedEntries
    .filter(item => item.group === 'image' && item.supportsNativeMask)
    .map(item => `${item.provider}/${item.model}`);
  const gifModels = sortedEntries
    .filter(item => item.group === 'image' && (item.supportsGif ?? isGifCapableImageModel(item.model)))
    .map(item => `${item.provider}/${item.model}`);

  const defaults = {
    imageProvider: input.defaultProvider || sortedEntries.find(item => item.group === 'image')?.provider || null,
    imageModel: input.defaultModel || sortedEntries.find(item => item.group === 'image')?.model || null,
  };

  const canonicalPayload = JSON.stringify({
    defaults,
    entries: sortedEntries,
  });
  const revision = createHash('sha256').update(canonicalPayload).digest('hex').slice(0, 16);

  return {
    schemaVersion: 1,
    revision,
    generatedAt: input.generatedAt || new Date().toISOString(),
    defaults,
    capabilities: {
      imageUpscaleSupported: true,
      maxReferenceImages: 16,
      supportedOutputFormats: ['png', 'jpeg', 'webp', 'gif'],
      gifModels,
      highResolutionImageModels,
      multiReferenceModels,
      nativeMaskModels,
    },
    models: sortedEntries,
  };
}
