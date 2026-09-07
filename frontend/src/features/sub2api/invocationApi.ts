import axios from 'axios';
import { api } from '../../api';

export interface InvocationProvider {
  provider: string;
  label: string;
  models: string[];
  apiProtocol: string;
  active: boolean;
  apiKeyConfigured: boolean;
  compatible: boolean;
}
export interface InvocationBinding {
  keyId: number;
  userId: number;
  accountLabel: string;
  keyLabel: string;
  boundAt: string;
}
export interface InvocationGroup {
  groupId: number;
  groupName: string;
  providers: InvocationProvider[];
  binding: InvocationBinding | null;
}
export interface InvocationView { revision: string; groups: InvocationGroup[] }
export interface InvocationCandidate {
  keyId: number;
  userId: number;
  accountLabel: string;
  keyLabel: string;
  role: string;
  status: string;
  available: boolean;
  reason: string | null;
  expiresAt: string | null;
  restrictedIps: boolean;
  candidateRevision: string;
}
export interface InvocationCandidates { revision: string; groupId: number; candidates: InvocationCandidate[] }
export interface BindInvocation {
  revision: string;
  groupId: number;
  keyId: number;
  userId: number;
  candidateRevision: string;
  confirmed: true;
  replaceExisting: boolean;
}
export interface InvocationBindResult { success: true; updatedProviders: string[]; view: InvocationView }
export type OnSub2ApiBound = (result: InvocationBindResult, groupId: number, isCurrent: () => boolean) => void | Promise<void>;

/** No response, request config, upstream message or credential escapes this boundary. */
export class InvocationRequestError extends Error {
  constructor(readonly kind: 'request' | 'invalid', readonly status?: number) {
    super(kind === 'invalid' ? 'Invalid invocation metadata' : 'Invocation request failed');
  }
}
const path = '/config/admin/sub2api/invocation';
const invalid = (): never => { throw new InvocationRequestError('invalid'); };
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
const text = (value: unknown): string => typeof value === 'string' ? value : invalid();
const identifier = (value: unknown): number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : invalid();
const bool = (value: unknown): boolean => typeof value === 'boolean' ? value : invalid();
const revisionOf = (value: unknown): string => typeof value === 'string' && value.length > 0 ? value : invalid();
const dateOf = (value: unknown): string => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : invalid();
const nullableText = (value: unknown): string | null => value === null ? null : text(value);
function list<T>(value: unknown, project: (entry: unknown) => T): T[] {
  return Array.isArray(value) ? value.map(project) : invalid();
}
function unique<T>(values: T[], identity: (entry: T) => string | number): T[] {
  if (new Set(values.map(identity)).size !== values.length) invalid();
  return values;
}
function checkedProvider(value: unknown): InvocationProvider {
  const data = record(value);
  return { provider: revisionOf(data.provider), label: text(data.label), models: list(data.models, text),
    apiProtocol: text(data.apiProtocol), active: bool(data.active), apiKeyConfigured: bool(data.apiKeyConfigured), compatible: bool(data.compatible) };
}
function checkedBinding(value: unknown): InvocationBinding | null {
  if (value === null) return null;
  const data = record(value);
  return { keyId: identifier(data.keyId), userId: identifier(data.userId), accountLabel: text(data.accountLabel),
    keyLabel: text(data.keyLabel), boundAt: dateOf(data.boundAt) };
}
function checkedView(value: unknown): InvocationView {
  const data = record(value);
  // Project every level, including arrays. Unexpected apiKey/key/adminKey fields are never retained.
  return { revision: revisionOf(data.revision), groups: unique(list(data.groups, value => {
    const group = record(value);
    return { groupId: identifier(group.groupId), groupName: text(group.groupName),
      providers: unique(list(group.providers, checkedProvider), provider => provider.provider), binding: checkedBinding(group.binding) };
  }), group => group.groupId) };
}
function checkedCandidate(value: unknown): InvocationCandidate {
  const data = record(value);
  return { keyId: identifier(data.keyId), userId: identifier(data.userId), accountLabel: text(data.accountLabel), keyLabel: text(data.keyLabel),
    role: text(data.role), status: text(data.status), available: bool(data.available), reason: nullableText(data.reason),
    expiresAt: data.expiresAt === null ? null : dateOf(data.expiresAt), restrictedIps: bool(data.restrictedIps), candidateRevision: revisionOf(data.candidateRevision) };
}
async function safe<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (error instanceof InvocationRequestError) throw error;
    throw new InvocationRequestError('request', axios.isAxiosError(error) ? error.response?.status : undefined);
  }
}

// The shared api interceptor selects the current administrator token for /config/admin/ paths.
// Use relative local paths only; credentials are never supplied as query parameters.
export function getInvocationState(signal: AbortSignal): Promise<InvocationView> {
  return safe(async () => checkedView((await api.get<unknown>(path, { signal })).data));
}
export function getInvocationCandidates(body: { revision: string; groupId: number }, signal: AbortSignal): Promise<InvocationCandidates> {
  const { revision, groupId } = body;
  return safe(async () => {
    const data = record((await api.post<unknown>(`${path}/candidates`, { revision, groupId }, { signal })).data);
    const result = { revision: revisionOf(data.revision), groupId: identifier(data.groupId),
      candidates: unique(list(data.candidates, checkedCandidate), candidate => `${candidate.userId}:${candidate.keyId}`) };
    if (result.revision !== revision || result.groupId !== groupId) invalid();
    return result;
  });
}
export function bindInvocation(body: BindInvocation, signal: AbortSignal): Promise<InvocationBindResult> {
  const { revision, groupId, keyId, userId, candidateRevision, confirmed, replaceExisting } = body;
  return safe(async () => {
    const data = record((await api.post<unknown>(`${path}/bind`, {
      revision, groupId, keyId, userId, candidateRevision, confirmed, replaceExisting,
    }, { signal })).data);
    if (data.success !== true) invalid();
    const view = checkedView(data.view);
    const updatedProviders = unique(list(data.updatedProviders, text), value => value);
    const group = view.groups.find(group => group.groupId === groupId);
    if (!group || group.binding?.keyId !== keyId || group.binding.userId !== userId
      || updatedProviders.some(id => !group.providers.some(provider => provider.provider === id))) invalid();
    return { success: true, updatedProviders, view };
  });
}
