import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { api } from '../src/api';
import { bindInvocation, getInvocationCandidates, getInvocationState, InvocationRequestError } from '../src/features/sub2api/invocationApi';
import { useAdminStore, useUserStore } from '../src/store';

const basePath = '/config/admin/sub2api/invocation';
const signal = () => new AbortController().signal;
const originalAdapter = api.defaults.adapter;
const requests: InternalAxiosRequestConfig[] = [];
const binding = { keyId: 101, userId: 7, accountLabel: '账号 #7', keyLabel: '凭据 #101', boundAt: '2026-09-07T00:00:00Z' };
const provider = { provider: 'provider-1', label: '供应商', models: ['fixture-model'], apiProtocol: 'openai-images',
  active: true, apiKeyConfigured: true, compatible: true };
const group = { groupId: 17, groupName: '已导入分组', providers: [provider], binding };
const view = { revision: 'view-1', groups: [group] };
const candidate = { keyId: 101, userId: 7, accountLabel: '账号 #7', keyLabel: '凭据 #101', role: 'admin', status: 'active',
  available: true, reason: null, expiresAt: null, restrictedIps: false, candidateRevision: 'candidate-1' };
const metadata = { revision: 'view-1', groupId: 17, candidates: [candidate] };
const body = { revision: 'view-1', groupId: 17, keyId: 101, userId: 7, candidateRevision: 'candidate-1', confirmed: true as const, replaceExisting: false };
const secretFields = { key: 'fixture-raw-secret', apiKey: 'fixture-raw-secret', adminKey: 'fixture-raw-secret', credentials: { token: 'fixture-raw-secret' } };
let response: unknown;
beforeEach(() => {
  requests.length = 0;
  useAdminStore.setState({ token: 'fixture-admin-session', username: 'fixture-admin' });
  useUserStore.setState({ token: 'fixture-user-session', username: 'fixture-user' });
  response = view;
  api.defaults.adapter = async request => {
    requests.push(request);
    return { data: response, status: 200, statusText: 'OK', headers: {}, config: request };
  };
});
afterEach(() => { api.defaults.adapter = originalAdapter; });

describe('invocation transport projection (offline)', () => {
  it('projects the entire local view and binding without retaining unexpected credentials at any object level', async () => {
    response = { ...view, ...secretFields, groups: [{ ...group, ...secretFields,
      providers: [{ ...provider, ...secretFields }], binding: { ...binding, ...secretFields } }] };
    const requestSignal = signal();
    const result = await getInvocationState(requestSignal);
    expect(result).toEqual(view);
    expect(JSON.stringify(result)).not.toContain('fixture-raw-secret');
    expect(requests[0]).toMatchObject({ method: 'get', url: basePath, signal: requestSignal, baseURL: '/api' });
    expect(requests[0].params).toBeUndefined();
    expect(requests[0].headers.get('Authorization')).toBe('Bearer fixture-admin-session');
  });

  it('projects candidate request and response DTOs, not arbitrary extra caller or upstream properties', async () => {
    response = { ...metadata, ...secretFields, candidates: [{ ...candidate, ...secretFields }] };
    const requestSignal = signal();
    const result = await getInvocationCandidates({ revision: 'view-1', groupId: 17, ...secretFields, ...{ userId: 99 } }, requestSignal);
    expect(result).toEqual(metadata);
    expect(requests[0]).toMatchObject({ method: 'post', url: basePath + '/candidates', signal: requestSignal });
    expect(JSON.parse(requests[0].data)).toEqual({ revision: 'view-1', groupId: 17 });
    expect(requests[0].headers.get('Authorization')).toBe('Bearer fixture-admin-session');
    expect(requests[0].params).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('fixture-raw-secret');
  });

  it('binds using only selected IDs/revisions and explicit flags, and returns a projected receipt/view', async () => {
    response = { success: true, updatedProviders: ['provider-1'], view: { ...view, ...secretFields,
      groups: [{ ...group, binding: { ...binding, ...secretFields } }] }, ...secretFields };
    const requestSignal = signal();
    expect(await bindInvocation({ ...body, ...secretFields, ...{ baseUrl: 'https://never-contact.invalid', activateAll: true } }, requestSignal))
      .toEqual({ success: true, updatedProviders: ['provider-1'], view });
    expect(JSON.parse(requests[0].data)).toEqual(body);
    expect(requests[0]).toMatchObject({ method: 'post', url: basePath + '/bind', signal: requestSignal });
    expect(requests[0].params).toBeUndefined();
    expect(requests[0].headers.get('Authorization')).toBe('Bearer fixture-admin-session');
  });

  it.each([
    { ...metadata, groupId: 23 }, { ...metadata, revision: 'stale' },
    { ...metadata, candidates: [candidate, candidate] },
    { ...metadata, candidates: [{ ...candidate, available: 'yes' }] },
    { ...metadata, candidates: [{ ...candidate, expiresAt: 'not-a-date' }] },
  ])('rejects cross-group, stale, ambiguous or malformed candidate metadata %#', async data => {
    response = data;
    await expect(getInvocationCandidates({ revision: 'view-1', groupId: 17 }, signal())).rejects.toMatchObject({ kind: 'invalid' });
    expect(requests).toHaveLength(1);
  });

  it.each([
    { ...view, groups: [group, group] },
    { ...view, groups: [{ ...group, providers: [provider, provider] }] },
    { ...view, groups: [{ ...group, groupId: -1 }] },
    { ...view, groups: [{ ...group, providers: [{ ...provider, models: [{ key: 'fixture-raw-secret' }] }] }] },
    { revision: '', groups: [] },
  ])('rejects malformed or ambiguous local views rather than retaining raw DTOs %#', async data => {
    response = data;
    await expect(getInvocationState(signal())).rejects.toBeInstanceOf(InvocationRequestError);
  });

  it('rejects a success receipt for another selected account and does not retry', async () => {
    response = { success: true, updatedProviders: ['provider-1'], view: { ...view,
      groups: [{ ...group, binding: { ...binding, userId: 99 } }] } };
    await expect(bindInvocation(body, signal())).rejects.toMatchObject({ kind: 'invalid' });
    expect(requests).toHaveLength(1);
  });

  it('sanitizes thrown errors without retaining raw Axios request/response objects and never retries', async () => {
    api.defaults.adapter = async request => {
      requests.push(request);
      throw new AxiosError('fixture-raw-secret upstream trace', 'ERR_BAD_RESPONSE', request, {}, {
        config: request, status: 409, statusText: 'raw', headers: {}, data: { ...secretFields },
      });
    };
    const error = await bindInvocation(body, signal()).catch(error => error);
    expect(error).toBeInstanceOf(InvocationRequestError);
    expect(error).toMatchObject({ kind: 'request', status: 409, message: 'Invocation request failed' });
    expect(error).not.toHaveProperty('config');
    expect(error).not.toHaveProperty('response');
    expect(error).not.toHaveProperty('cause');
    expect(JSON.stringify(error)).not.toContain('fixture-raw-secret');
    expect(requests).toHaveLength(1);
  });
});
