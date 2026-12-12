import { body, param, ValidationChain } from 'express-validator';
import { isSupportedProxyUrl } from '../../services/aiProviders/proxyFetch';
import { customApiProtocols, isCustomProviderName, isSupportedProvider, normalizeProviderName, supportedProviderNames } from '../../services/aiProviders';

export function isHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return true;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function isHttpProxyUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return true;
  return isSupportedProxyUrl(value.trim());
}

export function modelValidators(): ValidationChain[] {
  return [
    body('models').isArray({ max: 100 }).withMessage('models must be an array with at most 100 entries'),
    body('models.*')
      .isString().withMessage('each model must be a string')
      .trim()
      .isLength({ min: 1, max: 128 }).withMessage('each model must contain 1 to 128 characters'),
  ];
}

export const apiKeyValidator = body('apiKey')
  .isString().withMessage('apiKey must be a string')
  .isLength({ max: 4096 }).withMessage('apiKey is too long');

export const clearApiKeyValidator = body('clearApiKey')
  .optional()
  .isBoolean().withMessage('clearApiKey must be a boolean')
  .toBoolean();

export const baseUrlValidator = body('baseUrl')
  .optional({ nullable: true })
  .isString().withMessage('baseUrl must be a string')
  .isLength({ max: 2048 }).withMessage('baseUrl is too long')
  .custom(isHttpUrl).withMessage('baseUrl must be an absolute HTTP(S) URL without credentials');

export const proxyUrlValidator = body('proxyUrl')
  .optional({ nullable: true })
  .isString().withMessage('proxyUrl must be a string')
  .isLength({ max: 2048 }).withMessage('proxyUrl is too long')
  .custom(isHttpProxyUrl).withMessage('proxyUrl must be an HTTP(S) or SOCKS proxy URL without a path, query, or fragment');

export const clearProxyUrlValidator = body('clearProxyUrl')
  .optional()
  .isBoolean().withMessage('clearProxyUrl must be a boolean')
  .toBoolean();

export const customApiProtocolValidator = body('apiProtocol')
  .optional()
  .isString().withMessage('apiProtocol must be a string')
  .isIn([...customApiProtocols])
  .withMessage(`apiProtocol must be one of: ${customApiProtocols.join(', ')}`);

export const providerNameParamValidation = param('provider')
  .isString()
  .customSanitizer(value => normalizeProviderName(String(value)))
  .matches(/^[a-z][a-z0-9_-]{0,63}$/)
  .withMessage('provider must be a lowercase provider name');

export const supportedProviderParamValidation = param('provider')
  .custom(isSupportedProvider)
  .withMessage(`provider must be one of: ${supportedProviderNames.join(', ')}`);

export const customProviderParamValidation = param('provider')
  .isString()
  .customSanitizer(value => String(value).trim().toLowerCase())
  .custom(isCustomProviderName)
  .withMessage('provider must be a custom provider identifier');

export const capabilitiesValidator = body('capabilities')
  .custom(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('capabilities must be an object keyed by model');
    }
    for (const capability of Object.values(value as Record<string, unknown>)) {
      if (!capability || typeof capability !== 'object' || Array.isArray(capability)) {
        throw new Error('each model capability must be an object');
      }
      const record = capability as Record<string, unknown>;
      if (typeof record.textToImage !== 'boolean'
        || typeof record.imageToImage !== 'boolean'
        || typeof record.strength !== 'boolean') {
        throw new Error('each model capability must include boolean textToImage, imageToImage and strength values');
      }
      for (const field of ['maskEditing', 'mask', 'textToVideo', 'imageToVideo', 'keyframes', 'text', 'multimodal', 'streaming', 'structuredOutput', 'nativeWebSearch']) {
        if (record[field] !== undefined && typeof record[field] !== 'boolean') {
          throw new Error(`each model capability ${field} value must be a boolean`);
        }
      }
      if (record.maxToolCalls !== undefined && record.maxToolCalls !== null && (!Number.isInteger(record.maxToolCalls) || Number(record.maxToolCalls) < 1 || Number(record.maxToolCalls) > 100)) throw new Error('maxToolCalls 必须为 1-100 的整数或 null');
    }
    return true;
  });

export const customProviderSaveValidators = [
  body('displayName').isString().trim().isLength({ min: 1, max: 80 }).withMessage('displayName must contain 1 to 80 characters'),
  apiKeyValidator,
  clearApiKeyValidator,
  body('isActive').isBoolean().withMessage('isActive must be a boolean').toBoolean(),
  ...modelValidators(),
  capabilitiesValidator,
  baseUrlValidator,
  customApiProtocolValidator,
  proxyUrlValidator,
  clearProxyUrlValidator,
];
