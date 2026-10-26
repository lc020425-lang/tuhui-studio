import { AIProvider } from './types';
import { AicatProvider } from './aicat';
import { DoubaoProvider } from './doubao';
import { GeminiProvider } from './gemini';
import { GrokProvider } from './grok';
import { OpenAIProvider } from './openai';

const registry: Record<string, AIProvider> = {
  aicat:   new AicatProvider(),
  doubao:  new DoubaoProvider(),
  gemini:  new GeminiProvider(),
  grok:    new GrokProvider(),
  openai:  new OpenAIProvider(),
};

export function resolveProviderApiKey(name: string, configuredApiKey: string): string {
  const provider = normalizeProviderName(name);
  if (provider === 'aicat') {
    return process.env.AICAT_API_KEY?.trim() || configuredApiKey.trim();
  }
  return configuredApiKey.trim();
}

export const supportedProviderNames = Object.freeze(Object.keys(registry));

export function normalizeProviderName(name: string): string {
  const normalized = name.trim().toLowerCase();
  return normalized === 'xai' ? 'grok' : normalized;
}

export function isSupportedProvider(name: string): boolean {
  return typeof name === 'string'
    && Object.prototype.hasOwnProperty.call(registry, normalizeProviderName(name));
}

export function getProvider(name: string): AIProvider {
  const p = registry[normalizeProviderName(name)];
  if (!p) throw new Error(`Unknown AI provider: ${name}`);
  return p;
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
