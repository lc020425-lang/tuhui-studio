import type { ImageAspectRatio, ImageOutputResolution, ImageQualityToken } from '../workspace/contracts';

export interface ModelCapabilities {
  textToImage: boolean;
  imageToImage: boolean;
  strength: boolean;
  textToVideo?: boolean;
  imageToVideo?: boolean;
  keyframes?: boolean;
  text?: boolean;
  multimodal?: boolean;
  maskEditing?: boolean;
  mask?: boolean;
  streaming?: boolean;
  structuredOutput?: boolean;
  nativeWebSearch?: boolean;
  maxToolCalls?: number | null;
}
export interface CapabilityVerification {
  status: 'verified' | 'unsupported' | 'unverified';
  verifiedAt: string | null;
  checkedActions: string[];
  protocol: string;
  errorCode: string | null;
}

export interface PublicProvider {
  provider: string;
  label?: string;
  apiProtocol?: string;
  models: string[];
  /** Display names; set for 推荐模型 (logical models) whose ids are routing slugs. */
  modelLabels?: Record<string, string>;
  modelDescriptions?: Record<string, string>;
  capabilities?: Record<string, ModelCapabilities>;
  capabilityVerification?: Record<string, CapabilityVerification>;
  aspectRatios?: Record<string, ImageAspectRatio[]>;
  imageOptions?: Record<string, { resolutions: ImageOutputResolution[]; qualities: ImageQualityToken[] }>;
  gifModels?: string[];
  maxBatchCount?: number;
  maxReferenceImages?: number;
  supportsNativeOpenAIParams?: boolean;
}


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
    gifModels?: string[];
    highResolutionImageModels: string[];
    multiReferenceModels: string[];
    nativeMaskModels: string[];
  };
  models: CatalogModelEntryView[];
}
