import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserPermissions } from '../src/core/auth/contracts';

const permissions: UserPermissions = {
  canUseWorkspace: true, canUseGallery: true, canUseProductTools: false,
  canUseProductSuite: false, canUseSharedPresets: false,
};
const profile = (id: string) => ({ id, username: id, permissions });

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
});

describe('session and feature-state composition', () => {
  it('removes the previous admin credential before subscribers see an ordinary account', async () => {
    const { startWorkspaceSession, useAdminStore, useUserStore } = await import('../src/core/auth/session');
    startWorkspaceSession('old-user', 'owner', 'old-admin');
    let observedAdmin: string | null | undefined;
    const unsubscribe = useUserStore.subscribe(state => {
      if (state.token === 'registered-user') observedAdmin = useAdminStore.getState().token;
    });
    startWorkspaceSession('registered-user', 'member@example.org');
    unsubscribe();
    expect(observedAdmin).toBeNull();
    expect(JSON.parse(sessionStorage.getItem('ai-draw-admin')!).state.token).toBeNull();
  });

  it('discards an unrelated saved admin session on page reload', async () => {
    sessionStorage.setItem('ai-draw-user', JSON.stringify({ version: 2, state: { token: 'u', username: 'member' } }));
    sessionStorage.setItem('ai-draw-admin', JSON.stringify({ version: 0, state: { token: 'a', username: 'owner' } }));
    const { useUserStore, useAdminStore } = await import('../src/core/auth/session');
    expect(useUserStore.getState().token).toBe('u');
    expect(useAdminStore.getState().token).toBeNull();
  });

  it('purges legacy localStorage auth tokens so opening a new tab requires logging in again', async () => {
    localStorage.setItem('ai-draw-user', JSON.stringify({
      state: { token: 'legacy-token', username: 'alice', userId: 'alice' }, version: 2,
    }));
    localStorage.setItem('ai-draw-admin', JSON.stringify({
      state: { token: 'legacy-admin-token', username: 'alice' }, version: 0,
    }));
    const { useAdminStore, useUserStore } = await import('../src/core/auth/session');
    expect(useUserStore.getState().token).toBeNull();
    expect(useAdminStore.getState().token).toBeNull();
    expect(localStorage.getItem('ai-draw-user')).toBeNull();
    expect(localStorage.getItem('ai-draw-admin')).toBeNull();
  });

  it('does not trust a persisted owner before its current token has been validated', async () => {
    sessionStorage.setItem('ai-draw-user', JSON.stringify({
      state: { token: 'alice-token', username: 'alice', userId: 'alice' }, version: 2,
    }));
    const { useUserStore } = await import('../src/core/auth/session');
    const { registerAccountResource } = await import('../src/core/auth/accountScope');
    const activate = vi.fn();
    registerAccountResource('probe', { activate, deactivate: vi.fn() });
    expect(useUserStore.getState().userId).toBe('alice');
    expect(useUserStore.getState().permissions).toBeNull();
    expect(activate).not.toHaveBeenCalled();
    expect(useUserStore.getState().applyProfile('stale-token', profile('alice'))).toBe(false);
    expect(activate).not.toHaveBeenCalled();
    expect(useUserStore.getState().applyProfile('alice-token', profile('alice'))).toBe(true);
    expect(activate).toHaveBeenCalledExactlyOnceWith('alice');
  });

  it('catches up a lazily loaded workspace and preserves per-account version-2 storage', async () => {
    const { useUserStore } = await import('../src/core/auth/session');
    useUserStore.getState().setAuth('alice-token', 'alice');
    useUserStore.getState().applyProfile('alice-token', profile('alice'));
    const { useGenerateStore } = await import('../src/modules/workspace/state');
    useGenerateStore.getState().setParams({ prompt: 'Alice private draft', sourceImage: 'data:image/png;base64,AA==' });
    const aliceKey = 'ai-draw-workflow:account:alice';
    const saved = localStorage.getItem(aliceKey);
    expect(saved).toContain('Alice private draft');
    expect(saved).not.toContain('base64');
    expect(JSON.parse(saved!).version).toBe(2);

    useUserStore.getState().setAuth('bob-token', 'bob');
    expect(useGenerateStore.getState().params.prompt).toBe('');
    expect(localStorage.getItem(aliceKey)).toBe(saved);
    useUserStore.getState().applyProfile('bob-token', profile('bob'));
    useGenerateStore.getState().setParams({ prompt: 'Bob private draft' });
    useUserStore.getState().setAuth('alice-token-2', 'alice');
    const observed: string[] = [];
    const unsubscribe = useUserStore.subscribe(state => {
      if (state.permissions) observed.push(useGenerateStore.getState().params.prompt);
    });
    useUserStore.getState().applyProfile('alice-token-2', profile('alice'));
    unsubscribe();
    expect(observed).toEqual(['Alice private draft']);
    expect(useGenerateStore.getState().params.sourceImage).toBeUndefined();
    expect(localStorage.getItem('ai-draw-workflow:account:bob')).toContain('Bob private draft');
    useUserStore.getState().logout();
    expect(useGenerateStore.getState().params.prompt).toBe('');
    expect(localStorage.getItem(aliceKey)).toContain('Alice private draft');
  });

  it('recovers a corrupt owned payload without adopting unowned legacy data', async () => {
    localStorage.setItem('ai-draw-workflow', '{"private":"legacy data"}');
    localStorage.setItem('ai-draw-workflow:account:alice', 'not-json');
    const { useUserStore } = await import('../src/core/auth/session');
    const { useGenerateStore } = await import('../src/modules/workspace/state');
    expect(localStorage.getItem('ai-draw-workflow')).toBeNull();
    useUserStore.getState().setAuth('alice-token', 'alice');
    expect(() => useUserStore.getState().applyProfile('alice-token', profile('alice'))).not.toThrow();
    expect(useGenerateStore.getState().params.prompt).toBe('');
    useGenerateStore.getState().setParams({ prompt: 'Recovered draft' });
    expect(localStorage.getItem('ai-draw-workflow:account:alice')).toContain('Recovered draft');
  });

  it.each(['logout', 'switch'] as const)('invalidates credentials when a feature fails during %s', async action => {
    const { useUserStore } = await import('../src/core/auth/session');
    const { registerAccountResource } = await import('../src/core/auth/accountScope');
    useUserStore.getState().setAuth('alice-token', 'alice');
    useUserStore.getState().applyProfile('alice-token', profile('alice'));
    const cleanup = vi.fn(() => { throw new Error('fixture cleanup failure'); });
    registerAccountResource('broken', { activate: vi.fn(), deactivate: cleanup });
    expect(() => action === 'logout'
      ? useUserStore.getState().logout()
      : useUserStore.getState().setAuth('bob-token', 'bob')).toThrow('cleanup failed');
    expect(useUserStore.getState()).toMatchObject({ token: null, userId: null, permissions: null });
    expect(JSON.parse(sessionStorage.getItem('ai-draw-user')!).state.token).toBeNull();
  });

  it('never publishes authenticated permissions when feature activation fails', async () => {
    const { useUserStore } = await import('../src/core/auth/session');
    const { registerAccountResource } = await import('../src/core/auth/accountScope');
    registerAccountResource('broken', {
      activate: () => { throw new Error('fixture hydrate failure'); }, deactivate: vi.fn(),
    });
    useUserStore.getState().setAuth('alice-token', 'alice');
    const observed: unknown[] = [];
    const unsubscribe = useUserStore.subscribe(state => observed.push(state.permissions));
    expect(() => useUserStore.getState().applyProfile('alice-token', profile('alice'))).toThrow('hydrate failure');
    unsubscribe();
    expect(observed).toEqual([null]);
    expect(useUserStore.getState().token).toBeNull();
  });

  it('stores only the remembered username without passwords and scrubs legacy v1 password blobs', async () => {
    const {
      saveRememberedCredentials,
      loadRememberedCredentials,
      clearRememberedCredentialsForUser,
    } = await import('../src/core/auth/rememberCredentials');

    saveRememberedCredentials('alice@example.com', 'OldSecret#1');
    expect(localStorage.getItem('ai-draw-remembered-login') || '').not.toContain('OldSecret#1');
    clearRememberedCredentialsForUser('bob@example.com');
    expect(loadRememberedCredentials()).toEqual({ username: 'alice@example.com', password: '' });

    clearRememberedCredentialsForUser('ALICE@EXAMPLE.COM');
    expect(loadRememberedCredentials()).toBeNull();

    // Legacy v1 payload with obfuscated password is scrubbed to v2 username-only on load
    const nonce = new Uint8Array(16).fill(7);
    const mask = (text: string) => {
      const bytes = new TextEncoder().encode(text);
      const out = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i += 1) out[i] = bytes[i] ^ (nonce[i % nonce.length] ^ ((i * 31 + 17) & 0xff));
      return btoa(String.fromCharCode(...out));
    };
    localStorage.setItem('ai-draw-remembered-login', JSON.stringify({
      v: 1,
      n: btoa(String.fromCharCode(...nonce)),
      u: mask('legacy@example.com'),
      p: mask('LegacySecret#9'),
    }));
    expect(loadRememberedCredentials()).toEqual({ username: 'legacy@example.com', password: '' });
    const migrated = JSON.parse(localStorage.getItem('ai-draw-remembered-login') || '{}');
    expect(migrated).toEqual({ v: 2, u: 'legacy@example.com' });
  });
});
