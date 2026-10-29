import { describe, expect, it } from 'vitest';
import { HttpError } from '../src/utils/httpError';
import { canonicalLanguageModelId, languageModelSelection, resolveLanguageModel, selectLanguageModel, type LanguageModelConfig } from '../src/services/languageModelConfig';

const primary = languageModelSelection('custom-primary', 'openai/gpt-5');
const backup = languageModelSelection('custom-backup', 'anthropic/claude-sonnet');
const config: LanguageModelConfig = {
  apiKey: 'primary-key',
  baseUrl: 'https://primary.test/v1',
  model: primary,
  models: [primary, backup],
  apiProtocol: 'openai-messages',
  bindings: {
    [primary]: {
      provider: 'custom-primary', providerLabel: '主供应商', model: 'openai/gpt-5', multimodal: true,
      apiKey: 'primary-key', baseUrl: 'https://primary.test/v1', apiProtocol: 'openai-messages',
    },
    [backup]: {
      provider: 'custom-backup', providerLabel: '备用供应商', model: 'anthropic/claude-sonnet',
      apiKey: 'backup-key', baseUrl: 'https://backup.test/v1', apiProtocol: 'anthropic-messages',
    },
  },
};

describe('language model multi-provider selection', () => {
  it('uses the configured provider-specific default', () => {
    expect(selectLanguageModel(config)).toBe(primary);
    expect(resolveLanguageModel(config)).toEqual({
      selection: primary, provider: 'custom-primary', model: 'openai/gpt-5', multimodal: true,
      apiKey: 'primary-key', baseUrl: 'https://primary.test/v1', apiProtocol: 'openai-messages',
      capabilities: undefined,
      capabilityVerification: { status: 'unverified', verifiedAt: null, checkedActions: [], protocol: 'openai-messages', errorCode: null },
    });
  });

  it('resolves another provider binding and keeps the original model ID', () => {
    expect(canonicalLanguageModelId('anthropic/claude-sonnet')).toBe('anthropic/claude-sonnet');
    expect(resolveLanguageModel(config, backup)).toEqual({
      selection: backup, provider: 'custom-backup', model: 'anthropic/claude-sonnet', multimodal: false,
      apiKey: 'backup-key', baseUrl: 'https://backup.test/v1', apiProtocol: 'anthropic-messages',
      capabilities: undefined,
      capabilityVerification: { status: 'unverified', verifiedAt: null, checkedActions: [], protocol: 'anthropic-messages', errorCode: null },
    });
  });

  it('accepts an unambiguous raw model ID for old clients', () => {
    expect(selectLanguageModel(config, 'openai/gpt-5')).toBe(primary);
  });

  it('rejects ambiguous raw IDs exposed by multiple providers', () => {
    const duplicate = languageModelSelection('custom-second', 'openai/gpt-5');
    const ambiguous: LanguageModelConfig = {
      ...config,
      models: [...config.models, duplicate],
      bindings: {
        ...config.bindings,
        [duplicate]: {
          provider: 'custom-second', providerLabel: '第二供应商', model: 'openai/gpt-5',
          apiKey: 'second-key', baseUrl: 'https://second.test/v1', apiProtocol: 'openai-messages',
        },
      },
    };
    expect(() => selectLanguageModel(ambiguous, 'openai/gpt-5')).toThrow(HttpError);
  });

  it('rejects models that are not enabled', () => {
    expect(() => selectLanguageModel(config, 'unknown-model')).toThrow(HttpError);
  });
});
