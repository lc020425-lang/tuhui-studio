import type { StateStorage } from 'zustand/middleware';

function safeStorage(type: 'localStorage' | 'sessionStorage') {
  return {
    getItem(name: string): string | null {
      try { return window[type].getItem(name); } catch { return null; }
    },
    setItem(name: string, value: string): void {
      try { window[type].setItem(name, value); } catch { /* Keep the in-memory state usable. */ }
    },
    removeItem(name: string): void {
      try { window[type].removeItem(name); } catch { /* Browser storage may be unavailable. */ }
    },
  } satisfies StateStorage;
}

export const safeLocalStorage = safeStorage('localStorage');
const safeSessionStorage = safeStorage('sessionStorage');
const sessionKey = (name: string) => `ai-draw-auth-session:${name}`;

// Auth alone falls back to tab storage. Failed draft writes retain the last saved draft.
export const authStorage = {
  getItem(name: string): string | null {
    return safeSessionStorage.getItem(sessionKey(name)) ?? safeLocalStorage.getItem(name);
  },
  setItem(name: string, value: string): void {
    try {
      window.localStorage.setItem(name, value);
      safeSessionStorage.removeItem(sessionKey(name));
    } catch {
      // Remove the stale credential so refreshing cannot resurrect the expired session.
      safeLocalStorage.removeItem(name);
      safeSessionStorage.setItem(sessionKey(name), value);
    }
  },
  removeItem(name: string): void {
    safeLocalStorage.removeItem(name);
    safeSessionStorage.removeItem(sessionKey(name));
  },
} satisfies StateStorage;
