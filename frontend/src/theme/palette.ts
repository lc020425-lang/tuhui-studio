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
  "surface": "#070e1a",
  "panel": "#101b2c",
  "panelStrong": "#18263a",
  "border": "#2a3a50",
  "text": "#edf3fc",
  "textSoft": "#d7e2f2",
  "textMuted": "#a0b1c9",
  "textSubtle": "#8295b2",
  "textFaint": "#5e728f",
  "primary": "#4766bd",
  "primarySoft": "#a3baf1",
  "accent": "#a3baf1",
  "dark": "#3754a5",
  "glow": "rgba(71,102,189,0.16)"
}
];
const LIGHT_THEME: Omit<ThemeDefinition, 'id' | 'label'> = {
  "surface": "#f4f6fb",
  "panel": "#ffffff",
  "panelStrong": "#eef1f8",
  "border": "#dfe4ef",
  "text": "#0f172a",
  "textSoft": "#1e293b",
  "textMuted": "#475569",
  "textSubtle": "#64748b",
  "textFaint": "#94a3b8",
  "primary": "#3b5bdb",
  "primarySoft": "#5c7cfa",
  "accent": "#4c6ef5",
  "dark": "#2b44b8",
  "glow": "rgba(59, 91, 219, 0.16)"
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
