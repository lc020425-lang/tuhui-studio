import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import * as apiKeyCrypto from '../../utils/apiKeyCrypto';
import { withDatabaseRetry } from '../../utils/databaseRetry';
import { isCustomVideoApiProtocol, normalizeCustomApiProtocol, parseCustomModelCapabilities } from '../../services/aiProviders';
import type { CustomVideoApiProtocol } from '../../services/aiProviders';
import { AgnesVideoProvider, type VideoMode } from '../../services/agnesVideo';
import { GrokVideoProvider, isGrokVideoModel } from '../../services/grokVideo';
import { isLogicalProvider } from '../../services/logicalProvider';

interface VideoRoute {
  provider: string;
  model: string;
  logical: boolean;
}

/** A 推荐模型 expands to its bindings that support the requested mode, in failover order. */
export async function videoRoutes(provider: string, model: string, mode: VideoMode): Promise<VideoRoute[]> {
  if (!isLogicalProvider(provider)) return [{ provider, model, logical: false }];
  const { resolveLogicalCandidates } = await import('../../services/modelRouting');
  const candidates = await resolveLogicalCandidates('video', model, flags => (
    mode === 'text' ? flags.textToVideo === true : mode === 'image' ? flags.imageToVideo === true : flags.keyframes === true
  ));
  if (!candidates.length) throw new HttpError(400, `视频模型 ${model} 当前没有支持该模式的可用渠道`);
  return candidates.map(candidate => ({ provider: candidate.provider, model: candidate.upstreamModel, logical: true }));
}

/** First route whose channel configuration loads; configuration errors skip to the next binding. */
export async function firstLoadableVideoRoute(routes: VideoRoute[], start: number, mode: VideoMode) {
  let lastError: unknown;
  for (let index = start; index < routes.length; index += 1) {
    try {
      return { index, route: routes[index], configured: await loadVideoProvider(routes[index].provider, routes[index].model, mode) };
    } catch (error) {
      if (!(error instanceof HttpError) || !routes[index].logical) throw error;
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  return null;
}

function parseModels(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((model): model is string => typeof model === 'string') : [];
  } catch {
    return [];
  }
}

export async function loadVideoProvider(provider: string, model: string, mode: VideoMode) {
  const config = await withDatabaseRetry('Load video provider', () => prisma.apiConfig.findUnique({ where: { provider } }));
  if (!config || !config.isActive) throw new HttpError(400, '所选视频供应商未启用');
  if (!parseModels(config.models).includes(model)) throw new HttpError(400, '所选视频模型未启用');

  const capabilities = parseCustomModelCapabilities(config.capabilities)[model];
  const supported = mode === 'text'
    ? capabilities?.textToVideo
    : mode === 'image' ? capabilities?.imageToVideo : capabilities?.keyframes;
  if (!supported) throw new HttpError(400, '所选模型不支持当前视频生成模式');
  if (!config.apiKey || !config.baseUrl) throw new HttpError(400, '视频供应商的 API 密钥或 Base URL 未配置');

  const apiProtocol = normalizeCustomApiProtocol(config.apiProtocol);
  if (!isCustomVideoApiProtocol(apiProtocol)) {
    throw new HttpError(400, `API protocol ${apiProtocol} does not support video generation`);
  }

  const proxyUrl = 'decryptProxyUrl' in apiKeyCrypto && typeof apiKeyCrypto.decryptProxyUrl === 'function'
    ? apiKeyCrypto.decryptProxyUrl(config.proxyUrl || '', provider) || null
    : null;

  return {
    credentials: {
      apiKey: apiKeyCrypto.decryptApiKey(config.apiKey, provider),
      baseUrl: config.baseUrl,
      ...(proxyUrl ? { proxyUrl } : {}),
    },
    apiProtocol,
  };
}

export function videoProviderForProtocol(apiProtocol: CustomVideoApiProtocol, model?: string) {
  return apiProtocol === 'grok-video' || isGrokVideoModel(model)
    ? new GrokVideoProvider()
    : new AgnesVideoProvider();
}
