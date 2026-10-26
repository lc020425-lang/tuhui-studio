import { create } from "zustand";

import { useThemeStore as usePlatformThemeStore } from "@/store";

export type ThemeName = "light" | "dark";

type ThemeStore = {
    theme: ThemeName;
    setTheme: (theme: ThemeName) => void;
};

/**
 * Platform adaptation: the canvas reads/writes the platform theme store so the
 * canvas follows the global light/dark switch instead of keeping its own
 * persisted preference.
 */
export const useThemeStore = create<ThemeStore>()((set) => ({
    theme: usePlatformThemeStore.getState().mode,
    setTheme: (theme) => {
        set({ theme });
        usePlatformThemeStore.getState().setMode(theme);
    },
}));

usePlatformThemeStore.subscribe((state) => {
    if (useThemeStore.getState().theme !== state.mode) {
        useThemeStore.setState({ theme: state.mode });
    }
});
