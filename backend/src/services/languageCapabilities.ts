import { HttpError } from '../utils/httpError';
import type { CapabilityVerification, ModelCapabilities } from './aiProviders/types';

export interface LanguageRouteCapabilities {
  capabilities?: ModelCapabilities;
  capabilityVerification?: CapabilityVerification;
}
export function unverifiedCapability(protocol: string): CapabilityVerification {
  return { status: 'unverified', verifiedAt: null, checkedActions: [], protocol, errorCode: null };
}

export function parseCapabilityVerification(value: string | null | undefined, models: string[], protocol: string): Record<string, CapabilityVerification> {
  let parsed: unknown;
  try { parsed = value ? JSON.parse(value) : {}; } catch { parsed = {}; }
  const records = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  return Object.fromEntries(models.map(model => {
    const raw = records[model];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [model, unverifiedCapability(protocol)];
    const record = raw as Record<string, unknown>;
    if (!['verified', 'unsupported', 'unverified'].includes(String(record.status)) || record.protocol !== protocol) return [model, unverifiedCapability(protocol)];
    const verifiedAt = typeof record.verifiedAt === 'string' && Number.isFinite(Date.parse(record.verifiedAt)) ? record.verifiedAt : null;
    if (record.status === 'verified' && !verifiedAt) return [model, unverifiedCapability(protocol)];
    return [model, { status: record.status as CapabilityVerification['status'], verifiedAt, checkedActions: Array.isArray(record.checkedActions) ? record.checkedActions.filter((action): action is string => typeof action === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(action)) : [], protocol, errorCode: typeof record.errorCode === 'string' && /^[A-Z0-9_-]{1,80}$/i.test(record.errorCode) ? record.errorCode : null, ...(record.source === 'manual' ? { source: 'manual' as const } : {}) }];
  }));
}

export function verifiedNativeWebSearch(protocol: string, route: LanguageRouteCapabilities): boolean {
  const verification = route.capabilityVerification;
  return ['openai-messages', 'openai-responses'].includes(protocol)
    && route.capabilities?.nativeWebSearch === true
    && verification?.status === 'verified'
    && verification.protocol === protocol
    && Boolean(verification.verifiedAt)
    && verification.checkedActions.includes('web_search');
}

/** 管理员可保存明确验证记录；列表连通入口绝不调用本函数生成 verified。 */
export function configuredVerification(value: unknown, models: string[], protocol: string): Record<string, CapabilityVerification> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '能力验证记录必须按模型配置');
  const parsed = parseCapabilityVerification(JSON.stringify(value), models, protocol);
  for (const model of models) {
    const raw = (value as Record<string, unknown>)[model];
    if (!raw || typeof raw !== 'object') continue;
    const record = raw as Record<string, unknown>;
    if (!['verified', 'unsupported', 'unverified'].includes(String(record.status)) || record.protocol !== protocol || (record.status === 'verified' && !parsed[model].verifiedAt)) throw new HttpError(400, '能力验证状态、协议或时间不合法');
  }
  return Object.fromEntries(Object.entries(parsed).map(([model, entry]) => [model, entry.status === 'unverified' ? entry : { ...entry, source: 'manual' as const }]));
}
