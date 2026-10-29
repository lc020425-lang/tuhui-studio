import type { CapabilityVerification, ModelCapabilities } from './aiProviders/types';
import { parseCapabilityVerification, unverifiedCapability } from './languageCapabilities';
import { prisma } from '../utils/prisma';
import {
  decryptSiteConfigSecret,
  LANGUAGE_MODEL_PROTOCOL_KEYS,
  MULTIMODAL_MODEL_KEYS,
  SUB2API_MODEL_SYNC_KEYS,
  TEXT_MODEL_KEYS,
  TEXT_LANGUAGE_MODEL_KEYS,
  VISION_LANGUAGE_MODEL_KEYS,
} from '../utils/siteConfigSecret';
import { decryptApiKey } from '../utils/apiKeyCrypto';
import { HttpError } from '../utils/httpError';
import {
  CustomLanguageApiProtocol,
  isCustomLanguageApiProtocol,
  isCustomProviderName,
  LANGUAGE_GROUP_CAPABILITY_KEY,
  parseCustomModelCapabilities,
} from './aiProviders';
import { LanguageModelGroup, normalizeLanguageModelGroup } from './modelGroups';
import { normalizeLanguageApiProtocol } from './languageClient';
import { LOGICAL_PROVIDER } from './logicalProvider';

export type LanguageModelKind = LanguageModelGroup | 'text' | 'multimodal';

export interface LanguageModelBinding {
  provider: string;
  providerLabel: string;
  model: string;
  apiKey: string;
  baseUrl: string;
  apiProtocol: CustomLanguageApiProtocol;
  /** Picker label override (logical text models show their display name). */
  displayLabel?: string;
  /** Logical text models: further channel routes in failover order. */
  fallbacks?: LanguageModelBinding[];
  /** Whether the model accepts image input (logical routes report their primary route). */
  multimodal?: boolean;
  capabilities?: ModelCapabilities;
  capabilityVerification?: CapabilityVerification;
}

export interface LanguageModelConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  models: string[];
  apiProtocol: CustomLanguageApiProtocol;
  bindings: Record<string, LanguageModelBinding>;
}

export interface ResolvedLanguageModel {
  multimodal?: boolean;
  capabilities?: ModelCapabilities;
  capabilityVerification?: CapabilityVerification;
  selection: string;
  provider: string;
  model: string;
  apiKey: string;
  baseUrl: string;
  apiProtocol: CustomLanguageApiProtocol;
  /** Present for logical selections; see requestLanguageChatWithFailover. */
  fallbacks?: LanguageModelBinding[];
}

const LEGACY_KEYS = {
  apiKey: 'doubao_api_key',
  model: 'doubao_model',
  baseUrl: 'doubao_base_url',
} as const;

export function canonicalLanguageModelId(model: string): string {
  return model.trim();
}

export function languageModelSelection(provider: string, model: string): string {
  return `${provider.trim()}::${model.trim()}`;
}

function parseModelList(value: string | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? [...new Set(parsed.filter((model): model is string => typeof model === 'string').map(model => model.trim()).filter(Boolean))]
      : [];
  } catch {
    return [];
  }
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map(value => value.trim()).filter(Boolean))];
}

function parseProtocolMap(value: string | undefined): Record<string, CustomLanguageApiProtocol> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).flatMap(([model, protocol]) => (
      model.trim() && isCustomLanguageApiProtocol(protocol) ? [[model.trim(), protocol]] : []
    )));
  } catch {
    return {};
  }
}

function languageModelsFromCapabilities(
  capabilities: ReturnType<typeof parseCustomModelCapabilities>,
  models: string[],
): string[] {
  const marked = models.filter(model => capabilities[model]?.text === true || capabilities[model]?.multimodal === true);
  if (marked.length > 0) return marked;
  const marker = capabilities[LANGUAGE_GROUP_CAPABILITY_KEY];
  return marker?.text === true || marker?.multimodal === true ? models : [];
}

function addBinding(
  bindings: Record<string, LanguageModelBinding>,
  selection: string,
  binding: LanguageModelBinding,
): void {
  if (!selection || bindings[selection] || !binding.model || !binding.apiKey || !binding.baseUrl) return;
  bindings[selection] = binding;
}

function bindingsFromApiConfigs(configs: Array<{
  provider: string;
  displayName: string | null;
  apiKey: string;
  baseUrl: string | null;
  models: string;
  capabilities: string | null;
  capabilityVerification?: string | null;
  apiProtocol: string | null;
  isActive: boolean;
}>): Record<string, LanguageModelBinding> {
  const bindings: Record<string, LanguageModelBinding> = {};
  for (const config of configs) {
    if (!config.isActive || !isCustomProviderName(config.provider) || !isCustomLanguageApiProtocol(config.apiProtocol)) continue;
    const apiKey = decryptApiKey(config.apiKey, config.provider);
    const baseUrl = (config.baseUrl || '').replace(/\/$/, '');
    const models = languageModelsFromCapabilities(parseCustomModelCapabilities(config.capabilities), parseModelList(config.models));
    const capabilities = parseCustomModelCapabilities(config.capabilities);
    for (const model of models) {
      addBinding(bindings, languageModelSelection(config.provider, model), {
        provider: config.provider,
        providerLabel: config.displayName || config.provider,
        model,
        apiKey,
        baseUrl,
        apiProtocol: config.apiProtocol,
        multimodal: (capabilities[model] ?? capabilities[LANGUAGE_GROUP_CAPABILITY_KEY])?.multimodal === true,
        capabilities: capabilities[model] ?? capabilities[LANGUAGE_GROUP_CAPABILITY_KEY],
        capabilityVerification: parseCapabilityVerification(config.capabilityVerification, models, config.apiProtocol)[model],
      });
    }
  }
  return bindings;
}

function decryptFirst(values: Record<string, string>, keys: readonly string[]): { value: string; key: string } {
  for (const key of keys) {
    if (!values[key]) continue;
    return { value: decryptSiteConfigSecret(values[key], key), key };
  }
  return { value: '', key: keys[0] || '' };
}

function parseSub2ApiBindings(values: Record<string, string>): Record<string, string> {
  const keys = SUB2API_MODEL_SYNC_KEYS;
  if (!values[keys.bindings]) return {};
  try {
    const parsed: unknown = JSON.parse(decryptSiteConfigSecret(values[keys.bindings], keys.bindings));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).flatMap(([model, apiKey]) => (
      model.trim() && model.length <= 128 && typeof apiKey === 'string' && apiKey ? [[model.trim(), apiKey]] : []
    )));
  } catch {
    return {};
  }
}

function legacyBindings(values: Record<string, string>): { bindings: Record<string, LanguageModelBinding>; preferred: string[] } {
  const bindings: Record<string, LanguageModelBinding> = {};
  const preferred: string[] = [];
  const defaultProtocol = normalizeLanguageApiProtocol(values[LANGUAGE_MODEL_PROTOCOL_KEYS.protocol]);
  const protocolMap = parseProtocolMap(values[LANGUAGE_MODEL_PROTOCOL_KEYS.protocols]);

  const textApi = decryptFirst(values, [TEXT_MODEL_KEYS.apiKey, TEXT_LANGUAGE_MODEL_KEYS.apiKey, LEGACY_KEYS.apiKey]).value;
  const textBase = (values[TEXT_MODEL_KEYS.baseUrl] || values[TEXT_LANGUAGE_MODEL_KEYS.baseUrl] || values[LEGACY_KEYS.baseUrl] || '').replace(/\/$/, '');
  const textDefault = values[TEXT_MODEL_KEYS.model] || values[TEXT_LANGUAGE_MODEL_KEYS.model] || values[LEGACY_KEYS.model] || '';
  const textModels = uniqueStrings([textDefault, ...parseModelList(values[TEXT_MODEL_KEYS.models])]);
  for (const model of textModels) {
    const selection = languageModelSelection('legacy-text', model);
    addBinding(bindings, selection, {
      provider: 'legacy-text', providerLabel: '原文本模型', model, apiKey: textApi, baseUrl: textBase,
      apiProtocol: protocolMap[model] || defaultProtocol,
    });
    if (model === textDefault) preferred.push(selection);
  }

  const visionApi = decryptFirst(values, [MULTIMODAL_MODEL_KEYS.apiKey, VISION_LANGUAGE_MODEL_KEYS.apiKey, LEGACY_KEYS.apiKey]).value;
  const visionBase = (values[MULTIMODAL_MODEL_KEYS.baseUrl] || values[VISION_LANGUAGE_MODEL_KEYS.baseUrl] || values[LEGACY_KEYS.baseUrl] || '').replace(/\/$/, '');
  const visionDefault = values[MULTIMODAL_MODEL_KEYS.model] || values[VISION_LANGUAGE_MODEL_KEYS.model] || '';
  const visionModels = uniqueStrings([visionDefault, ...parseModelList(values[MULTIMODAL_MODEL_KEYS.models])]);
  for (const model of visionModels) {
    const selection = languageModelSelection('legacy-multimodal', model);
    addBinding(bindings, selection, {
      provider: 'legacy-multimodal', providerLabel: '原多模态模型', model, apiKey: visionApi, baseUrl: visionBase, multimodal: true,
      apiProtocol: protocolMap[model] || defaultProtocol,
    });
    if (model === visionDefault) preferred.push(selection);
  }

  const sub2apiBaseUrl = (values[SUB2API_MODEL_SYNC_KEYS.baseUrl] || '').replace(/\/$/, '');
  for (const [model, apiKey] of Object.entries(parseSub2ApiBindings(values))) {
    const selection = languageModelSelection('legacy-sub2api', model);
    addBinding(bindings, selection, {
      provider: 'legacy-sub2api', providerLabel: 'Sub2API（旧配置）', model, apiKey,
      baseUrl: sub2apiBaseUrl ? `${sub2apiBaseUrl}/v1` : '',
      apiProtocol: protocolMap[model] || defaultProtocol,
    });
  }
  return { bindings, preferred };
}

function configFromBindings(
  bindings: Record<string, LanguageModelBinding>,
  preferred: string[],
  configuredDefault?: string,
): LanguageModelConfig {
  const models = Object.keys(bindings);
  if (models.length === 0) throw new HttpError(400, 'Configure a language model provider before generating');
  const model = configuredDefault && bindings[configuredDefault]
    ? configuredDefault
    : preferred.find(selection => bindings[selection]) || models[0];
  const binding = bindings[model];
  return {
    apiKey: binding.apiKey,
    baseUrl: binding.baseUrl,
    model,
    models,
    apiProtocol: binding.apiProtocol,
    bindings,
  };
}

export async function loadLanguageModelConfig(_kind?: LanguageModelKind): Promise<LanguageModelConfig> {
  normalizeLanguageModelGroup(_kind);
  const configKeys = [
    TEXT_MODEL_KEYS.apiKey, TEXT_MODEL_KEYS.model, TEXT_MODEL_KEYS.models, TEXT_MODEL_KEYS.baseUrl,
    MULTIMODAL_MODEL_KEYS.apiKey, MULTIMODAL_MODEL_KEYS.model, MULTIMODAL_MODEL_KEYS.models, MULTIMODAL_MODEL_KEYS.baseUrl,
    TEXT_LANGUAGE_MODEL_KEYS.apiKey, TEXT_LANGUAGE_MODEL_KEYS.model, TEXT_LANGUAGE_MODEL_KEYS.baseUrl,
    VISION_LANGUAGE_MODEL_KEYS.apiKey, VISION_LANGUAGE_MODEL_KEYS.model, VISION_LANGUAGE_MODEL_KEYS.baseUrl,
    LEGACY_KEYS.apiKey, LEGACY_KEYS.model, LEGACY_KEYS.baseUrl,
    LANGUAGE_MODEL_PROTOCOL_KEYS.protocol, LANGUAGE_MODEL_PROTOCOL_KEYS.protocols, LANGUAGE_MODEL_PROTOCOL_KEYS.defaultBinding,
    SUB2API_MODEL_SYNC_KEYS.baseUrl, SUB2API_MODEL_SYNC_KEYS.bindings,
  ];
  const [apiConfigs, configs] = await Promise.all([
    prisma.apiConfig.findMany({ where: { isActive: true }, orderBy: { createdAt: 'asc' } }),
    prisma.siteConfig.findMany({ where: { key: { in: configKeys } } }),
  ]);
  const values = Object.fromEntries(configs.map(config => [config.key, config.value]));
  const apiBindings = bindingsFromApiConfigs(apiConfigs);
  const legacy = legacyBindings(values);
  return configFromBindings(
    { ...legacy.bindings, ...apiBindings },
    legacy.preferred,
    values[LANGUAGE_MODEL_PROTOCOL_KEYS.defaultBinding],
  );
}

/** Picker label for a selection. */
export function languageModelLabel(binding: LanguageModelBinding): string {
  return binding.displayLabel || `${binding.providerLabel} / ${binding.model}`;
}

export function isLogicalLanguageBinding(binding: Pick<LanguageModelBinding, 'displayLabel'> | undefined, selection: string): boolean {
  return Boolean(binding) && selection.startsWith(`${LOGICAL_PROVIDER}::`);
}

export function selectLanguageModel(config: LanguageModelConfig, requestedModel?: string): string {
  const requested = (requestedModel || config.model).trim();
  if (config.bindings[requested]) return requested;
  const matches = Object.entries(config.bindings).filter(([, binding]) => binding.model === requested);
  if (matches.length === 1) return matches[0][0];
  if (matches.length > 1) throw new HttpError(400, 'Multiple providers expose this model; select a provider-specific model');
  throw new HttpError(400, 'The selected model is not enabled by the administrator');
}

export function resolveLanguageModel(config: LanguageModelConfig, requestedModel?: string): ResolvedLanguageModel {
  const selection = selectLanguageModel(config, requestedModel);
  const binding = config.bindings[selection];
  if (!binding?.apiKey || !binding.baseUrl) throw new HttpError(400, 'Configure a model API key and Base URL before generating');
  return {
    selection,
    provider: binding.provider,
    model: binding.model,
    apiKey: binding.apiKey,
    baseUrl: binding.baseUrl,
    apiProtocol: binding.apiProtocol,
    multimodal: binding.multimodal === true,
    capabilities: binding.capabilities,
    capabilityVerification: binding.capabilityVerification ?? unverifiedCapability(binding.apiProtocol),
    ...(binding.fallbacks?.length ? { fallbacks: binding.fallbacks } : {}),
  };
}
