import { prisma } from '../utils/prisma';
import { decryptApiKey } from '../utils/apiKeyCrypto';
import { HttpError } from '../utils/httpError';
import { parseCustomModelCapabilities } from './aiProviders';
import type { CapabilityVerification } from './aiProviders/types';
import { requestLanguageChat } from './languageClient';
import { parseCapabilityVerification } from './languageCapabilities';

/** Links in model text are not evidence. A completed server-side tool call is required. */
export function completedNativeSearch(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const response = payload as { status?: unknown; output?: unknown };
  if (response.status !== 'completed' || !Array.isArray(response.output)) return false;
  return response.output.some(item => item && typeof item === 'object'
    && item.type === 'web_search_call' && item.status === 'completed'
    && item.action && ['search', 'open_page', 'find_in_page'].includes(item.action.type));
}

export async function verifyNativeWebSearch(provider: string, model: string): Promise<CapabilityVerification> {
  const config = await prisma.apiConfig.findUnique({ where: { provider } });
  if (!config) throw new HttpError(404, '供应商不存在');
  if (!config.isActive || !['openai-messages', 'openai-responses'].includes(config.apiProtocol || '')) {
    throw new HttpError(400, '请先保存并启用支持 Responses 原生联网的语言通道');
  }
  const models: string[] = JSON.parse(config.models);
  const capabilities = parseCustomModelCapabilities(config.capabilities);
  if (!models.includes(model) || capabilities[model]?.nativeWebSearch !== true) {
    throw new HttpError(400, '请先保存该模型并勾选原生联网搜索');
  }
  const protocol = config.apiProtocol as 'openai-messages' | 'openai-responses';
  // This temporary authorization is only for this explicit probe. Persist evidence after success.
  const verification: CapabilityVerification = { status: 'verified', protocol,
    verifiedAt: new Date().toISOString(), checkedActions: ['web_search'], errorCode: null };
  const result = await requestLanguageChat({ model, apiProtocol: protocol,
    apiKey: decryptApiKey(config.apiKey, provider), baseUrl: config.baseUrl || '',
    capabilities: capabilities[model], capabilityVerification: verification, webSearch: 'required',
    messages: [{ role: 'user', content: '搜索 W3C 官方网站，并用一句话说明 W3C 是什么，附上来源。' }],
    maxTokens: 450, timeoutMs: 90_000 });
  if (!result.ok) throw new HttpError(502, '供应商未完成原生联网验证（HTTP ' + result.status + '），请核对工具权限与接口协议');
  if (!result.content.trim() || !completedNativeSearch(result.payload)) {
    throw new HttpError(502, '未收到已完成的 web_search 调用证据，保留原验证状态');
  }
  verification.verifiedAt = new Date().toISOString();
  const records = parseCapabilityVerification(config.capabilityVerification, models, protocol);
  const saved = await prisma.apiConfig.updateMany({ where: { provider, updatedAt: config.updatedAt },
    data: { capabilityVerification: JSON.stringify({ ...records, [model]: verification }) } });
  if (!saved.count) throw new HttpError(409, '验证期间配置已改变，请用新配置重新验证');
  return verification;
}
