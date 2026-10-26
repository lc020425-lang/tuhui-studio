import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAdminStore, useUserStore } from '../src/store';

const adapter = vi.fn<(config: InternalAxiosRequestConfig) => Promise<AxiosResponse>>();
const originalAdapter = axios.defaults.adapter;
let api: typeof import('../src/api');

function response(config: InternalAxiosRequestConfig, data: unknown, status = 200): AxiosResponse {
  return { config, data, status, statusText: String(status), headers: {} };
}
function rejected(config: InternalAxiosRequestConfig, status = 401, data = { error: 'Session expired' }) {
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, {}, response(config, data, status));
}

beforeAll(async () => {
  axios.defaults.adapter = config => adapter(config);
  api = await import('../src/api');
});
afterAll(() => { axios.defaults.adapter = originalAdapter; });
beforeEach(() => {
  adapter.mockReset();
  useAdminStore.getState().logout();
  useUserStore.getState().logout();
  vi.stubGlobal('window', {
    localStorage,
    location: { pathname: '/workspace', search: '?task=1', hash: '', href: '/workspace?task=1' },
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('production axios session interception', () => {
  it('ignores a late user 401 after switching accounts, using the actual request Authorization', async () => {
    useUserStore.getState().setAuth('user-old', 'old');
    let fail!: () => void;
    adapter.mockImplementation(config => new Promise((_resolve, reject) => {
      expect(config.headers.get('Authorization')).toBe('Bearer user-old');
      fail = () => reject(rejected(config));
    }));
    const result = api.getCurrentUser().catch(error => error);
    await vi.waitFor(() => expect(adapter).toHaveBeenCalledOnce());
    useUserStore.getState().setAuth('user-new', 'new');
    fail();
    expect((await result).message).toBe('Session expired');
    expect(useUserStore.getState().token).toBe('user-new');
    expect(window.location.href).toBe('/workspace?task=1');
  });

  it.each([
    ['admin', () => api.getDashboard()],
    ['config', () => api.getAdminProviders()],
    ['prompts', () => api.getAdminPromptLibrarySources()],
    ['agent', () => api.getAdminSkills()],
    ['platforms', () => api.getAdminCommercePlatforms()],
    ['password', () => api.changeAdminPassword('old', 'new')],
  ])('ignores late %s admin 401s without clearing either new session', async (_name, request) => {
    useAdminStore.getState().setAuth('admin-old', 'old');
    useUserStore.getState().setAuth('user-new', 'new');
    let fail!: () => void;
    adapter.mockImplementation(config => new Promise((_resolve, reject) => {
      expect(config.headers.get('Authorization')).toBe('Bearer admin-old');
      fail = () => reject(rejected(config));
    }));
    const result = request().catch(error => error);
    await vi.waitFor(() => expect(adapter).toHaveBeenCalledOnce());
    useAdminStore.getState().setAuth('admin-new', 'new');
    fail();
    await result;
    expect(useAdminStore.getState().token).toBe('admin-new');
    expect(useUserStore.getState().token).toBe('user-new');
    expect(window.location.href).toBe('/workspace?task=1');
  });

  it('expires only the matching admin session and takes a signed-in user to no-access', async () => {
    window.location.pathname = '/admin/dashboard';
    useAdminStore.getState().setAuth('admin-expired', 'admin');
    useUserStore.getState().setAuth('user-current', 'user');
    adapter.mockImplementation(config => Promise.reject(rejected(config)));
    await expect(api.getDashboard()).rejects.toThrow('Session expired');
    expect(useAdminStore.getState().token).toBeNull();
    expect(useUserStore.getState().token).toBe('user-current');
    expect(window.location.href).toBe('/no-access');
  });

  it('keeps the current user page when an admin request expires outside admin routes', async () => {
    useAdminStore.getState().setAuth('admin-expired', 'admin');
    useUserStore.getState().setAuth('user-current', 'user');
    adapter.mockImplementation(config => Promise.reject(rejected(config)));
    await expect(api.getDashboard()).rejects.toThrow();
    expect(useAdminStore.getState().token).toBeNull();
    expect(useUserStore.getState().token).toBe('user-current');
    expect(window.location.href).toBe('/workspace?task=1');
  });

  it('expires a matching user token without clearing an independent admin token', async () => {
    window.location.pathname = '/admin/dashboard';
    useUserStore.getState().setAuth('user-expired', 'user');
    useAdminStore.getState().setAuth('admin-current', 'admin');
    adapter.mockImplementation(config => Promise.reject(rejected(config)));
    await expect(api.getCurrentUser()).rejects.toThrow();
    expect(useUserStore.getState().token).toBeNull();
    expect(useAdminStore.getState().token).toBe('admin-current');
  });

  it('preserves the internal redirect for a current expired user session', async () => {
    useUserStore.getState().setAuth('user-expired', 'user');
    adapter.mockImplementation(config => Promise.reject(rejected(config)));
    await expect(api.getCurrentUser()).rejects.toThrow();
    expect(useUserStore.getState().token).toBeNull();
    expect(window.location.href).toBe('/login?redirect=%2Fworkspace%3Ftask%3D1');
  });

  it('does not clear sessions or redirect on login failures or requests without Authorization', async () => {
    useUserStore.getState().setAuth('user-current', 'user');
    useAdminStore.getState().setAuth('admin-current', 'admin');
    adapter.mockImplementation(config => Promise.reject(rejected(config)));
    await expect(api.userLogin('name', 'wrong')).rejects.toThrow();
    await expect(api.login('admin', 'wrong')).rejects.toThrow();
    expect(useUserStore.getState().token).toBe('user-current');
    expect(useAdminStore.getState().token).toBe('admin-current');
    useAdminStore.getState().logout();
    await expect(api.getDashboard()).rejects.toThrow();
    expect(useUserStore.getState().token).toBe('user-current');
    expect(window.location.href).toBe('/workspace?task=1');
  });
});

describe('profile PATCH contract', () => {
  it('sends only explicitly supplied editable fields and preserves null for clearing', async () => {
    adapter.mockImplementation(config => Promise.resolve(response(config, {
      id: 'u1', username: 'user', displayName: 'Edited', email: null,
    })));
    const result = await api.updateUserProfile({ displayName: 'Edited' });
    expect(adapter.mock.calls[0][0].url).toBe('/user-auth/profile');
    expect(adapter.mock.calls[0][0].method).toBe('patch');
    expect(JSON.parse(adapter.mock.calls[0][0].data)).toEqual({ displayName: 'Edited' });
    expect(result.email).toBeNull();
    await api.updateUserProfile({ email: null });
    expect(JSON.parse(adapter.mock.calls[1][0].data)).toEqual({ email: null });
  });

  it('keeps backend empty-body validation visible to the caller', async () => {
    adapter.mockImplementation(config => Promise.reject(rejected(config, 400, { error: 'Provide displayName and/or email' })));
    await expect(api.updateUserProfile({})).rejects.toThrow('Provide displayName and/or email');
    expect(JSON.parse(adapter.mock.calls[0][0].data)).toEqual({});
  });
});

describe('runtime status session selection', () => {
  it.each([[null, 'admin-only'], ['user-current', 'user-current']] as const)('uses the correct status token with user token %s', async (user, expected) => {
    useAdminStore.getState().setAuth('admin-only', 'admin');
    if (user) useUserStore.getState().setAuth(user, 'user');
    adapter.mockImplementation(config => Promise.resolve(response(config, {})));
    await api.getRuntimeStatus();
    expect(adapter.mock.calls[0][0].headers.get('Authorization')).toBe('Bearer ' + expected);
  });
  it('does not attach an admin token to an unrelated user API', async () => {
    useAdminStore.getState().setAuth('admin-only', 'admin');
    adapter.mockImplementation(config => Promise.resolve(response(config, {})));
    await api.getCurrentUser();
    expect(adapter.mock.calls[0][0].headers.get('Authorization')).toBeUndefined();
  });
});
