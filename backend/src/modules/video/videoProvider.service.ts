import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import * as apiKeyCrypto from '../../utils/apiKeyCrypto';
import { withDatabaseRetry } from '../../utils/databaseRetry';
import {
  isCustomVideoApiProtocol,
  normalizeCustomApiProtocol,
  parseCustomModelCapabilities,
  type CustomVideoApiProtocol,
} from '../../services/aiProviders';
import type { ModelCapabilities } from '../../services/aiProviders/types';
import { AgnesVideoProvider, type VideoMode } from '../../services/agnesVideo';
import { GrokVideoProvider, isGrokVideoEditModel, isGrokVideoModel } from '../../services/grokVideo';
import { OpenAIVideoProvider } from '../../services/openaiVideo';
import { GeminiOmniVideoProvider } from '../../services/geminiOmniVideo';
import { isLogicalProvider } from '../../services/logicalProvider';

export interface VideoRoute {
  provider: string;
  model: string;
  logical: boolean;
}

export interface ConfiguredVideoProvider {
  credentials: { apiKey: string; baseUrl: string; proxyUrl?: string | null };
  apiProtocol: CustomVideoApiProtocol;
}

export function modelSupportsVideoMode(
  capabilities: ModelCapabilities | undefined,
  apiProtocol: string,
  model: string,
  mode: VideoMode,
): boolean {
  if (!capabilities) return false;
  if (mode === 'text') return capabilities.textToVideo === true;
  if (mode === 'image') return capabilities.imageToVideo === true;
  if (mode === 'keyframes') {
    return apiProtocol === 'agnes-video' && capabilities.keyframes === true;
  }
  if (mode === 'first_last') {
    if (apiProtocol === 'grok-video' || apiProtocol === 'openai-video' || apiProtocol === 'gemini-video') {
      return capabilities.imageToVideo === true || capabilities.keyframes === true;
    }
    return capabilities.keyframes === true;
  }
  if (mode === 'reference') {
    return (apiProtocol === 'grok-video' || apiProtocol === 'openai-video' || apiProtocol === 'gemini-video')
      && capabilities.imageToVideo === true;
  }
  if (mode === 'edit') {
    if (apiProtocol === 'gemini-video') {
      return capabilities.textToVideo === true || capabilities.imageToVideo === true;
    }
    return (
      apiProtocol === 'grok-video'
      && isGrokVideoEditModel(model)
      && (capabilities.textToVideo === true || capabilities.imageToVideo === true)
    );
  }
  if (mode === 'extend') {
    if (apiProtocol === 'gemini-video') {
      return capabilities.textToVideo === true || capabilities.imageToVideo === true;
    }
    return (
      apiProtocol === 'grok-video'
      && isGrokVideoEditModel(model)
      && (capabilities.textToVideo === true || capabilities.imageToVideo === true)
    );
  }
  return false;
}

/** A 推荐模型 expands to its bindings that support the requested mode, in failover order. */
export async function videoRoutes(provider: string, model: string, mode: VideoMode): Promise<VideoRoute[]> {
  if (!isLogicalProvider(provider)) return [{ provider, model, logical: false }];
  const { resolveLogicalCandidates } = await import('../../services/modelRouting');
  const candidates = await resolveLogicalCandidates('video', model, flags => {
    if (mode === 'text') return flags.textToVideo === true;
    if (mode === 'image') return flags.imageToVideo === true;
    if (mode === 'keyframes') return flags.keyframes === true;
    if (mode === 'first_last') return flags.keyframes === true || flags.imageToVideo === true;
    if (mode === 'reference') return flags.imageToVideo === true;
    if (mode === 'edit' || mode === 'extend') return flags.textToVideo === true || flags.imageToVideo === true;
    return false;
  });
  if (!candidates.length) throw new HttpError(400, `视频模型 ${model} 当前没有支持该模式的可用渠道`);
  return candidates.map(candidate => ({ provider: candidate.provider, model: candidate.upstreamModel, logical: true }));
}

/** First route whose channel configuration loads; configuration errors skip to the next binding. */
export async function firstLoadableVideoRoute(
  routes: VideoRoute[],
  start: number,
  mode: VideoMode,
): Promise<{ index: number; route: VideoRoute; configured: ConfiguredVideoProvider } | null> {
  let lastError: HttpError | undefined;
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

export async function loadVideoProvider(provider: string, model: string, mode: VideoMode): Promise<ConfiguredVideoProvider> {
  const config = await withDatabaseRetry('Load video provider', () => prisma.apiConfig.findUnique({ where: { provider } }));
  if (!config || !config.isActive) throw new HttpError(400, '所选视频供应商未启用');
  if (!parseModels(config.models).includes(model)) throw new HttpError(400, '所选视频模型未启用');
  const apiProtocol = normalizeCustomApiProtocol(config.apiProtocol);
  if (!isCustomVideoApiProtocol(apiProtocol)) {
    throw new HttpError(400, `API protocol ${apiProtocol} does not support video generation`);
  }
  const capabilities = parseCustomModelCapabilities(config.capabilities)[model];
  if (!modelSupportsVideoMode(capabilities, apiProtocol, model, mode)) {
    throw new HttpError(400, '所选模型或通道协议不支持当前视频生成模式');
  }
  if (!config.apiKey || !config.baseUrl) throw new HttpError(400, '视频供应商的 API 密钥或 Base URL 未配置');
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

export function videoProviderForProtocol(
  apiProtocol: CustomVideoApiProtocol,
  model: string,
): GrokVideoProvider | OpenAIVideoProvider | GeminiOmniVideoProvider | AgnesVideoProvider {
  if (apiProtocol === 'grok-video') return new GrokVideoProvider();
  if (apiProtocol === 'openai-video') return new OpenAIVideoProvider();
  if (apiProtocol === 'gemini-video') return new GeminiOmniVideoProvider();
  return isGrokVideoModel(model) ? new GrokVideoProvider() : new AgnesVideoProvider();
}
