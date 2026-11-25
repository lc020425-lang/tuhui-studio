import { verificationForSave } from '../../services/providerConfiguration';
import { prisma } from '../../utils/prisma';
import { decryptApiKey, decryptProxyUrl, encryptApiKey, encryptProxyUrl, maskApiKey } from '../../utils/apiKeyCrypto';
import { HttpError } from '../../utils/httpError';
import { redactLogValue } from '../../utils/logger';
import { CustomOpenAICompatibleProvider, isCustomImageApiProtocol, isCustomLanguageApiProtocol, isCustomProviderName, isCustomVideoApiProtocol, normalizeCustomApiProtocol, normalizeProviderName, resolveProviderApiKey } from '../../services/aiProviders';
import { ModelCapabilities } from '../../services/aiProviders/types';
import { LANGUAGE_MODEL_PROTOCOL_KEYS } from '../../utils/siteConfigSecret';
import { imageModelPresetsKey, saveImageModelPresets } from '../../services/imageModelPresets';

export function normaliseBaseUrl(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().replace(/\/+$/, '') : null;
}

export function urlOriginOrNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

export function sanitizeConnectionTestError(error: unknown): string {
  const detail = error instanceof Error ? error.message : 'Unknown provider error';
  return String(redactLogValue(detail))
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

export function normaliseProxyUrl(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function configuredCustomCapabilities(value: unknown, models: string[], apiProtocol: string): Record<string, ModelCapabilities> {
  const input = value as Record<string, ModelCapabilities>;
  const capabilities: Record<string, ModelCapabilities> = {};
  for (const model of models) {
    const capability = input[model];
    if (!capability) throw new HttpError(400, `Model ${model} must have capabilities configured`);
    const textToVideo = capability.textToVideo === true;
    const imageToVideo = capability.imageToVideo === true;
    const keyframes = capability.keyframes === true;
    const text = capability.text === true;
    const multimodal = capability.multimodal === true;
    if (!capability.textToImage && !capability.imageToImage && !textToVideo && !imageToVideo && !keyframes && !text && !multimodal) {
      throw new HttpError(400, `Model ${model} must have at least one language or generation capability`);
    }
    if (capability.maskEditing === true && (!capability.imageToImage || apiProtocol !== 'openai-images')) {
      throw new HttpError(400, `模型 ${model} 的蒙版能力需要同时开启图生图并使用 OpenAI Images 协议`);
    }
    if (capability.strength && !capability.imageToImage) {
      throw new HttpError(400, `Model ${model} cannot support strength without image-to-image`);
    }
    if (keyframes && !imageToVideo) {
      throw new HttpError(400, `Model ${model} cannot support keyframes without image-to-video`);
    }
    capabilities[model] = {
      textToImage: capability.textToImage,
      imageToImage: capability.imageToImage,
      strength: capability.strength,
      ...(capability.maskEditing === undefined ? {} : { maskEditing: capability.maskEditing }),
      textToVideo,
      imageToVideo,
      keyframes,
      ...(text ? { text: true } : {}),
      ...(multimodal ? { multimodal: true } : {}),
      ...(typeof capability.mask === 'boolean' ? { mask: capability.mask } : {}),
      ...(typeof capability.streaming === 'boolean' ? { streaming: capability.streaming } : {}),
      ...(typeof capability.structuredOutput === 'boolean' ? { structuredOutput: capability.structuredOutput } : {}),
      ...(typeof capability.nativeWebSearch === 'boolean' ? { nativeWebSearch: capability.nativeWebSearch } : {}),
      ...(capability.maxToolCalls === undefined ? {} : { maxToolCalls: capability.maxToolCalls }),
    };
  }
  return capabilities;
}

export function storedOrSubmittedApiKey(
  existing: { apiKey: string } | null,
  provider: string,
  submittedApiKey: string,
  clearApiKey = false,
): { apiKey: string; encryptedApiKey: string; reusedStored: boolean } {
  const currentPlaintext = existing ? decryptApiKey(existing.apiKey, provider) : '';
  const keepExisting = !clearApiKey && Boolean(existing) && (submittedApiKey === '' || submittedApiKey === maskApiKey(currentPlaintext));
  const apiKey = clearApiKey ? '' : keepExisting ? currentPlaintext : submittedApiKey;
  return {
    apiKey,
    encryptedApiKey: keepExisting ? existing!.apiKey : encryptApiKey(apiKey, provider),
    reusedStored: keepExisting && Boolean(currentPlaintext),
  };
}

export function resolvedProviderProxy(
  existing: { proxyUrl?: string | null } | null,
  provider: string,
  submittedProxyUrl: unknown,
  clearProxyUrl: unknown,
): { plaintext: string; encrypted: string | null } {
  const submitted = normaliseProxyUrl(submittedProxyUrl);
  const clear = clearProxyUrl === true;
  const proxyFieldsSubmitted = submittedProxyUrl !== undefined || clearProxyUrl !== undefined;

  if (provider !== 'gemini' && !isCustomProviderName(provider)) {
    if (proxyFieldsSubmitted) throw new HttpError(400, 'HTTP/SOCKS proxy configuration is supported for Gemini and custom providers only');
    return { plaintext: '', encrypted: null };
  }
  if (clear && submitted) {
    throw new HttpError(400, 'proxyUrl must be empty when clearProxyUrl is true');
  }

  const current = existing?.proxyUrl ? decryptProxyUrl(existing.proxyUrl, provider) : '';
  if (clear) return { plaintext: '', encrypted: null };
  if (!submitted) return { plaintext: current, encrypted: existing?.proxyUrl || null };
  return { plaintext: submitted, encrypted: encryptProxyUrl(submitted, provider) };
}

export async function listCustomProviderModels(
  apiKey: string,
  baseUrl: string | null,
  apiProtocol = normalizeCustomApiProtocol(undefined),
  proxyUrl?: string | null,
): Promise<string[]> {
  if (!apiKey || !baseUrl) {
    throw new HttpError(400, 'An API key and Base URL are required to test the provider connection');
  }
  try {
    return await new CustomOpenAICompatibleProvider({}, apiProtocol).listModels({
      apiKey,
      baseUrl,
      ...(proxyUrl ? { proxyUrl } : {}),
    });
  } catch (error) {
    throw new HttpError(502, `Connection test failed: ${sanitizeConnectionTestError(error)}`);
  }
}

export async function deleteProviderConfig(provider: string): Promise<void> {
  await prisma.$transaction(async transaction => {
    const defaultProvider = await transaction.siteConfig.findUnique({
      where: { key: 'default_provider' },
      select: { value: true },
    });

    await transaction.apiConfig.delete({ where: { provider } });
    await transaction.siteConfig.deleteMany({ where: { key: imageModelPresetsKey(provider) } });
    const languageDefault = await transaction.siteConfig.findUnique({
      where: { key: LANGUAGE_MODEL_PROTOCOL_KEYS.defaultBinding },
      select: { value: true },
    });
    if (languageDefault?.value.startsWith(`${provider}::`)) {
      await transaction.siteConfig.upsert({
        where: { key: LANGUAGE_MODEL_PROTOCOL_KEYS.defaultBinding },
        update: { value: '' },
        create: { key: LANGUAGE_MODEL_PROTOCOL_KEYS.defaultBinding, value: '' },
      });
    }

    if (normalizeProviderName(defaultProvider?.value || '') !== provider) return;

    await transaction.siteConfig.upsert({
      where: { key: 'default_provider' },
      update: { value: '' },
      create: { key: 'default_provider', value: '' },
    });
    await transaction.siteConfig.upsert({
      where: { key: 'default_model' },
      update: { value: '' },
      create: { key: 'default_model', value: '' },
    });
  });
}

async function saveCustomProvider(
  provider: string,
  existing: { apiKey: string; apiProtocol?: string | null; proxyUrl?: string | null; baseUrl?: string | null; capabilities?: string | null; capabilityVerification?: string | null } | null,
  bodyValue: Record<string, unknown>,
) {
  const displayName = typeof bodyValue.displayName === 'string' ? bodyValue.displayName.trim() : '';
  const submittedApiKey = bodyValue.apiKey as string;
  const isActive = bodyValue.isActive as boolean;
  const models = [...new Set((bodyValue.models as string[]).map(model => model.trim()))];
  const baseUrl = normaliseBaseUrl(bodyValue.baseUrl);
  const apiProtocol = bodyValue.apiProtocol === undefined
    ? normalizeCustomApiProtocol(existing?.apiProtocol)
    : normalizeCustomApiProtocol(bodyValue.apiProtocol);
  const capabilities = configuredCustomCapabilities(bodyValue.capabilities, models, apiProtocol);
  const { apiKey, encryptedApiKey } = storedOrSubmittedApiKey(existing, provider, submittedApiKey, bodyValue.clearApiKey === true);
  const proxy = resolvedProviderProxy(existing, provider, bodyValue.proxyUrl, bodyValue.clearProxyUrl);
  const hasImageModels = Object.values(capabilities)
    .some(capability => capability.textToImage || capability.imageToImage);
  const hasVideoModels = Object.values(capabilities)
    .some(capability => capability.textToVideo || capability.imageToVideo || capability.keyframes);
  const hasLanguageModels = Object.values(capabilities)
    .some(capability => capability.text === true || capability.multimodal === true);
  if (!displayName) throw new HttpError(400, 'A custom provider display name is required');
  if (isActive && !baseUrl) throw new HttpError(400, 'An active custom provider requires a Base URL');
  if (isActive && !apiKey.trim()) throw new HttpError(400, 'An active custom provider requires an API key');
  if (isActive && models.length === 0) throw new HttpError(400, 'An active custom provider requires at least one model');
  if (hasImageModels && !isCustomImageApiProtocol(apiProtocol)) {
    throw new HttpError(400, `API protocol ${apiProtocol} does not support image model capabilities`);
  }
  if (hasVideoModels && !isCustomVideoApiProtocol(apiProtocol)) {
    throw new HttpError(400, `API protocol ${apiProtocol} does not support video model capabilities`);
  }
  if (hasLanguageModels && !isCustomLanguageApiProtocol(apiProtocol)) {
    throw new HttpError(400, `API protocol ${apiProtocol} does not support language model capabilities`);
  }
  if (hasLanguageModels && (hasImageModels || hasVideoModels)) {
    throw new HttpError(400, 'Language providers must be configured separately from image and video providers');
  }

  const data = {
    displayName,
    apiKey: encryptedApiKey,
    isActive,
    models: JSON.stringify(models),
    capabilities: JSON.stringify(capabilities),
    capabilityVerification: JSON.stringify(verificationForSave({ existing, models, protocol: apiProtocol, capabilities, baseUrl, credentialChanged: bodyValue.clearApiKey === true || Boolean(submittedApiKey && submittedApiKey !== maskApiKey(existing ? decryptApiKey(existing.apiKey, provider) : '')) || proxy.encrypted !== (existing?.proxyUrl || null), submitted: bodyValue.capabilityVerification })),
    baseUrl,
    apiProtocol,
    proxyUrl: proxy.encrypted,
  };
  return { data, isActive, models };
}

export async function saveBuiltInProvider(provider: string, input: Record<string, unknown>) {
  const {
    apiKey: submittedApiKey,
    clearApiKey,
    isActive,
    baseUrl,
    proxyUrl,
    clearProxyUrl,
  } = input as {
    apiKey: string;
    clearApiKey?: boolean;
    isActive: boolean;
    baseUrl?: string | null;
    proxyUrl?: string | null;
    clearProxyUrl?: boolean;
  };
  const models = [...new Set((input.models as string[]).map(model => model.trim()))];
  const existing = await prisma.apiConfig.findUnique({ where: { provider } });
  const { apiKey: configuredApiKey, encryptedApiKey } = storedOrSubmittedApiKey(existing, provider, submittedApiKey, clearApiKey);
  const apiKey = resolveProviderApiKey(provider, configuredApiKey);
  const proxy = resolvedProviderProxy(existing, provider, proxyUrl, clearProxyUrl);
  if (isActive && (!apiKey || models.length === 0)) {
    throw new HttpError(400, 'An active provider requires an API key and at least one model');
  }
  if (provider === 'gemini' && isActive && !proxy.plaintext) {
    throw new HttpError(400, 'An active Gemini provider requires an HTTP proxy configuration');
  }
  const config = await prisma.$transaction(async transaction => {
    const saved = await transaction.apiConfig.upsert({
      where: { provider },
      update: {
        apiKey: encryptedApiKey,
        isActive,
        models: JSON.stringify(models),
        baseUrl: normaliseBaseUrl(baseUrl),
        proxyUrl: proxy.encrypted,
      },
      create: {
        provider,
        apiKey: encryptedApiKey,
        isActive,
        models: JSON.stringify(models),
        baseUrl: normaliseBaseUrl(baseUrl),
        proxyUrl: proxy.encrypted,
      },
    });
    await saveImageModelPresets(transaction, provider, models, input.imagePresets);
    return saved;
  });
  return { provider: config.provider, isActive: config.isActive };
}

/** Keep provider credentials, capabilities, verification and presets in one transaction. */
export async function createCustomProvider(provider: string, input: Record<string, unknown>) {
  const { data, isActive, models } = await saveCustomProvider(provider, null, input);
  await prisma.$transaction(async transaction => {
    await transaction.apiConfig.create({ data: { provider, ...data } });
    await saveImageModelPresets(transaction, provider, models, input.imagePresets);
  });
  return { provider, isActive };
}

export async function updateCustomProvider(provider: string, input: Record<string, unknown>) {
  const existing = await prisma.apiConfig.findUnique({ where: { provider } });
  if (!existing) throw new HttpError(404, `Provider ${provider} not found`);
  const { data, isActive, models } = await saveCustomProvider(provider, existing, input);
  await prisma.$transaction(async transaction => {
    await transaction.apiConfig.update({ where: { provider }, data });
    await saveImageModelPresets(transaction, provider, models, input.imagePresets);
  });
  return { provider, isActive };
}
