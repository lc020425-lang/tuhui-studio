import { getActiveTheme, themeCssProperties, type ThemeId, type ThemeMode } from './palette';

export function applyTheme(root: HTMLElement, theme: ThemeId, mode: ThemeMode): void {
  root.dataset.theme = theme;
  root.dataset.colorMode = mode;
  root.style.colorScheme = mode;
  root.style.backgroundColor = getActiveTheme(theme, mode).surface;
  for (const [name, value] of Object.entries(themeCssProperties(theme, mode))) root.style.setProperty(name, value);
}
