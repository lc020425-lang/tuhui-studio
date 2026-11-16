import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forceReLogin } from '../src/api';
import { useGenerateStore, useUserStore } from '../src/store';
import { authStorage } from '../src/store/browserStorage';

const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  useUserStore.getState().logout();
  vi.stubGlobal('window', {
    localStorage,
    sessionStorage,
    location: { pathname: '/workspace', search: '?task=1', hash: '', href: '/workspace?task=1' },
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function blockLocalWrites() {
  const original = Storage.prototype.setItem;
  return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
    if (this === localStorage) throw new DOMException('Test quota exceeded', 'QuotaExceededError');
    original.call(this, name, value);
  });
}

describe('authentication when browser storage cannot be written', () => {
  it('still redirects on 401 and removes the expired credential without deleting saved tasks', () => {
    useUserStore.getState().setAuth('expired-fixture', 'alice');
    localStorage.setItem('ai-draw-workflow:account:alice', 'saved-task-fixture');
    blockLocalWrites();
    expect(() => forceReLogin('user', 'expired-fixture')).not.toThrow();
    expect(useUserStore.getState().token).toBeNull();
    expect(localStorage.getItem('ai-draw-user')).toBeNull();
    expect(localStorage.getItem('ai-draw-workflow:account:alice')).toBe('saved-task-fixture');
    expect(window.location.href).toBe('/login?reason=session_expired&redirect=%2Fworkspace%3Ftask%3D1');
  });

  it('saves the new session in tab storage and reads it back when local writes fail', () => {
    useUserStore.getState().setAuth('old-fixture', 'alice');
    blockLocalWrites();
    expect(() => useUserStore.getState().setAuth('new-fixture', 'alice')).not.toThrow();
    expect(useUserStore.getState().token).toBe('new-fixture');
    expect(JSON.parse(authStorage.getItem('ai-draw-user')!).state.token).toBe('new-fixture');
    expect(localStorage.getItem('ai-draw-user')).toBeNull();
  });

  it('returns to local persistence when it becomes available and discards the tab fallback', () => {
    const blocked = blockLocalWrites();
    useUserStore.getState().setAuth('fallback-fixture', 'alice');
    blocked.mockRestore();
    useUserStore.getState().setAuth('recovered-fixture', 'alice');
    expect(sessionStorage.getItem('ai-draw-auth-session:ai-draw-user')).toBeNull();
    expect(JSON.parse(localStorage.getItem('ai-draw-user')!).state.token).toBe('recovered-fixture');
  });

  it('lets a tab fallback override an old credential if the browser also refuses its removal', () => {
    useUserStore.getState().setAuth('old-fixture', 'alice');
    blockLocalWrites();
    const remove = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, name) {
      if (this === localStorage) throw new DOMException('Test removal blocked', 'SecurityError');
      remove.call(this, name);
    });
    forceReLogin('user', 'old-fixture');
    expect(JSON.parse(localStorage.getItem('ai-draw-user')!).state.token).toBe('old-fixture');
    expect(JSON.parse(authStorage.getItem('ai-draw-user')!).state.token).toBeNull();
  });

  it('keeps login and logout usable in memory if both storage areas reject writes', () => {
    useUserStore.getState().setAuth('old-fixture', 'alice');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Test storage blocked', 'SecurityError'); });
    expect(() => forceReLogin('user', 'old-fixture')).not.toThrow();
    expect(window.location.href).toContain('/login?reason=session_expired');
    expect(() => useUserStore.getState().setAuth('new-fixture', 'alice')).not.toThrow();
    expect(useUserStore.getState().token).toBe('new-fixture');
  });

  it('still permits login when the browser blocks access to both storage objects', () => {
    const blocked = { location: window.location };
    for (const type of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(blocked, type, { get() { throw new DOMException('Test storage access blocked', 'SecurityError'); } });
    }
    vi.stubGlobal('window', blocked);
    expect(() => useUserStore.getState().setAuth('memory-fixture', 'alice')).not.toThrow();
    expect(useUserStore.getState().token).toBe('memory-fixture');
    expect(() => forceReLogin('user', 'memory-fixture')).not.toThrow();
    expect(useUserStore.getState().token).toBeNull();
    expect(window.location.href).toContain('/login?reason=session_expired');
  });

  it('keeps workflow edits usable and retains the last saved draft when persistence fails', () => {
    useUserStore.getState().setAuth('current-fixture', 'alice');
    useUserStore.getState().applyProfile('current-fixture', { id: 'alice', username: 'alice', permissions });
    const key = 'ai-draw-workflow:account:alice';
    const before = localStorage.getItem(key);
    blockLocalWrites();
    expect(() => useGenerateStore.getState().setParams({ prompt: 'unsaved draft fixture' })).not.toThrow();
    expect(useGenerateStore.getState().params.prompt).toBe('unsaved draft fixture');
    expect(localStorage.getItem(key)).toBe(before);
  });
});
