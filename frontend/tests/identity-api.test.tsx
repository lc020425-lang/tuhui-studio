import axios, { AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { useAdminStore, useUserStore } from '../src/store';
import * as identity from '../src/features/identity/api';

const requests: InternalAxiosRequestConfig[] = [];
const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
  requests.push(config);
  return { data: { items: [] }, status: 200, statusText: 'OK', headers: {}, config };
});
const originalAdapter = api.defaults.adapter;

beforeEach(() => {
  requests.length = 0;
  api.defaults.adapter = adapter;
  useUserStore.getState().setAuth('fixture-user-session', 'owner');
  useAdminStore.getState().setAuth('fixture-legacy-admin-session', 'owner');
});
afterEach(() => {
  api.defaults.adapter = originalAdapter;
  useUserStore.getState().logout();
  useAdminStore.getState().logout();
  vi.restoreAllMocks();
});

describe('identity transport contracts', () => {
  it('pages members with a cancellation signal and the unified user JWT, not the legacy admin JWT', async () => {
    const signal = new AbortController().signal;
    await identity.listMembers(2, signal);
    const request = requests[0];
    expect(request.url).toBe('/identity/members');
    expect(request.baseURL).toBe('/api');
    expect(request.params).toEqual({ page: 2, pageSize: 30 });
    expect(request.signal).toBe(signal);
    expect(request.headers.get('Authorization') === 'Bearer fixture-user-session').toBe(true);
  });

  it('patches only explicit member fields with their optimistic revision and safely encodes identifiers', async () => {
    await identity.updateMember('member/one', { revision: 7, roles: ['designer', 'reviewer'], isActive: false });
    expect(requests[0].method).toBe('patch');
    expect(requests[0].url).toBe('/identity/members/member%2Fone');
    expect(JSON.parse(requests[0].data)).toEqual({ revision: 7, roles: ['designer', 'reviewer'], isActive: false });
  });

  it('uses the real invitation list/create/revoke routes and role/expiry payload', async () => {
    await identity.listInvitations();
    await identity.createInvitation({ roles: ['operator', 'designer'], expiresInHours: 168 });
    await identity.revokeInvitation('invite/one');
    expect(requests.map(item => [item.method, item.url])).toEqual([
      ['get', '/identity/invitations'], ['post', '/identity/invitations'], ['post', '/identity/invitations/invite%2Fone/revoke'],
    ]);
    expect(JSON.parse(requests[1].data)).toEqual({ roles: ['operator', 'designer'], expiresInHours: 168 });
  });

  it('public requests omit Authorization, XSRF and browser credentials and never put invitation secrets in URLs', async () => {
    // Intercept the actual isolated Axios instance, leaving its production config intact.
    // Capturing create is needed because public credentials must never use shared api.
    const create = vi.spyOn(axios, 'create');
    vi.resetModules();
    const fresh = await import('../src/features/identity/api');
    const publicCall = create.mock.results.find(result => result.type === 'return'
      && result.value.defaults.adapter === 'fetch');
    expect(Boolean(publicCall)).toBe(true);
    const client = publicCall!.value;
    expect(client.defaults.baseURL).toBe('/api');
    expect(client.defaults.withCredentials).toBe(false);
    expect(client.defaults.withXSRFToken).toBe(false);
    expect(client.defaults.fetchOptions.credentials).toBe('omit');
    const captured: InternalAxiosRequestConfig[] = [];
    client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      captured.push(config);
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
    };
    await fresh.previewInvitation('fixture-invitation');
    await fresh.acceptInvitation({ token: 'fixture-invitation', username: 'new.member', password: 'fixture-password' });
    expect(captured.map(item => [item.method, item.url])).toEqual([
      ['post', '/identity/invitations/preview'], ['post', '/identity/invitations/accept'],
    ]);
    for (const request of captured) {
      const headers = AxiosHeaders.from(request.headers).toJSON();
      expect(Object.keys(headers).some(key => /authorization|xsrf|cookie/i.test(key))).toBe(false);
      expect(request.params).toBeUndefined();
    }
    expect(Object.keys(JSON.parse(captured[0].data))).toEqual(['token']);
    expect(Object.keys(JSON.parse(captured[1].data)).sort()).toEqual(['password', 'token', 'username']);
    expect(requests).toHaveLength(0);
  });

  it('actually builds browser Fetch requests with credentials omitted, no-store caching and no referrer', async () => {
    const create = vi.spyOn(axios, 'create');
    vi.resetModules();
    const fresh = await import('../src/features/identity/api');
    const client = create.mock.results.find(result => result.type === 'return' && result.value.defaults.adapter === 'fetch')!.value;
    const NativeRequest = globalThis.Request;
    // Node's Request does not resolve relative browser URLs; supply only that browser behavior.
    class BrowserRequest extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === 'string' ? new URL(input, window.location.origin) : input, init);
      }
    }
    const sent: Request[] = [];
    client.defaults.env = {
      ...client.defaults.env, Request: BrowserRequest,
      fetch: async (request: Request) => {
        sent.push(request);
        return new Response(JSON.stringify({ roles: ['designer'], expiresAt: '2099-01-01T00:00:00Z' }), {
          status: 201, headers: { 'Content-Type': 'application/json' },
        });
      },
    };
    await fresh.previewInvitation('synthetic-public-invitation');
    await fresh.acceptInvitation({ token: 'synthetic-public-invitation', username: 'new.member', password: 'synthetic-password' });
    expect(sent).toHaveLength(2);
    for (const request of sent) {
      expect(request.credentials).toBe('omit');
      expect(request.cache).toBe('no-store');
      expect(request.referrerPolicy).toBe('no-referrer');
      expect(request.headers.has('authorization')).toBe(false);
      expect(request.headers.has('cookie')).toBe(false);
      const url = new URL(request.url);
      expect(url.origin).toBe(window.location.origin);
      expect(url.search).toBe(''); expect(url.hash).toBe('');
      expect(request.method).toBe('POST');
    }
    expect(Object.keys(JSON.parse(await sent[1].text())).sort()).toEqual(['password', 'token', 'username']);
    expect(requests).toHaveLength(0);
  });
});
