/** Authoritative protocol names; no credentials, model capabilities or business state. */
export const customImageApiProtocols = Object.freeze(['openai-images', 'openai-chat', 'gemini'] as const);
export const customVideoApiProtocols = Object.freeze(['openai-video', 'grok-video', 'gemini-video', 'agnes-video'] as const);
export const customLanguageApiProtocols = Object.freeze([
  'openai-completions',
  'openai-messages',
  'openai-responses',
  'anthropic-messages',
  'google-gemini',
] as const);
export const customApiProtocols = Object.freeze([
  ...customImageApiProtocols,
  ...customVideoApiProtocols,
  ...customLanguageApiProtocols,
] as const);
export const LANGUAGE_GROUP_CAPABILITY_KEY = '__group';
export type CustomApiProtocol = typeof customApiProtocols[number];
export type CustomVideoApiProtocol = typeof customVideoApiProtocols[number];
export type CustomLanguageApiProtocol = typeof customLanguageApiProtocols[number];

export function isCustomImageApiProtocol(value: unknown): value is typeof customImageApiProtocols[number] {
  return typeof value === 'string'
    && customImageApiProtocols.includes(value as typeof customImageApiProtocols[number]);
}

export function isCustomVideoApiProtocol(value: unknown): value is CustomVideoApiProtocol {
  return typeof value === 'string'
    && customVideoApiProtocols.includes(value as CustomVideoApiProtocol);
}

export function isCustomLanguageApiProtocol(value: unknown): value is CustomLanguageApiProtocol {
  return typeof value === 'string'
    && customLanguageApiProtocols.includes(value as CustomLanguageApiProtocol);
}

export function normalizeCustomApiProtocol(value: unknown): CustomApiProtocol {
  return typeof value === 'string' && customApiProtocols.includes(value as CustomApiProtocol)
    ? value as CustomApiProtocol
    : 'openai-images';
}

const nativeStreaming: Readonly<Record<CustomLanguageApiProtocol, boolean>> = Object.freeze({
  'openai-completions': false,
  'openai-messages': true,
  'openai-responses': true,
  'anthropic-messages': true,
  'google-gemini': true,
});

export function supportsNativeLanguageStream(protocol: string): boolean {
  return isCustomLanguageApiProtocol(protocol) && nativeStreaming[protocol];
}
