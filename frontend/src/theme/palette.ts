/** Whiteboard and starry night share one fixed theme across initial paint and React. */
export type ThemeId = 'mono';
export type ThemeMode = 'light' | 'dark';
export interface ThemeDefinition {
  id: ThemeId; label: string; surface: string; panel: string; panelStrong: string; border: string;
  text: string; textSoft: string; textMuted: string; textSubtle: string; textFaint: string;
  primary: string; primarySoft: string; accent: string; dark: string; glow: string;
}
export const THEME_DEFINITIONS: ThemeDefinition[] = [
{
  "id": "mono",
  "label": "白板",
  "surface": "#12141a",
  "panel": "#191c24",
  "panelStrong": "#222631",
  "border": "#2b303d",
  "text": "#e9ecf2",
  "textSoft": "#d3d8e2",
  "textMuted": "#9ba3b4",
  "textSubtle": "#747d8f",
  "textFaint": "#545c6c",
  "primary": "#5c7cfa",
  "primarySoft": "#9bb2ff",
  "accent": "#748ffc",
  "dark": "#4c6ef5",
  "glow": "rgba(92, 124, 250, 0.16)"
}
];
const LIGHT_THEME: Omit<ThemeDefinition, 'id' | 'label'> = {
  "surface": "#f5f6f8",
  "panel": "#ffffff",
  "panelStrong": "#eceef2",
  "border": "#e2e5ec",
  "text": "#1b1f27",
  "textSoft": "#2f3542",
  "textMuted": "#5a6272",
  "textSubtle": "#7b8496",
  "textFaint": "#9da5b4",
  "primary": "#4c6ef5",
  "primarySoft": "#748ffc",
  "accent": "#5c7cfa",
  "dark": "#3b5bdb",
  "glow": "rgba(76, 110, 245, 0.14)"
};
export const isThemeId = (value: unknown): value is ThemeId => THEME_DEFINITIONS.some(theme => theme.id === value);
export const isThemeMode = (value: unknown): value is ThemeMode => value === 'light' || value === 'dark';

export function getActiveTheme(theme: ThemeId, mode: ThemeMode): ThemeDefinition {
  const dark = THEME_DEFINITIONS.find(item => item.id === theme) || THEME_DEFINITIONS[0];
  return mode === 'dark' ? { ...dark } : { ...dark, ...LIGHT_THEME };
}

export function themeCssProperties(theme: ThemeId, mode: ThemeMode): Record<string, string> {
  const active = getActiveTheme(theme, mode);
  const colors = {
    surface: active.surface, panel: active.panel, 'panel-strong': active.panelStrong, border: active.border,
    text: active.text, 'text-soft': active.textSoft, 'text-muted': active.textMuted, 'text-subtle': active.textSubtle,
    'text-faint': active.textFaint, primary: active.primary, 'primary-soft': active.primarySoft, accent: active.accent, dark: active.dark,
  };
  const result: Record<string, string> = { '--theme-glow': active.glow };
  for (const [name, color] of Object.entries(colors)) {
    result['--theme-' + name] = color;
    const hex = color.slice(1);
    const full = hex.length === 3 ? hex.split('').map(part => part + part).join('') : hex;
    const number = Number.parseInt(full, 16);
    result['--theme-' + name + '-rgb'] = [number >> 16, (number >> 8) & 255, number & 255].join(' ');
  }
  return result;
}
