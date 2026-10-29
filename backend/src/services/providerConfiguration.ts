import { decryptApiKey, decryptProxyUrl, maskApiKey } from '../utils/apiKeyCrypto';
import { getProvider, isCustomProviderName, isSupportedProvider, normalizeCustomApiProtocol, parseCustomModelCapabilities } from './aiProviders';
import { configuredVerification, parseCapabilityVerification, unverifiedCapability } from './languageCapabilities';
import type { ModelCapabilities } from './aiProviders/types';
import { requestFingerprint } from './requestFingerprint';

export const BUILT_IN_LABELS: Record<string, string> = {
  aicat: 'AICAT 988665',
  doubao: '豆包 Seedream',
  openai: 'OpenAI',
  gemini: 'Gemini',
  grok: 'Grok (xAI)',
};

export function parseProviderModels(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every(model => typeof model === 'string') ? parsed : [];
  } catch { return []; }
}

export function verificationForSave(input: { existing?: { apiProtocol?: string | null; capabilities?: string | null; capabilityVerification?: string | null; baseUrl?: string | null } | null; models: string[]; protocol: string; capabilities: Record<string, ModelCapabilities>; baseUrl: string | null; credentialChanged: boolean; submitted: unknown }) {
  const { existing, models, protocol, capabilities, baseUrl, credentialChanged, submitted } = input;
  const prior = parseCapabilityVerification(existing?.capabilityVerification, models, protocol);
  const requested = submitted === undefined ? prior : configuredVerification(submitted, models, protocol);
  const previousCapabilities = parseCustomModelCapabilities(existing?.capabilities);
  const nextCapabilities = parseCustomModelCapabilities(JSON.stringify(capabilities));
  return Object.fromEntries(models.map(model => {
    const changed = !existing || credentialChanged || existing.apiProtocol !== protocol || existing.baseUrl !== baseUrl || requestFingerprint(previousCapabilities[model] || null) !== requestFingerprint(nextCapabilities[model] || null);
    // 连接/能力变更使旧证据失效；新配置须先保存，再显式记录人工验证。
    return [model, changed ? unverifiedCapability(protocol) : requested[model]];
  }));
}

export interface ProviderConfigurationRecord {
  provider: string;
  displayName: string | null;
  apiKey: string;
  isActive: boolean;
  models: string;
  capabilities: string | null;
  baseUrl: string | null;
  apiProtocol?: string | null;
  proxyUrl?: string | null;
  capabilityVerification?: string | null;
  id?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

/** 管理端序列化仅返回凭据提示，不把加密值或明文放入浏览器状态。 */
export function serialiseProvider(config: ProviderConfigurationRecord) {
  const models = parseProviderModels(config.models);
  const custom = isCustomProviderName(config.provider);
  const capabilities = custom ? parseCustomModelCapabilities(config.capabilities)
    : isSupportedProvider(config.provider) ? Object.fromEntries(models.flatMap(model => {
      const capability = getProvider(config.provider).getModelCapabilities(model);
      return capability ? [[model, capability]] : [];
    })) : {};
  const { apiKey: encryptedKey, proxyUrl, apiProtocol, capabilityVerification, ...safeConfig } = config;
  const apiKey = decryptApiKey(encryptedKey, config.provider);
  return {
    ...safeConfig,
    apiKey: '',
    apiKeyConfigured: Boolean(apiKey),
    apiKeyHint: apiKey ? maskApiKey(apiKey) : '',
    proxyUrl: '',
    proxyConfigured: (config.provider === 'gemini' || custom) && Boolean(decryptProxyUrl(proxyUrl || '', config.provider)),
    models,
    capabilities,
    capabilityVerification: parseCapabilityVerification(capabilityVerification, models, apiProtocol || 'openai-messages'),
    kind: custom ? 'custom' as const : 'built-in' as const,
    displayName: custom ? config.displayName || config.provider : BUILT_IN_LABELS[config.provider] || config.provider,
    ...(custom ? { apiProtocol: normalizeCustomApiProtocol(apiProtocol) } : {}),
  };
}
