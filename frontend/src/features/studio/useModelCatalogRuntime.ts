import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  getImageModelProviders,
  getPublicSiteConfig,
  IMAGE_ASPECT_RATIOS,
  isOpenAIImageModel,
  type ImageAspectRatio,
  type PublicProvider,
} from '../../api';
import { subscribeProviderCatalogUpdates } from '../../providerCatalogEvents';

export interface UseModelCatalogRuntimeOptions {
  currentProvider: string;
  currentModel: string;
  mode: 'txt2img' | 'img2img';
  onSelectModel: (provider: string, model: string) => void;
  onSyncSiteConfig?: (site: Record<string, string>) => void;
}

export interface ModelCatalogRuntime {
  providers: PublicProvider[];
  loading: boolean;
  error: string;
  selectedProvider: PublicProvider | undefined;
  availableModels: string[];
  modelAvailable: boolean;
  availableRatios: ReadonlyArray<ImageAspectRatio>;
  supportsImg2Img: (provider: PublicProvider, model: string) => boolean;
  supportsMultiReference: (provider: PublicProvider | undefined, model: string) => boolean;
  supportsNativeMask: (provider: PublicProvider | undefined, model: string) => boolean;
  reload: () => void;
}

function modelSupportsImg2Img(provider: PublicProvider, model: string): boolean {
  return provider.capabilities?.[model]?.imageToImage === true;
}

function modelSupportsMode(provider: PublicProvider, model: string, mode: 'txt2img' | 'img2img'): boolean {
  const cap = provider.capabilities?.[model];
  if (mode === 'img2img') return cap?.imageToImage === true;
  return cap ? cap.textToImage === true : true;
}

/**
 * Shared Studio model catalog composable inspired by chatgpt2api's `useModelCatalog`.
 * Centralizes provider/model fetching, site default resolution, live catalog updates,
 * and capability queries across ConversationImagePage, ProductImagePage, and MaskEditPage.
 */
export function useModelCatalogRuntime({
  currentProvider,
  currentModel,
  mode,
  onSelectModel,
  onSyncSiteConfig,
}: UseModelCatalogRuntimeOptions): ModelCatalogRuntime {
  const [providers, setProviders] = useState<PublicProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const latestRef = useRef({ currentProvider, currentModel, onSelectModel, onSyncSiteConfig });
  useLayoutEffect(() => {
    latestRef.current = { currentProvider, currentModel, onSelectModel, onSyncSiteConfig };
  }, [currentProvider, currentModel, onSelectModel, onSyncSiteConfig]);

  useEffect(() => subscribeProviderCatalogUpdates(() => {
    setLoading(true);
    setError('');
    setRevision(v => v + 1);
  }), []);

  useEffect(() => {
    let active = true;
    Promise.all([getImageModelProviders(), getPublicSiteConfig().catch(() => ({} as Record<string, string>))])
      .then(([list, site]) => {
        if (!active) return;
        const latest = latestRef.current;
        setProviders(list);
        setError('');
        latest.onSyncSiteConfig?.(site);

        const defaultProviderName = site.default_provider || '';
        const defaultModelName = site.default_model || '';
        const currentProvObj = list.find(p => p.provider === latest.currentProvider);
        const currentValid = Boolean(
          currentProvObj
          && currentProvObj.models.includes(latest.currentModel)
          && modelSupportsMode(currentProvObj, latest.currentModel, mode),
        );

        if (!currentValid) {
          const defProvObj = list.find(p => p.provider === defaultProviderName);
          if (
            defProvObj
            && defProvObj.models.includes(defaultModelName)
            && modelSupportsMode(defProvObj, defaultModelName, mode)
          ) {
            latest.onSelectModel(defProvObj.provider, defaultModelName);
          } else {
            const fallbackProv = list.find(p => p.models.some(m => modelSupportsMode(p, m, mode)));
            const fallbackModel = fallbackProv?.models.find(m => modelSupportsMode(fallbackProv, m, mode));
            if (fallbackProv && fallbackModel) {
              latest.onSelectModel(fallbackProv.provider, fallbackModel);
            }
          }
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : '模型目录加载失败');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [revision, mode]);

  const selectedProvider = useMemo(
    () => providers.find(p => p.provider === currentProvider),
    [providers, currentProvider],
  );

  const availableModels = useMemo(() => {
    if (!selectedProvider) return [];
    return selectedProvider.models.filter(m => modelSupportsMode(selectedProvider, m, mode));
  }, [selectedProvider, mode]);

  const modelAvailable = Boolean(selectedProvider && availableModels.includes(currentModel));

  const availableRatios = useMemo<ReadonlyArray<ImageAspectRatio>>(() => {
    const configured = selectedProvider?.aspectRatios?.[currentModel];
    return configured?.length ? configured : IMAGE_ASPECT_RATIOS;
  }, [selectedProvider, currentModel]);

  const supportsMultiReference = useCallback(
    (provider: PublicProvider | undefined, model: string): boolean => {
      if (!provider || !modelSupportsImg2Img(provider, model)) return false;
      return provider.provider.startsWith('custom-')
        || provider.provider === 'gemini'
        || provider.provider === 'openai'
        || isOpenAIImageModel(model);
    },
    [],
  );

  const supportsNativeMask = useCallback(
    (provider: PublicProvider | undefined, model: string): boolean => {
      if (!provider) return false;
      return provider.capabilities?.[model]?.maskEditing === true;
    },
    [],
  );

  const reload = useCallback(() => {
    setLoading(true);
    setError('');
    setRevision(v => v + 1);
  }, []);

  return {
    providers,
    loading,
    error,
    selectedProvider,
    availableModels,
    modelAvailable,
    availableRatios,
    supportsImg2Img: modelSupportsImg2Img,
    supportsMultiReference,
    supportsNativeMask,
    reload,
  };
}
