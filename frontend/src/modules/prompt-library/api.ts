import { apiClient as api } from '../../core/http/client';

export interface PromptLibrarySourceConfig {
  id: string;
  name: string;
  url: string;
  homepage: string;
  enabled: boolean;
  custom?: boolean;
}

export interface PromptLibraryFetchProxyConfig {
  enabled: boolean;
  prefix: string;
}

export interface PromptLibrarySourceStatus {
  id: string;
  name: string;
  homepage: string;
  count: number;
  lastSuccessAt: string;
  lastError: string;
  stale: boolean;
}

export const getAdminPromptLibrarySources = () =>
  api.get<{
    sources: PromptLibrarySourceConfig[];
    defaults: PromptLibrarySourceConfig[];
    fetchProxy: PromptLibraryFetchProxyConfig;
    fetchProxyDefault: PromptLibraryFetchProxyConfig;
  }>('/prompt-library/admin/sources').then(r => r.data);

export const updateAdminPromptLibrarySources = (sources: PromptLibrarySourceConfig[]) =>
  api.put<{ success: true; sources: PromptLibrarySourceConfig[]; fetchProxy: PromptLibraryFetchProxyConfig }>('/prompt-library/admin/sources', { sources }).then(r => r.data);

export const updateAdminPromptLibraryFetchProxy = (fetchProxy: PromptLibraryFetchProxyConfig) =>
  api.put<{ success: true; fetchProxy: PromptLibraryFetchProxyConfig }>('/prompt-library/admin/fetch-proxy', fetchProxy).then(r => r.data);

export const refreshAdminPromptLibrary = () =>
  api.post<{ success: true; sources: PromptLibrarySourceStatus[]; total: number; partial: boolean }>('/prompt-library/admin/refresh').then(r => r.data);

export interface PromptLibraryItem {
  id: string;
  sourceId: string;
  category: string;
  title: string;
  prompt: string;
  description: string;
  coverUrl: string;
  referenceImageUrls: string[];
  tags: string[];
  author: string;
  sourceUrl: string;
  createdAt: string;
  imageMode?: string;
  imageModel?: string;
  imageSize?: string;
  imageCount?: number;
}


export interface PromptLibraryResponse {
  items: PromptLibraryItem[];
  total: number;
  page: number;
  pageSize: number;
  tags: string[];
  sources: PromptLibrarySourceStatus[];
  partial: boolean;
}

export interface PromptLibraryQuery {
  keyword?: string;
  source?: string;
  tags?: string[];
  page?: number;
  pageSize?: number;
}

function promptLibraryParams(query: PromptLibraryQuery) {
  return {
    keyword: query.keyword?.trim() || undefined,
    source: query.source || undefined,
    tags: query.tags?.length ? query.tags.join(',') : undefined,
    page: query.page || 1,
    pageSize: query.pageSize || 20,
  };
}

export const getPromptLibrary = (query: PromptLibraryQuery = {}) =>
  api.get<PromptLibraryResponse>('/prompt-library', {
    params: promptLibraryParams(query),
    timeout: 30_000,
  }).then(r => r.data);

export const refreshPromptLibrary = (query: PromptLibraryQuery = {}) =>
  api.post<PromptLibraryResponse>('/prompt-library/refresh', undefined, {
    params: promptLibraryParams(query),
    timeout: 90_000,
  }).then(r => r.data);
