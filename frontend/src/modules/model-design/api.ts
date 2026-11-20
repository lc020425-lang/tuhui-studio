import { apiClient as api } from '../../core/http/client';
import type {
  CostumeCatalogItem,
  ExternalLibraryMode,
  FacetOption,
  ModelAssetItem,
  ModelAssetKind,
  ModelAssetScope,
  ModelDesignStatus,
  PortraitCatalogItem,
  PoseCatalogGroup,
  PoseCatalogItem,
} from './types';

export interface PoseCatalogResponse {
  grouped: boolean;
  items: PoseCatalogGroup[] | PoseCatalogItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  externalMode: ExternalLibraryMode;
  externalError: string;
  facets: {
    systems: FacetOption[];
    categories: FacetOption[];
    angles: FacetOption[];
  };
}

export interface CostumeCatalogResponse {
  items: CostumeCatalogItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  externalMode: ExternalLibraryMode;
  externalError: string;
  facets: {
    primaryCategories: FacetOption[];
    catalogSources: FacetOption[];
    categories: FacetOption[];
    tags: FacetOption[];
  };
}

export interface PortraitCatalogResponse {
  items: PortraitCatalogItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  externalMode: ExternalLibraryMode;
  externalError: string;
  facets: {
    zones: FacetOption[];
    hairLengths: FacetOption[];
    hairstyles: FacetOption[];
  };
}

export interface ProductCatalogResponse {
  items: ModelAssetItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  facets: {
    categories: FacetOption[];
  };
}

export const getModelDesignStatus = () =>
  api.get<ModelDesignStatus>('/model-design/status').then(r => r.data);

export const refreshModelDesignLibraryCache = () =>
  api.post<ModelDesignStatus>('/model-design/refresh-cache').then(r => r.data);

export const fetchPoseCatalog = (params: {
  source?: 'all' | 'team' | 'external';
  q?: string;
  category?: string;
  subCategory?: string;
  angle?: string;
  sfw?: boolean;
  grouped?: boolean;
  page?: number;
  pageSize?: number;
}) => api.get<PoseCatalogResponse>('/model-design/catalog/poses', { params }).then(r => r.data);

export const fetchCostumeCatalog = (params: {
  source?: 'all' | 'team' | 'external';
  q?: string;
  primaryCategory?: string;
  catalogSource?: string;
  category?: string;
  tag?: string;
  sfw?: boolean;
  page?: number;
  pageSize?: number;
}) => api.get<CostumeCatalogResponse>('/model-design/catalog/costumes', { params }).then(r => r.data);

export const fetchPortraitCatalog = (params: {
  source?: 'all' | 'team' | 'external';
  q?: string;
  category?: string;
  subCategory?: string;
  tag?: string;
  featured?: boolean;
  popular?: boolean;
  sfw?: boolean;
  page?: number;
  pageSize?: number;
}) => api.get<PortraitCatalogResponse>('/model-design/catalog/portraits', { params }).then(r => r.data);

export const listModelAssets = (params?: {
  kind?: ModelAssetKind;
  q?: string;
  category?: string;
  scope?: 'all' | 'mine' | 'team';
  sfw?: boolean;
}) => api.get<{ items: ModelAssetItem[]; total: number }>('/model-design/assets', { params }).then(r => r.data);

export const createModelAsset = (payload: {
  kind: ModelAssetKind;
  name: string;
  category?: string;
  subCategory?: string;
  tags?: string[];
  promptHint?: string;
  image?: string;
  depthImage?: string;
  fromGenerationId?: string;
  scope?: ModelAssetScope;
  isNsfw?: boolean;
}) => api.post<ModelAssetItem>('/model-design/assets', payload, { timeout: 60_000 }).then(r => r.data);

export const updateModelAsset = (
  id: string,
  patch: Partial<{
    name: string;
    category: string;
    subCategory: string;
    tags: string[];
    promptHint: string;
    scope: ModelAssetScope;
    isNsfw: boolean;
  }>,
) => api.patch<ModelAssetItem>(`/model-design/assets/${encodeURIComponent(id)}`, patch).then(r => r.data);

export const deleteModelAsset = (id: string) =>
  api.delete<{ deleted: boolean }>(`/model-design/assets/${encodeURIComponent(id)}`).then(r => r.data);

export const stageModelReference = (payload: {
  source: 'asset' | 'external';
  assetId?: string;
  variant?: 'original' | 'depth';
  externalRef?: string;
}) => api.post<{ id: string }>('/model-design/stage-reference', payload, { timeout: 30_000 }).then(r => r.data);
