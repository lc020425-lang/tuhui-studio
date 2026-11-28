import { apiClient as api } from '../../core/http/client';
import type { ImageModelPreset } from '../workspace/contracts';
import type { PublicProvider, ModelCapabilities, CapabilityVerification } from '../catalog/contracts';

export interface AdminProvider extends PublicProvider {
  apiKey: string;
  apiKeyConfigured: boolean;
  apiKeyHint: string;
  isActive: boolean;
  baseUrl?: string;
  apiProtocol?: CustomApiProtocol;
  proxyUrl?: string;
  proxyConfigured?: boolean;
  displayName: string;
  kind: 'built-in' | 'custom';
  imagePresets?: Record<string, ImageModelPreset>;
}

export type LanguageApiProtocol = 'openai-completions' | 'openai-messages' | 'openai-responses' | 'anthropic-messages' | 'google-gemini';
export type CustomApiProtocol = 'openai-images' | 'openai-chat' | 'gemini' | 'openai-video' | 'grok-video' | 'gemini-video' | 'agnes-video' | LanguageApiProtocol;

export interface AdminLanguageModelConfig {
  group: 'language' | 'text' | 'multimodal';
  apiKey: string;
  apiKeyConfigured: boolean;
  clearApiKey?: boolean;
  model: string;
  models: string[];
  baseUrl: string;
  apiProtocol: LanguageApiProtocol;
  protocols: Record<string, LanguageApiProtocol>;
}

export interface UpdateLanguageModelConfig {
  apiKey: string;
  clearApiKey?: boolean;
  model: string;
  models: string[];
  baseUrl: string;
  apiProtocol: LanguageApiProtocol;
  protocols: Record<string, LanguageApiProtocol>;
}

export const getAdminLanguageModel = (group: AdminLanguageModelConfig['group'] = 'language') =>
  api.get<AdminLanguageModelConfig>(`/config/admin/language/${group}`).then(r => r.data);

export const discoverAdminLanguageModels = (
  group: AdminLanguageModelConfig['group'],
  data: { apiKey: string; baseUrl: string; apiProtocol?: LanguageApiProtocol },
) => api.post<ProviderConnectionTestResult>(
  `/config/admin/language/${group}/models`,
  data,
).then(r => r.data);

export const updateAdminLanguageModel = (
  group: AdminLanguageModelConfig['group'],
  data: UpdateLanguageModelConfig,
) => api.put<{ success: true; group: AdminLanguageModelConfig['group'] }>(
  `/config/admin/language/${group}`,
  data,
).then(r => r.data);

export interface AdminLanguageProviderCatalog {
  providers: AdminProvider[];
  defaultModel: string;
  models: string[];
  labels: Record<string, string>;
}

export const getAdminLanguageProviders = () =>
  api.get<AdminLanguageProviderCatalog>('/config/admin/language-providers').then(r => r.data);

export const updateAdminLanguageDefault = (model: string) =>
  api.put<{ success: true; model: string }>('/config/admin/language-default', { model }).then(r => r.data);

export type Sub2ApiModelGroup = 'language' | 'text' | 'multimodal' | 'image' | 'video';

export interface Sub2ApiCatalogItem {
  id: string;
  keyName: string;
  model: string;
  suggestedGroup: Sub2ApiModelGroup;
}

export interface Sub2ApiSyncConfig {
  baseUrl: string;
  adminKey: string;
  adminKeyConfigured: boolean;
  userId: number;
  models: string[];
  catalog: Sub2ApiCatalogItem[];
}

export interface Sub2ApiSyncResult {
  success: true;
  models: string[];
  catalog: Sub2ApiCatalogItem[];
  activeKeyCount: number;
  failedKeyCount: number;
  warnings: string[];
}

export const getSub2ApiSyncConfig = () =>
  api.get<Sub2ApiSyncConfig>('/config/admin/sub2api').then(r => r.data);

export const syncSub2ApiModels = (data: { baseUrl: string; apiKey: string; userId: number }) =>
  api.post<Sub2ApiSyncResult>('/config/admin/sub2api/sync', data).then(r => r.data);

export interface ImportSub2ApiModelPayload {
  bindingId: string;
  maskEditing?: boolean;
  group: Sub2ApiModelGroup;
  apiProtocol: LanguageApiProtocol | 'openai-images' | 'openai-chat' | 'openai-video' | 'grok-video' | 'gemini-video' | 'agnes-video';
  textToImage?: boolean;
  imageToImage?: boolean;
  strength?: boolean;
  textToVideo?: boolean;
  imageToVideo?: boolean;
  keyframes?: boolean;
}

export const importSub2ApiModel = (data: ImportSub2ApiModelPayload) =>
  api.post<{ success: true; group: Sub2ApiModelGroup; model: string; provider: string }>(
    '/config/admin/sub2api/import', data,
  ).then(r => r.data);

export interface CustomProviderPayload {
  displayName: string;
  apiKey: string;
  clearApiKey?: boolean;
  isActive: boolean;
  models: string[];
  capabilities: Record<string, ModelCapabilities>;
  capabilityVerification?: Record<string, CapabilityVerification>;
  imagePresets?: Record<string, ImageModelPreset>;
  baseUrl: string;
  apiProtocol: CustomApiProtocol;
  proxyUrl?: string;
  clearProxyUrl?: boolean;
}

export const getAdminProviders = () =>
  api.get('/config/admin/all').then(r => r.data as AdminProvider[]);

export const upsertProvider = (provider: string, data: Record<string, unknown>) =>
  api.put(`/config/admin/${encodeURIComponent(provider)}`, data).then(r => r.data);

export interface ProviderConnectionTestResult {
  success: true;
  models: string[];
}

export const testProviderConnection = (provider: string, data: {
  apiKey: string;
  baseUrl?: string;
  proxyUrl?: string;
  clearProxyUrl?: boolean;
}) =>
  api.post<ProviderConnectionTestResult>(`/config/admin/${encodeURIComponent(provider)}/test`, data).then(r => r.data);

export const deleteProvider = (provider: string) =>
  api.delete(`/config/admin/${encodeURIComponent(provider)}`).then(r => r.data);

export const createCustomProvider = (data: CustomProviderPayload) =>
  api.post<{ success: true; provider: string; isActive: boolean }>('/config/admin/custom', data).then(r => r.data);

export const updateCustomProvider = (provider: string, data: CustomProviderPayload) =>
  api.put(`/config/admin/custom/${encodeURIComponent(provider)}`, data).then(r => r.data);

export const testCustomProviderConnection = (provider: string, data: {
  apiKey: string;
  baseUrl?: string;
  apiProtocol: CustomApiProtocol;
  proxyUrl?: string;
  clearProxyUrl?: boolean;
}) =>
  api.post<ProviderConnectionTestResult>(`/config/admin/custom/${encodeURIComponent(provider)}/test`, data).then(r => r.data);

export const verifyProviderWebSearch = (provider: string, model: string) =>
  api.post<{ success: true; model: string; verification: CapabilityVerification }>(
    `/config/admin/custom/${encodeURIComponent(provider)}/verify-web-search`, { model }, { timeout: 100_000 }).then(r => r.data);

export const testNewCustomProviderConnection = (data: {
  apiKey: string;
  baseUrl?: string;
  apiProtocol: CustomApiProtocol;
  proxyUrl?: string;
}) =>
  api.post<ProviderConnectionTestResult>('/config/admin/custom/connection-test', data).then(r => r.data);

export const deleteCustomProvider = (provider: string) =>
  api.delete(`/config/admin/custom/${encodeURIComponent(provider)}`).then(r => r.data);
