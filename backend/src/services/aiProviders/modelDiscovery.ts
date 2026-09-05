import { ProviderFetch } from './proxyFetch';

interface ModelRecord {
  id?: unknown;
  name?: unknown;
  supportedGenerationMethods?: unknown;
  supported_generation_methods?: unknown;
}

interface ModelListPayload {
  data?: unknown;
  models?: unknown;
  error?: unknown;
  nextPageToken?: unknown;
}

export function modelListEndpoint(defaultBaseUrl: string, configuredBaseUrl?: string | null): URL {
  const root = configuredBaseUrl?.trim() || defaultBaseUrl;
  return new URL('models', root.endsWith('/') ? root : `${root}/`);
}

function recordsFrom(value: unknown): ModelRecord[] {
  return Array.isArray(value)
    ? value.flatMap(entry => {
        if (typeof entry === 'string') return [{ id: entry }];
        return typeof entry === 'object' && entry !== null ? [entry as ModelRecord] : [];
      })
    : [];
}

export interface DiscoveredModel {
  id: string;
  supportedGenerationMethods: string[];
}

function discoveredModels(payload: ModelListPayload): DiscoveredModel[] {
  const records = [
    ...recordsFrom(payload.data),
    ...recordsFrom(payload.models),
  ];
  const models = new Map<string, DiscoveredModel>();
  for (const record of records) {
    const value = record.name ?? record.id;
    if (typeof value !== 'string') continue;
    const id = value.trim().replace(/^models\//, '');
    if (!id || id.length > 128) continue;
    const rawMethods = record.supportedGenerationMethods ?? record.supported_generation_methods;
    const methods = Array.isArray(rawMethods)
      ? rawMethods.filter((method): method is string => typeof method === 'string')
      : [];
    const existing = models.get(id);
    models.set(id, {
      id,
      supportedGenerationMethods: [...new Set([
        ...(existing?.supportedGenerationMethods || []),
        ...methods,
      ])],
    });
  }
  return [...models.values()];
}

function upstreamError(payload: ModelListPayload, providerLabel: string, status: number): string {
  if (typeof payload.error === 'string' && payload.error) return payload.error;
  if (typeof payload.error === 'object' && payload.error !== null) {
    const message = (payload.error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return `${providerLabel} model request failed with HTTP ${status}`;
}

export async function requestAvailableModels(
  providerLabel: string,
  endpoint: URL,
  headers: Record<string, string>,
  isCompatible: (model: DiscoveredModel) => boolean,
  request: ProviderFetch = fetch,
): Promise<string[]> {
  const discovered: DiscoveredModel[] = [];
  let pageUrl = new URL(endpoint);
  for (let page = 0; page < 10; page += 1) {
    let response: globalThis.Response;
    try {
      response = await request(pageUrl, {
        method: 'GET',
        headers: { Accept: 'application/json', ...headers },
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
        throw new Error(`${providerLabel} model request timed out`);
      }
      throw error;
    }

    const payload = await response.json().catch(() => null) as ModelListPayload | null;
    if (!response.ok) {
      throw new Error(upstreamError(payload || {}, providerLabel, response.status));
    }
    if (!payload || (!Array.isArray(payload.data) && !Array.isArray(payload.models))) {
      throw new Error(`${providerLabel} returned an invalid model list`);
    }
    discovered.push(...discoveredModels(payload));

    const nextPageToken = typeof payload.nextPageToken === 'string'
      ? payload.nextPageToken.trim()
      : '';
    if (!nextPageToken) break;
    pageUrl = new URL(endpoint);
    pageUrl.searchParams.set('pageToken', nextPageToken);
  }

  const merged = new Map<string, DiscoveredModel>();
  for (const model of discovered) {
    const existing = merged.get(model.id);
    merged.set(model.id, {
      id: model.id,
      supportedGenerationMethods: [...new Set([
        ...(existing?.supportedGenerationMethods || []),
        ...model.supportedGenerationMethods,
      ])],
    });
  }
  const models = [...merged.values()]
    .filter(isCompatible)
    .map(model => model.id)
    .sort((left, right) => left.localeCompare(right))
    .slice(0, 200);
  return models;
}
