import { useLayoutEffect } from 'react';
import { useThemeStore } from '../store';
import { applyTheme } from './applyTheme';

export function ThemeRuntime() {
  const theme = useThemeStore(state => state.theme);
  const mode = useThemeStore(state => state.mode);
  useLayoutEffect(() => { applyTheme(document.documentElement, theme, mode); }, [theme, mode]);
  return null;
}
