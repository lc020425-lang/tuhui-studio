import { createHash } from 'crypto';
import { outboundFetch } from './aiProviders/proxyFetch';

interface Sub2ApiKeyRecord {
  name?: unknown;
  key?: unknown;
  status?: unknown;
}

interface Sub2ApiKeyListPayload {
  data?: { items?: unknown } | unknown;
  items?: unknown;
  error?: unknown;
  message?: unknown;
}

interface OpenAiModelPayload {
  data?: unknown;
  error?: unknown;
}

export type Sub2ApiSuggestedGroup = 'language' | 'text' | 'multimodal' | 'image' | 'video';

export interface Sub2ApiCatalogBinding {
  id: string;
  keyName: string;
  model: string;
  apiKey: string;
  suggestedGroup: Sub2ApiSuggestedGroup;
}

export interface Sub2ApiModelSyncResult {
  models: string[];
  bindings: Record<string, string>;
  catalog: Sub2ApiCatalogBinding[];
  activeKeyCount: number;
  failedKeyCount: number;
  warnings: string[];
}

function safeMessage(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') return fallback;
  const record = payload as Record<string, unknown>;
  if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
  if (typeof record.error === 'string' && record.error.trim()) return record.error.trim();
  if (record.error && typeof record.error === 'object') {
    const message = (record.error as Record<string, unknown>).message;
    if (typeof message === 'string' && message.trim()) return message.trim();
  }
  return fallback;
}

function baseEndpoint(baseUrl: string, path: string): URL {
  const root = new URL(baseUrl);
  if (!['http:', 'https:'].includes(root.protocol) || root.username || root.password) {
    throw new Error('Sub2API Base URL must be an HTTP(S) URL without embedded credentials');
  }
  return new URL(path.replace(/^\/+/, ''), `${root.origin}/`);
}

async function fetchJson(url: URL, headers: Record<string, string>): Promise<{ response: Response; payload: unknown }> {
  let response: Response;
  try {
    response = await outboundFetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', ...headers },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
      throw new Error('Sub2API request timed out');
    }
    throw error;
  }
  return { response, payload: await response.json().catch(() => null) };
}

function keyItems(payload: unknown): Sub2ApiKeyRecord[] {
  if (!payload || typeof payload !== 'object') return [];
  const record = payload as Sub2ApiKeyListPayload;
  const nested = record.data && typeof record.data === 'object'
    ? (record.data as { items?: unknown }).items
    : undefined;
  const items = Array.isArray(nested) ? nested : Array.isArray(record.items) ? record.items : [];
  return items.filter((item): item is Sub2ApiKeyRecord => Boolean(item) && typeof item === 'object');
}

function modelIds(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const data = (payload as OpenAiModelPayload).data;
  if (!Array.isArray(data)) return [];
  return data.flatMap(item => {
    if (typeof item === 'string') return [item.trim()];
    if (!item || typeof item !== 'object') return [];
    const id = (item as Record<string, unknown>).id;
    return typeof id === 'string' ? [id.trim()] : [];
  }).filter(model => model.length > 0 && model.length <= 128);
}

function bindingId(keyName: string, apiKey: string, model: string): string {
  return createHash('sha256').update(`${keyName}\0${apiKey}\0${model}`, 'utf8').digest('hex').slice(0, 24);
}

export function suggestSub2ApiModelGroup(model: string): Sub2ApiSuggestedGroup {
  const value = model.toLowerCase();
  if (/(video|veo|sora|kling|runway|hailuo|wan2|vidu|luma|grok-imagine-video)/.test(value)) return 'video';
  if (/(image|img|dall|imagen|banana|seedream|flux|stable-diffusion|sdxl|recraft|ideogram)/.test(value)) return 'image';
  if (/(vision|vl|multimodal|gpt-4o|gpt-4\.1|gemini|claude|qwen.*vl|doubao.*vision)/.test(value)) return 'language';
  return 'language';
}

export async function syncSub2ApiModels(
  baseUrl: string,
  adminKey: string,
  userId: number,
): Promise<Sub2ApiModelSyncResult> {
  const adminEndpoint = baseEndpoint(baseUrl, `/api/v1/admin/users/${userId}/api-keys`);
  adminEndpoint.searchParams.set('page', '1');
  adminEndpoint.searchParams.set('page_size', '100');
  const { response: keyResponse, payload: keyPayload } = await fetchJson(adminEndpoint, { 'x-api-key': adminKey });
  if (!keyResponse.ok) {
    throw new Error(safeMessage(keyPayload, `Sub2API key request failed with HTTP ${keyResponse.status}`));
  }

  const activeKeys = keyItems(keyPayload).flatMap(item => {
    const key = typeof item.key === 'string' ? item.key.trim() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const status = typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
    return key && status === 'active' ? [{ key, name: name || 'unnamed' }] : [];
  });
  if (activeKeys.length === 0) throw new Error('Sub2API did not return any active API keys for this user');

  const modelsEndpoint = baseEndpoint(baseUrl, '/v1/models');
  const bindings: Record<string, string> = {};
  const catalog: Sub2ApiCatalogBinding[] = [];
  const warnings: string[] = [];
  let failedKeyCount = 0;

  for (const item of activeKeys) {
    try {
      const { response, payload } = await fetchJson(modelsEndpoint, { Authorization: `Bearer ${item.key}` });
      if (!response.ok) {
        failedKeyCount += 1;
        warnings.push(`${item.name}: ${safeMessage(payload, `HTTP ${response.status}`).slice(0, 160)}`);
        continue;
      }
      const models = [...new Set(modelIds(payload))].slice(0, 500);
      if (models.length === 0) {
        warnings.push(`${item.name}: 未返回模型`);
        continue;
      }
      for (const model of models) {
        if (!bindings[model]) bindings[model] = item.key;
        catalog.push({
          id: bindingId(item.name, item.key, model),
          keyName: item.name,
          model,
          apiKey: item.key,
          suggestedGroup: suggestSub2ApiModelGroup(model),
        });
      }
    } catch (error) {
      failedKeyCount += 1;
      warnings.push(`${item.name}: ${(error instanceof Error ? error.message : '请求失败').slice(0, 160)}`);
    }
  }

  const models = [...new Set(catalog.map(item => item.model))]
    .sort((left, right) => left.localeCompare(right))
    .slice(0, 500);
  const limitedBindings = Object.fromEntries(models.flatMap(model => bindings[model] ? [[model, bindings[model]]] : []));
  const limitedCatalog = catalog.filter(item => models.includes(item.model)).slice(0, 2_000);
  if (models.length === 0) throw new Error('No models could be discovered from the active Sub2API keys');
  return {
    models,
    bindings: limitedBindings,
    catalog: limitedCatalog,
    activeKeyCount: activeKeys.length,
    failedKeyCount,
    warnings: warnings.slice(0, 20),
  };
}
