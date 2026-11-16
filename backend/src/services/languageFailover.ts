import { AiAdmissionError } from './boundedAiPool';
import { HttpError } from '../utils/httpError';
import { withAiConcurrencyLimit } from './aiConcurrency';
import { languageChatErrorMessage, requestLanguageChat, type LanguageChatRequest, type LanguageChatResult } from './languageClient';
import type { LanguageModelBinding, ResolvedLanguageModel } from './languageModelConfig';
import { parseLogicalLanguageSelection } from './logicalProvider';

export type LanguageRouteRequest = Omit<LanguageChatRequest, 'model' | 'apiKey' | 'baseUrl' | 'apiProtocol'>;

export interface LanguageRouteResult extends LanguageChatResult {
  provider: string;
  providerLabel: string;
  model: string;
}

type Route = Pick<LanguageModelBinding, 'provider' | 'model' | 'apiKey' | 'baseUrl' | 'apiProtocol' | 'capabilities' | 'capabilityVerification'> & { providerLabel?: string };

/**
 * Text requests for a 推荐模型 walk its routes until one answers. A text call is
 * cheap and has no side effects, so unlike image tasks any failure may move on;
 * channel health is recorded so later requests start on a healthy route.
 */
export async function requestLanguageChatWithFailover(
  resolved: ResolvedLanguageModel & { providerLabel?: string },
  request: LanguageRouteRequest,
  options: { concurrency?: boolean } = {},
): Promise<LanguageRouteResult> {
  const routes: Route[] = [resolved, ...(resolved.fallbacks || [])];
  const logical = Boolean(parseLogicalLanguageSelection(resolved.selection));
  const health = logical ? await import('./modelRouting') : null;
  let lastError: unknown;
  for (const route of routes) {
    if (request.signal?.aborted) throw new HttpError(499,'请求已取消');
    const call = () => requestLanguageChat({ ...request, model: route.model, apiKey: route.apiKey, baseUrl: route.baseUrl, apiProtocol: route.apiProtocol, capabilities: route.capabilities, capabilityVerification: route.capabilityVerification });
    try {
      const result = options.concurrency === false ? await call() : await withAiConcurrencyLimit(call, { signal: request.signal });
      if (result.ok && result.content.trim()) {
        if (health) await health.recordChannelSuccess(route.provider, route.model);
        return { ...result, provider: route.provider, providerLabel: route.providerLabel || route.provider, model: route.model };
      }
      const message = result.ok
        ? '语言模型返回了空内容'
        : languageChatErrorMessage(result.payload, result.status, `语言模型返回 HTTP ${result.status}`);
      if (health && (!result.ok ? health.isChannelHealthSignal({ status_code: result.status }) : true)) {
        await health.recordChannelFailure(route.provider, route.model, message);
      }
      lastError = new HttpError(result.ok ? 502 : result.status >= 500 || result.status === 429 ? 502 : 400, message);
      if (request.webSearch && request.webSearch !== 'off') throw lastError;
    } catch (error) {
      if (error instanceof AiAdmissionError) throw error;
      if (request.signal?.aborted || error instanceof HttpError && error.statusCode===499 || request.webSearch && request.webSearch !== 'off') throw error;
      if (!(error instanceof HttpError)) throw error;
      if (health && (error.statusCode === 502 || error.statusCode === 504)) {
        await health.recordChannelFailure(route.provider, route.model, error.message);
      }
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new HttpError(502, '语言模型没有可用的渠道');
}
