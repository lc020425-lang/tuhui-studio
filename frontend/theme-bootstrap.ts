import type { Plugin } from 'vite';
import { THEME_DEFINITIONS, themeCssProperties } from './src/theme/palette';

/** Vite emits the same palettes before React loads, preventing fallback color drift. */
export function themeDocumentAssets() {
  const palettes: Record<string, Record<string, string>> = {};
  for (const theme of THEME_DEFINITIONS) for (const mode of ['light', 'dark'] as const) {
    palettes[theme.id + ':' + mode] = themeCssProperties(theme.id, mode);
  }
  const declarations = (tokens: Record<string, string>) => Object.entries(tokens).map(([name, value]) => name + ':' + value).join(';');
  const css = ':root{' + declarations(palettes['mono:light']) + '}' + Object.entries(palettes).map(([key, tokens]) => {
    const [theme, mode] = key.split(':');
    return ':root[data-theme="' + theme + '"][data-color-mode="' + mode + '"]{' + declarations(tokens) + '}';
  }).join('');
  const bootstrap = "(() => {\n  const root = document.documentElement;\n  const palettes = __PALETTES__;\n  let theme = 'mono', mode = 'light';\n  try {\n    const saved = JSON.parse(localStorage.getItem('ai-draw-theme') || '{}');\n    const state = saved && typeof saved === 'object' && saved.state && typeof saved.state === 'object' ? saved.state : {};\n    if (state.mode === 'light' || state.mode === 'dark') mode = state.mode;\n  } catch { /* Storage can be unavailable or corrupt; the default palette remains usable. */ }\n  root.dataset.theme = theme;\n  root.dataset.colorMode = mode;\n  root.style.colorScheme = mode;\n  const tokens = palettes[theme + ':' + mode];\n  root.style.backgroundColor = tokens['--theme-surface'];\n  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);\n})();".replace('__PALETTES__', JSON.stringify(palettes));
  return { css, bootstrap };
}

export function themeDocumentPlugin(): Plugin {
  return { name: 'tuhui-theme-document', transformIndexHtml: { order: 'pre', handler() {
    const { css, bootstrap } = themeDocumentAssets();
    return [
      { tag: 'style', attrs: { 'data-tuhui-theme': '' }, children: css, injectTo: 'head-prepend' },
      { tag: 'script', attrs: { 'data-tuhui-theme-bootstrap': '' }, children: bootstrap, injectTo: 'head-prepend' },
    ];
  } } };
}
