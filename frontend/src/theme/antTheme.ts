import type { ThemeConfig } from 'antd';
import { getAntThemeConfig } from '../infinite-canvas/lib/app-theme';
import { getActiveTheme, type ThemeId, type ThemeMode } from './palette';

/** antd surfaces (mask editor, date pickers) follow the active palette instead of the vendored neutral theme. */
export function appAntTheme(theme: ThemeId, mode: ThemeMode): ThemeConfig {
  const base = getAntThemeConfig(mode === 'dark');
  const palette = getActiveTheme(theme, mode);
  // Same contrast rule as --accent-solid in globals.css.
  const solid = palette.primary;
  const onSolid = '#ffffff';
  const link = mode === 'dark' ? palette.primarySoft : palette.dark;
  return {
    ...base,
    token: {
      ...base.token,
      colorPrimary: solid,
      colorInfo: solid,
      colorLink: link,
      colorLinkHover: link,
      colorLinkActive: link,
      colorTextLightSolid: onSolid,
      colorBgContainer: palette.panel,
      colorBgElevated: palette.panel,
      colorBorder: palette.border,
      colorBorderSecondary: palette.border,
      colorText: palette.text,
      borderRadius: 8,
      controlHeight: 32,
      fontFamily: 'var(--font-sans)',
    },
  };
}
