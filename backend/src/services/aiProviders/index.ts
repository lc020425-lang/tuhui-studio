import { AIProvider } from './types';
import { AicatProvider } from './aicat';
import { DoubaoProvider } from './doubao';
import { GeminiProvider } from './gemini';
import { GrokProvider } from './grok';
import { OpenAIProvider } from './openai';

import { createImageProviderRegistry } from './registry';

const registry = createImageProviderRegistry([
  { name: 'aicat', create: () => new AicatProvider() },
  { name: 'doubao', create: () => new DoubaoProvider() },
  { name: 'gemini', create: () => new GeminiProvider() },
  { name: 'grok', aliases: ['xai'], create: () => new GrokProvider() },
  { name: 'openai', create: () => new OpenAIProvider() },
]);

export function resolveProviderApiKey(name: string, configuredApiKey: string): string {
  const provider = normalizeProviderName(name);
  if (provider === 'aicat') {
    return process.env.AICAT_API_KEY?.trim() || configuredApiKey.trim();
  }
  return configuredApiKey.trim();
}

export const supportedProviderNames = registry.names;

export function normalizeProviderName(name: string): string {
  return registry.normalize(name);
}

export function isSupportedProvider(name: string): boolean {
  return registry.has(name);
}

export function getProvider(name: string): AIProvider {
  return registry.get(name);
}

export {
  customApiProtocols,
  customImageApiProtocols,
  customLanguageApiProtocols,
  customVideoApiProtocols,
  CustomOpenAICompatibleProvider,
  isCustomImageApiProtocol,
  isCustomLanguageApiProtocol,
  isCustomProviderName,
  isCustomVideoApiProtocol,
  LANGUAGE_GROUP_CAPABILITY_KEY,
  normalizeCustomApiProtocol,
  parseCustomModelCapabilities,
} from './customOpenAICompatible';
export type {
  CustomApiProtocol,
  CustomLanguageApiProtocol,
  CustomVideoApiProtocol,
} from './customOpenAICompatible';
