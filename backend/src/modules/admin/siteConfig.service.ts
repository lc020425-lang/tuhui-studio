import { prisma } from '../../utils/prisma';
import { logger } from '../../utils/logger';
import { getImageStorage, setUploadDirectory } from '../../services/imageStorage';
import path from 'path';
import { promises as fs } from 'fs';
import { HttpError } from '../../utils/httpError';
import { environment } from '../../config/environment';
import { ACCOUNT_CLEANUP_PREFIX } from '../../services/accountDeletion';
import { decryptSiteConfigSecret, encryptSiteConfigSecret, IMAGE_HOSTING_KEYS, MULTIMODAL_MODEL_KEYS, SITE_CONFIG_SECRET_KEYS, TEXT_MODEL_KEYS, WEB_SEARCH_KEYS } from '../../utils/siteConfigSecret';
import { isCustomProviderName, isSupportedProvider, normalizeProviderName } from '../../services/aiProviders';
import { setAiConcurrencyLimit } from '../../services/aiConcurrency';
import { publishGenerationConcurrency } from '../../queue/concurrencyChannel';
import { getVideoStorage, setVideoUploadDirectory } from '../../services/videoStorage';
import { invalidateExternalLibraryCache } from '../model-design/externalLibrary.service';

const RETIRED_SITE_CONFIG_KEYS = new Set(['jev_api_key', 'clear_jev_api_key', 'agent_review_default']);

const SITE_CONFIG_KEYS = new Set([
  'site_name', 'site_desc', 'allow_public', 'max_daily_gen',
  'default_provider', 'default_model',
  'doubao_api_key', 'doubao_model', 'doubao_vision_model', 'doubao_base_url',
  'doubao_text_api_key', 'doubao_text_model', 'doubao_text_base_url',
  'doubao_vision_api_key', 'doubao_vision_base_url',
  'clear_doubao_api_key', 'clear_doubao_text_api_key', 'clear_doubao_vision_api_key',
  TEXT_MODEL_KEYS.apiKey, TEXT_MODEL_KEYS.model, TEXT_MODEL_KEYS.baseUrl, TEXT_MODEL_KEYS.clearApiKey,
  MULTIMODAL_MODEL_KEYS.apiKey, MULTIMODAL_MODEL_KEYS.model, MULTIMODAL_MODEL_KEYS.baseUrl, MULTIMODAL_MODEL_KEYS.clearApiKey,
  IMAGE_HOSTING_KEYS.apiKey, IMAGE_HOSTING_KEYS.clearApiKey,
  WEB_SEARCH_KEYS.provider, WEB_SEARCH_KEYS.apiKey, WEB_SEARCH_KEYS.clearApiKey, WEB_SEARCH_KEYS.baseUrl,
  'upload_dir', 'video_upload_dir',
  'login_rate_limit', 'generate_rate_limit', 'max_ai_concurrency',
  'announcement_enabled', 'announcement_title', 'announcement_content', 'announcement_revision',
  'product_understanding_enabled',
  'image_upscale_enabled', 'image_retention_hours', 'log_retention_hours',
  'infinite_canvas_enabled', 'infinite_canvas_url',
  'model_library_enabled', 'model_library_source_url',
  'register_auto_approve',
  'global_system_prompt',
]);

const SITE_CONFIG_URL_KEYS = [
  'infinite_canvas_url',
  'model_library_source_url',
  'doubao_base_url',
  'doubao_text_base_url',
  'doubao_vision_base_url',
  TEXT_MODEL_KEYS.baseUrl,
  MULTIMODAL_MODEL_KEYS.baseUrl,
  WEB_SEARCH_KEYS.baseUrl,
] as const;

function isForbiddenStorageDirectory(dir: string): boolean {
  const resolved = path.resolve(dir);
  const parsedRoot = path.parse(resolved).root;
  if (resolved === parsedRoot) return true;
  const rawNormalized = dir.trim().replace(/\\/g, '/').toLowerCase();
  const resolvedNormalized = resolved.replace(/\\/g, '/').toLowerCase();
  const candidates = [rawNormalized, resolvedNormalized];
  const forbiddenExactOrPrefix = [
    '/etc', '/usr', '/bin', '/sbin', '/proc', '/sys', '/dev', '/boot', '/root', '/var/run',
    'c:/windows', 'c:/program files', 'c:/program files (x86)',
  ];
  if (candidates.some(candidate => (
    forbiddenExactOrPrefix.some(prefix => candidate === prefix || candidate.startsWith(`${prefix}/`))
  ))) {
    return true;
  }
  const frontendDistDir = process.env.FRONTEND_DIST_DIR?.trim();
  // Allow subdirectories like ./uploads or ./videos inside backend root, but forbid backend root itself,
  // backend/src, backend/dist, backend/prisma, backend/node_modules, and the frontend dist bundle directory.
  const backendRoot = path.resolve(__dirname, '../../..');
  const relFromBackend = path.relative(backendRoot, resolved);
  if (relFromBackend === '') return true;
  if (!relFromBackend.startsWith('..') && !path.isAbsolute(relFromBackend)) {
    const firstSegment = relFromBackend.split(/[\\/]/)[0]?.toLowerCase();
    if (firstSegment && ['src', 'dist', 'prisma', 'node_modules'].includes(firstSegment)) {
      return true;
    }
  }
  if (frontendDistDir) {
    const resolvedFrontendDist = path.resolve(frontendDistDir);
    const relFromFrontend = path.relative(resolvedFrontendDist, resolved);
    if (relFromFrontend === '' || (!relFromFrontend.startsWith('..') && !path.isAbsolute(relFromFrontend))) {
      return true;
    }
  }
  return false;
}

const DEFAULT_IMAGE_MODEL_KEYS = ['default_provider', 'default_model'] as const;

function parseConfiguredModels(value: string): string[] {
  try {
    const models: unknown = JSON.parse(value);
    return Array.isArray(models) && models.every(model => typeof model === 'string')
      ? models
      : [];
  } catch {
    return [];
  }
}

async function validateDefaultImageModel(updates: Record<string, string>): Promise<void> {
  const updatesDefaultModel = DEFAULT_IMAGE_MODEL_KEYS.some(key => key in updates);
  if (!updatesDefaultModel) return;

  const existingConfigs = await prisma.siteConfig.findMany({
    where: { key: { in: [...DEFAULT_IMAGE_MODEL_KEYS] } },
    select: { key: true, value: true },
  });
  const existing = Object.fromEntries(existingConfigs.map(config => [config.key, config.value]));
  const submittedProvider = (updates.default_provider ?? existing.default_provider ?? '').trim();
  const submittedModel = (updates.default_model ?? existing.default_model ?? '').trim();

  if (!submittedProvider && !submittedModel) {
    updates.default_provider = '';
    updates.default_model = '';
    return;
  }
  if (!submittedProvider || !submittedModel) {
    throw new HttpError(400, 'Default provider and model must be configured together');
  }

  const provider = normalizeProviderName(submittedProvider);
  if (!isSupportedProvider(provider) && !isCustomProviderName(provider)) {
    throw new HttpError(400, `Default provider ${submittedProvider} is not supported`);
  }

  const providerConfig = await prisma.apiConfig.findUnique({
    where: { provider },
    select: { isActive: true, models: true },
  });
  if (!providerConfig?.isActive) {
    throw new HttpError(400, `Default provider ${provider} is not configured or enabled`);
  }

  const configuredModel = parseConfiguredModels(providerConfig.models)
    .find(model => model === submittedModel);
  if (!configuredModel) {
    throw new HttpError(400, `Model ${submittedModel} is not enabled for ${provider}`);
  }

  // Persist canonical provider names and the configured model spelling.
  updates.default_provider = provider;
  updates.default_model = configuredModel;
}

/** Validate before secrets, storage, or database writes are touched. */
export function validateSiteConfigPatch(input: unknown): boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('request body must be an object');
  }
  const value = input as Record<string, unknown>;
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > SITE_CONFIG_KEYS.size) {
    throw new Error(`site config must contain 1 to ${SITE_CONFIG_KEYS.size} entries`);
  }
  for (const [key, entryValue] of entries) {
    if (!SITE_CONFIG_KEYS.has(key)) throw new Error(`unsupported site config key: ${key}`);
    if (typeof entryValue !== 'string') throw new Error(`${key} must be a string`);
    if (entryValue.length > 2000) throw new Error(`${key} is too long`);
  }
  if ('allow_public' in value && !['true', 'false'].includes(String(value.allow_public))) {
    throw new Error('allow_public must be true or false');
  }
  if ('announcement_enabled' in value && !['true', 'false'].includes(String(value.announcement_enabled))) {
    throw new Error('announcement_enabled must be true or false');
  }
  if ('product_understanding_enabled' in value && !['true', 'false'].includes(String(value.product_understanding_enabled))) {
    throw new Error('product_understanding_enabled must be true or false');
  }
  for (const boolKey of ['image_upscale_enabled', 'infinite_canvas_enabled', 'model_library_enabled', 'register_auto_approve'] as const) {
    if (boolKey in value && !['true', 'false'].includes(String(value[boolKey]))) {
      throw new Error(`${boolKey} must be true or false`);
    }
  }
  for (const retentionKey of ['image_retention_hours', 'log_retention_hours'] as const) {
    if (retentionKey in value) {
      const raw = String(value[retentionKey]).trim();
      if (raw) {
        const val = Number(raw);
        if (!Number.isInteger(val) || val < 0 || val > 87600) {
          throw new Error(`${retentionKey} must be an integer between 0 and 87600`);
        }
      }
    }
  }
  for (const urlKey of SITE_CONFIG_URL_KEYS) {
    if (urlKey in value) {
      const candidateUrl = String(value[urlKey] || '').trim();
      if (candidateUrl) {
        let parsed: URL;
        try { parsed = new URL(candidateUrl); } catch { throw new Error(`${urlKey} must be an absolute HTTP(S) URL`); }
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
          throw new Error(`${urlKey} must be an absolute HTTP(S) URL without credentials`);
        }
      }
    }
  }
  if (value.announcement_enabled === 'true') {
    const title = String(value.announcement_title || '').trim();
    const content = String(value.announcement_content || '').trim();
    if (!title || title.length > 80 || !content) {
      throw new Error('enabled announcement needs a title of 1 to 80 characters and content');
    }
  }
  for (const clearKey of [
    'clear_doubao_api_key',
    'clear_doubao_text_api_key',
    'clear_doubao_vision_api_key',
    TEXT_MODEL_KEYS.clearApiKey,
    MULTIMODAL_MODEL_KEYS.clearApiKey,
    IMAGE_HOSTING_KEYS.clearApiKey,
    WEB_SEARCH_KEYS.clearApiKey,
  ]) {
    if (clearKey in value && !['true', 'false'].includes(String(value[clearKey]))) {
      throw new Error(`${clearKey} must be true or false`);
    }
  }
  if ('max_daily_gen' in value) {
    const maxDaily = Number(value.max_daily_gen);
    if (!Number.isInteger(maxDaily) || maxDaily < 1 || maxDaily > 10_000) {
      throw new Error('max_daily_gen must be an integer between 1 and 10000');
    }
  }
  if ('max_ai_concurrency' in value) {
    const maxConcurrent = Number(value.max_ai_concurrency);
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 100) {
      throw new Error('max_ai_concurrency must be an integer between 1 and 100');
    }
  }
  for (const key of ['upload_dir', 'video_upload_dir']) {
    if (key in value) {
      const dir = String(value[key]).trim();
      if (dir && !path.isAbsolute(dir) && !dir.startsWith('./') && !dir.startsWith('.\\')) {
        throw new Error(`${key} must be an absolute path or start with ./`);
      }
      if (dir && isForbiddenStorageDirectory(dir)) {
        throw new Error(`${key} cannot point to a system or application code directory`);
      }
    }
  }
  if ('login_rate_limit' in value) {
    const val = Number(value.login_rate_limit);
    if (!Number.isInteger(val) || val < 1 || val > 1000) {
      throw new Error('login_rate_limit must be an integer between 1 and 1000');
    }
  }
  if ('generate_rate_limit' in value) {
    const val = Number(value.generate_rate_limit);
    if (!Number.isInteger(val) || val < 1 || val > 1000) {
      throw new Error('generate_rate_limit must be an integer between 1 and 1000');
    }
  }
  if (WEB_SEARCH_KEYS.provider in value) {
    const provider = String(value[WEB_SEARCH_KEYS.provider]).trim().toLowerCase();
    if (provider && !['tavily', 'brave', 'searxng'].includes(provider)) {
      throw new Error('web_search_provider must be tavily, brave or searxng');
    }
  }
  if (WEB_SEARCH_KEYS.baseUrl in value) {
    const baseUrl = String(value[WEB_SEARCH_KEYS.baseUrl] || '').trim();
    if (baseUrl) {
      let parsed: URL;
      try { parsed = new URL(baseUrl); } catch { throw new Error('web_search_base_url must be an absolute HTTP(S) URL'); }
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        throw new Error('web_search_base_url must be an absolute HTTP(S) URL without credentials');
      }
    }
  }
  return true;
}

export async function readSiteConfig(): Promise<Record<string, string>> {
  const configs = await prisma.siteConfig.findMany();
  const response = Object.fromEntries(configs
    .filter(config => !config.key.startsWith(ACCOUNT_CLEANUP_PREFIX) && !RETIRED_SITE_CONFIG_KEYS.has(config.key))
    .map(config => [config.key, config.value]));
  response.effective_login_rate_limit = response.login_rate_limit || String(environment.loginRateLimit);
  response.effective_generate_rate_limit = response.generate_rate_limit || String(environment.generateRateLimit);
  for (const key of SITE_CONFIG_SECRET_KEYS) {
    let configured = false;
    if (response[key]) {
      try {
        configured = Boolean(decryptSiteConfigSecret(response[key], key));
      } catch {
        configured = true;
      }
    }
    response[`${key}_configured`] = String(configured);
    response[key] = '';
  }
  return response;
}

/** Owns secret preservation, transactional persistence, and post-commit refresh. */
export async function saveSiteConfig(input: Record<string, string>): Promise<void> {
  validateSiteConfigPatch(input);
  const updates = { ...input };
  const secretConfigs = [
    { key: 'doubao_api_key', clearKey: 'clear_doubao_api_key' },
    { key: 'doubao_text_api_key', clearKey: 'clear_doubao_text_api_key' },
    { key: 'doubao_vision_api_key', clearKey: 'clear_doubao_vision_api_key' },
    { key: TEXT_MODEL_KEYS.apiKey, clearKey: TEXT_MODEL_KEYS.clearApiKey },
    { key: MULTIMODAL_MODEL_KEYS.apiKey, clearKey: MULTIMODAL_MODEL_KEYS.clearApiKey },
    { key: IMAGE_HOSTING_KEYS.apiKey, clearKey: IMAGE_HOSTING_KEYS.clearApiKey },
    { key: WEB_SEARCH_KEYS.apiKey, clearKey: WEB_SEARCH_KEYS.clearApiKey },
  ];
  if (WEB_SEARCH_KEYS.provider in updates) {
    updates[WEB_SEARCH_KEYS.provider] = (updates[WEB_SEARCH_KEYS.provider] || '').trim().toLowerCase() || 'tavily';
  }
  for (const { key, clearKey } of secretConfigs) {
    const clear = updates[clearKey] === 'true';
    const submitted = updates[key];
    delete updates[clearKey];
    if (clear) {
      updates[key] = '';
    } else if (submitted) {
      updates[key] = encryptSiteConfigSecret(submitted, key);
    } else {
      delete updates[key];
    }
  }

  // 保存前确认图片与视频目录可创建、可访问，避免热更新到无效目录。
  for (const key of ['upload_dir', 'video_upload_dir']) {
    if (key in updates) {
      const dir = updates[key].trim();
      if (dir) {
        const resolved = path.resolve(dir);
        try {
          await fs.mkdir(resolved, { recursive: true });
          await fs.access(resolved);
        } catch {
          throw new HttpError(400, `无法创建或访问目录：${resolved}`);
        }
      }
    }
  }

  await validateDefaultImageModel(updates);

  await prisma.$transaction(Object.entries(updates).map(([key, value]) => (
    prisma.siteConfig.upsert({
      where: { key },
      update: { value },
      create: { key, value },
    })
  )));

  // 热更新上传目录（无需重启）
  if ('upload_dir' in updates) {
    setUploadDirectory(updates.upload_dir);
    await getImageStorage().ensureReady();
  }
  if ('video_upload_dir' in updates) {
    setVideoUploadDirectory(updates.video_upload_dir);
    await getVideoStorage().ensureReady();
  }
  if ('model_library_enabled' in updates || 'model_library_source_url' in updates) {
    invalidateExternalLibraryCache();
  }
  if ('max_ai_concurrency' in updates) {
    const limit = Number(updates.max_ai_concurrency);
    setAiConcurrencyLimit(limit);
    // The generation worker owns the execution slots; broadcast the new limit so
    // it applies without a worker restart.
    await publishGenerationConcurrency(limit).catch(error => {
      logger.warn(`Unable to broadcast the AI concurrency limit to the generation worker: ${String(error)}`);
    });
  }
}
