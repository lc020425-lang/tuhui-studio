import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { CurrentUserProfile, UserPermissions } from './contracts';
import { activateAccountScope, deactivateAccountScope } from './accountScope';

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
    { name: 'ai-draw-admin' }
  )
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
