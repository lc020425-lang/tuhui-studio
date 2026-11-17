import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isThemeMode, type ThemeId, type ThemeMode } from './palette';
export { THEME_DEFINITIONS } from './palette';
export type { ThemeDefinition, ThemeId, ThemeMode } from './palette';

interface ThemeState {
  theme: ThemeId;
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
}

type PersistedThemeState = Pick<ThemeState, 'theme' | 'mode'>;


export const useThemeStore = create<ThemeState>()(
  persist<ThemeState, [], [], PersistedThemeState>(
    set => ({
      theme: 'mono',
      mode: 'light',
      setMode: mode => set({ mode }),
    }),
    {
      name: 'ai-draw-theme',
      version: 2,
      partialize: state => ({ theme: state.theme, mode: state.mode }),
      migrate: persistedState => {
        const stored = persistedState as Partial<PersistedThemeState> | undefined;
        return {
          theme: 'mono',
          mode: isThemeMode(stored?.mode) ? stored.mode : 'light',
        };
      },
      merge: (persistedState, currentState) => {
        const stored = persistedState as Partial<PersistedThemeState> | undefined;
        return {
          ...currentState,
          theme: 'mono',
          mode: isThemeMode(stored?.mode) ? stored.mode : currentState.mode,
        };
      },
    },
  ),
);
