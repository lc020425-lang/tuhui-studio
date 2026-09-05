import { ModelCapabilities } from './aiProviders/types';

export const MODEL_GROUPS = ['language', 'image', 'video'] as const;
export type ModelGroup = typeof MODEL_GROUPS[number];
export type GenerationModelGroup = Extract<ModelGroup, 'image' | 'video'>;
export type LanguageModelGroup = Extract<ModelGroup, 'language'>;
/** @deprecated Use `language`. Kept so old Sub2API clients can still import into the merged group. */
export type LegacyLanguageModelGroup = 'text' | 'multimodal';

export const FEATURE_MODEL_GROUP = Object.freeze({
  textPrompt: 'language',
  productAnalysis: 'language',
  productCopy: 'language',
  productSuitePrompt: 'language',
  imageGeneration: 'image',
  videoGeneration: 'video',
} as const satisfies Record<string, ModelGroup>);

export function isLanguageModelGroup(value: unknown): value is LanguageModelGroup | LegacyLanguageModelGroup {
  return value === 'language' || value === 'text' || value === 'multimodal';
}

export function normalizeLanguageModelGroup(_value?: unknown): LanguageModelGroup {
  return 'language';
}

export function modelSupportsGenerationGroup(
  capability: ModelCapabilities | null | undefined,
  group: GenerationModelGroup,
): boolean {
  if (!capability) return false;
  return group === 'image'
    ? capability.textToImage || capability.imageToImage
    : capability.textToVideo === true || capability.imageToVideo === true || capability.keyframes === true;
}

