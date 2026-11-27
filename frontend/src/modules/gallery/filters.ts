import { apiClient as api } from '../../core/http/client';
import type { GalleryQuery } from './api';

export interface GalleryModelOption {
  model: string;
  count: number;
}

export interface GalleryProviderOption {
  provider: string;
  providerLabel: string;
  count: number;
  models: GalleryModelOption[];
}

export interface GalleryFilterOptionsResponse {
  providers: GalleryProviderOption[];
}

export const getGalleryFilterOptions = (params?: GalleryQuery & { assetsOnly?: boolean }) =>
  api.get<GalleryFilterOptionsResponse>('/gallery/filters', { params }).then(r => r.data);
