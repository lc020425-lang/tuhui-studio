import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InternalAxiosRequestConfig } from 'axios';
import { api, getSub2ApiSyncConfig, importSub2ApiModel, syncSub2ApiModels } from '../src/api';

const originalAdapter = api.defaults.adapter;
const requests: InternalAxiosRequestConfig[] = [];
const config = {
  baseUrl: 'https://sub2api.invalid', adminKey: '', adminKeyConfigured: true, revision: 'revision-one',
  models: ['fixture-model'], catalog: [{ id: 'binding-one', groupId: 17, groupName: '测试分组', model: 'fixture-model',
    suggestedGroup: 'language', source: 'admin-group-candidates', availability: 'unverified' }],
  lastSyncedAt: '2026-09-06T00:00:00.000Z', warnings: [], catalogCurrent: true,
};

beforeEach(() => {
  requests.length = 0;
  api.defaults.adapter = async request => {
    requests.push(request);
    const data = request.url?.endsWith('/import')
      ? { success: true, group: 'language', model: 'fixture-model', provider: 'fixture-provider', requiresApiKey: true, isActive: false, alreadyImported: false }
      : request.url?.endsWith('/sync') ? { ...config, success: true, activeGroupCount: 2, failedGroupCount: 0 } : config;
    return { data, status: 200, statusText: 'OK', headers: {}, config: request };
  };
});
afterEach(() => { api.defaults.adapter = originalAdapter; vi.restoreAllMocks(); });

describe('Sub2API local transport contract (no upstream requests)', () => {
  it('reads the candidate catalog with a view-owned cancellation signal', async () => {
    const signal = new AbortController().signal;
    expect(await getSub2ApiSyncConfig(signal)).toEqual(config);
    expect(requests[0]).toMatchObject({ method: 'get', url: '/config/admin/sub2api', baseURL: '/api', signal });
    expect(requests[0].params).toBeUndefined();
  });

  it('syncs only Base URL, administrator key and revision, never a legacy user ID', async () => {
    const signal = new AbortController().signal;
    const result = await syncSub2ApiModels({
      baseUrl: config.baseUrl, apiKey: 'fixture-only-admin-key', revision: config.revision,
      ...{ userId: 99, adminKey: 'must-not-be-forwarded', isActive: true },
    }, signal);
    expect(requests[0]).toMatchObject({ method: 'post', url: '/config/admin/sub2api/sync', signal });
    expect(JSON.parse(requests[0].data)).toEqual({ baseUrl: config.baseUrl, apiKey: 'fixture-only-admin-key', revision: config.revision });
    expect(requests[0].params).toBeUndefined();
    expect(requests[0].url).not.toContain('fixture-only-admin-key');
    expect(result).toMatchObject({ ...config, success: true, activeGroupCount: 2, failedGroupCount: 0 });
  });

  it('imports a revision-bound draft with only the existing explicit capability fields', async () => {
    const signal = new AbortController().signal;
    const payload = {
      bindingId: 'binding-one', revision: config.revision, group: 'language' as const, apiProtocol: 'openai-messages' as const,
      textToImage: false, imageToImage: false, strength: false, textToVideo: false, imageToVideo: false, keyframes: false,
    };
    const result = await importSub2ApiModel({ ...payload, ...{ apiKey: 'fixture-admin-key', adminKey: 'fixture-admin-key', userId: 99, isActive: true } }, signal);
    expect(requests[0]).toMatchObject({ method: 'post', url: '/config/admin/sub2api/import', signal });
    expect(JSON.parse(requests[0].data)).toEqual(payload);
    expect(requests[0].params).toBeUndefined();
    expect(result).toMatchObject({ requiresApiKey: true, isActive: false, alreadyImported: false });
  });
});
