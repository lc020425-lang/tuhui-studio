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
  it.each([
    ['user', () => api.getCurrentUser(), 'user-old'],
    ['health', () => api.getServiceHealth(), 'user-old'],
    ['admin', () => api.getDashboard(), 'admin-old'],
  ] as const)('captures the calling %s session before a synchronous account switch', async (_kind, request, expected) => {
    useUserStore.getState().setAuth('user-old', 'alice');
    useAdminStore.getState().setAuth('admin-old', 'alice');
    adapter.mockImplementation(config => Promise.resolve(response(config, {})));
    const pending = request();
    // No microtask gap: queued interceptors must not substitute Bob's credentials.
    useUserStore.getState().setAuth('user-new', 'bob');
    useAdminStore.getState().setAuth('admin-new', 'bob');
    await pending;
    expect(adapter.mock.calls[0][0].headers.get('Authorization')).toBe('Bearer ' + expected);
  });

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
    expect(window.location.href).toBe('/no-access?reason=admin_session_expired');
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
    expect(window.location.href).toBe('/login?reason=session_expired&redirect=%2Fworkspace%3Ftask%3D1');
  });

  it('forces a re-login when a protected request returns 401 without a usable Authorization header', async () => {
    useUserStore.getState().setAuth('user-current', 'user');
    adapter.mockImplementation(config => {
      config.headers.delete('Authorization');
      return Promise.reject(rejected(config));
    });
    await expect(api.getCurrentUser()).rejects.toThrow();
    expect(useUserStore.getState().token).toBeNull();
    expect(window.location.href).toBe('/login?reason=session_expired&redirect=%2Fworkspace%3Ftask%3D1');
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

describe('managed account deletion contract', () => {
  const userId = 'f484815e-6f3b-4f46-9aeb-0f50a5d98a01';
  const receiverId = '7ddf9d74-e31c-434f-a9fd-b6cbdf15be02';

  beforeEach(() => {
    useAdminStore.getState().setAuth('admin-current', 'admin');
    useUserStore.getState().setAuth('ordinary-user', 'user');
  });

  it('sends private account notes only to the admin route using the admin session', async () => {
    const data = { userId, adminNote: '仅管理员可见', updatedAt: '2026-10-27T01:00:00Z' };
    adapter.mockImplementation(config => Promise.resolve(response(config, data)));
    expect(await api.updateManagedUserNote(userId, data.adminNote)).toEqual(data);
    const config = adapter.mock.calls[0][0];
    expect(config.method).toBe('put');
    expect(config.url).toBe(`/admin/users/${userId}/note`);
    expect(JSON.parse(config.data)).toEqual({ note: data.adminNote });
    expect(config.headers.get('Authorization')).toBe('Bearer admin-current');
  });

  it('preserves DELETE without transfer parameters and uses the administrator token', async () => {
    adapter.mockImplementation(config => Promise.resolve(response(config, { success: true, username: 'alpha', retainedImages: 2 })));
    expect(await api.deleteManagedUser(userId)).toEqual({ success: true, username: 'alpha', retainedImages: 2 });
    const config = adapter.mock.calls[0][0];
    expect(config.method).toBe('delete');
    expect(config.url).toBe(`/admin/users/${userId}`);
    expect(config.params).toBeUndefined();
    expect(config.headers.get('Authorization')).toBe('Bearer admin-current');
  });

  it('sends only the explicitly supplied transfer receiver as a DELETE query parameter', async () => {
    adapter.mockImplementation(config => Promise.resolve(response(config, { success: true, username: 'alpha', retainedImages: 2 })));
    await api.deleteManagedUser(userId, receiverId);
    const config = adapter.mock.calls[0][0];
    expect(config.method).toBe('delete');
    expect(config.url).toBe(`/admin/users/${userId}`);
    expect(config.params).toEqual({ transferToUserId: receiverId });
    expect(config.data).toBeUndefined();
    expect(config.headers.get('Authorization')).toBe('Bearer admin-current');
  });

  it('loads receiver options with a trimmed search and administrator token', async () => {
    const data = { references: { projects: 2, schemes: 3 }, candidates: [{ id: receiverId, username: 'beta' }], hasMore: false };
    adapter.mockImplementation(config => Promise.resolve(response(config, data)));
    expect(await api.getManagedUserDeletionOptions(userId, ' beta ')).toEqual(data);
    const config = adapter.mock.calls[0][0];
    expect(config.method).toBe('get');
    expect(config.url).toBe(`/admin/users/${userId}/deletion-options`);
    expect(config.params).toEqual({ search: 'beta' });
    expect(config.headers.get('Authorization')).toBe('Bearer admin-current');
    await api.getManagedUserDeletionOptions(userId);
    expect(adapter.mock.calls[1][0].params).toBeUndefined();
  });

  it('preserves the transfer-required code and reference counts when DELETE returns 409', async () => {
    const data = { error: '请先移交关联项目与创作方案', code: 'ACCOUNT_TRANSFER_REQUIRED', references: { projects: 2, schemes: 3 } };
    adapter.mockImplementation(config => Promise.reject(rejected(config, 409, data)));
    const error = await api.deleteManagedUser(userId).catch(cause => cause);
    expect(error.message).toBe(data.error);
    expect(error.response.data).toEqual(data);
    expect(useAdminStore.getState().token).toBe('admin-current');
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
