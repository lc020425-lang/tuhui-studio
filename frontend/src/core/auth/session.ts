import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import type { CurrentUserProfile, UserPermissions } from './contracts';
import { activateAccountScope, deactivateAccountScope } from './accountScope';

const memoryFallback = new Map<string, string>();
const safeSessionStorage: StateStorage = {
  getItem: name => {
    try {
      return globalThis.sessionStorage ? globalThis.sessionStorage.getItem(name) : (memoryFallback.get(name) ?? null);
    } catch {
      return memoryFallback.get(name) ?? null;
    }
  },
  setItem: (name, value) => {
    try {
      if (globalThis.sessionStorage) {
        globalThis.sessionStorage.setItem(name, value);
        return;
      }
    } catch {
      // Fall back to in-memory tab storage when sessionStorage is blocked
    }
    memoryFallback.set(name, value);
  },
  removeItem: name => {
    try {
      globalThis.sessionStorage?.removeItem(name);
    } catch {
      // Ignore storage access errors
    }
    memoryFallback.delete(name);
  },
};

function purgeLegacyPersistentAuth(): void {
  try {
    globalThis.localStorage?.removeItem('ai-draw-user');
    globalThis.localStorage?.removeItem('ai-draw-admin');
  } catch {
    // Ignore denied localStorage
  }
}

purgeLegacyPersistentAuth();

interface AdminState {
  token: string | null;
  username: string | null;
  setAuth: (token: string, username: string) => void;
  logout: () => void;
  isAuthenticated: () => boolean;
}

export const useAdminStore = create<AdminState>()(
  persist(
    (set, get) => ({
      token: null,
      username: null,
      setAuth: (token, username) => set({ token, username }),
      logout: () => set({ token: null, username: null }),
      isAuthenticated: () => !!get().token,
    }),
    {
      name: 'ai-draw-admin',
      storage: createJSONStorage(() => safeSessionStorage),
    },
  ),
);

interface UserState {
  token: string | null;
  username: string | null;
  userId: string | null;
  permissions: UserPermissions | null;
  quota: CurrentUserProfile['quota'] | null;
  setAuth: (token: string, username: string) => void;
  applyProfile: (expectedToken: string, profile: {
    id: string;
    username: string;
    permissions: UserPermissions;
    quota?: CurrentUserProfile['quota'];
  }) => boolean;
  logout: () => void;
  isAuthenticated: () => boolean;
}

type PersistedUserState = Pick<UserState, 'token' | 'username' | 'userId'>;

export const useUserStore = create<UserState>()(
  persist<UserState, [], [], PersistedUserState>(
    (set, get) => ({
      token: null,
      username: null,
      userId: null,
      permissions: null,
      quota: null,
      setAuth: (token, username) => {
        try { deactivateAccountScope(); } catch (error) {
          // A broken feature must not retain credentials or admit a new account.
          set({ token: null, username: null, userId: null, permissions: null, quota: null });
          throw error;
        }
        set({ token, username, userId: null, permissions: null, quota: null });
      },
      applyProfile: (expectedToken, profile) => {
        if (!expectedToken || get().token !== expectedToken) return false;
        try { activateAccountScope(profile.id); } catch (error) {
          set({ token: null, username: null, userId: null, permissions: null, quota: null });
          throw error;
        }
        set({
          username: profile.username,
          userId: profile.id,
          permissions: profile.permissions,
          quota: profile.quota ?? get().quota,
        });
        return true;
      },
      logout: () => {
        try { deactivateAccountScope(); } finally {
          set({ token: null, username: null, userId: null, permissions: null, quota: null });
        }
      },
      isAuthenticated: () => Boolean(get().token),
    }),
    {
      name: 'ai-draw-user',
      version: 2,
      storage: createJSONStorage(() => safeSessionStorage),
      onRehydrateStorage: () => state => {
        const admin = useAdminStore.getState();
        if (state?.token && admin.token && (!state.username || state.username !== admin.username)) admin.logout();
      },
      partialize: state => ({
        token: state.token,
        username: state.username,
        userId: state.userId,
      }),
      migrate: persistedState => {
        const persisted = persistedState as Partial<PersistedUserState> | undefined;
        return {
          token: typeof persisted?.token === 'string' ? persisted.token : null,
          username: typeof persisted?.username === 'string' ? persisted.username : null,
          userId: typeof persisted?.userId === 'string' ? persisted.userId : null,
        };
      },
    },
  ),
);

/** Clear the previous administrator credential before publishing a new workspace session. */
export function startWorkspaceSession(token: string, username: string, adminToken?: string): void {
  useAdminStore.getState().logout();
  useUserStore.getState().setAuth(token, username);
  if (adminToken) useAdminStore.getState().setAuth(adminToken, username);
}
