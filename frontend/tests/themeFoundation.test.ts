import { afterEach, describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import before from './fixtures/theme-palettes-before.json';
import { applyTheme } from '../src/theme/applyTheme';
import { getActiveTheme, isThemeId, THEME_DEFINITIONS, themeCssProperties } from '../src/theme/palette';
import { useThemeStore } from '../src/store';
import { themeDocumentAssets } from '../theme-bootstrap';

function initialDocument(storageValue: string | null, blocked = false) {
  const root = document.createElement('html');
  runInNewContext(themeDocumentAssets().bootstrap, {
    document: { documentElement: root },
    localStorage: { getItem: () => { if (blocked) throw new Error('storage unavailable'); return storageValue; } },
  });
  return root;
}
const retired = ['amber', 'teal', 'rose', 'indigo'];
afterEach(() => {
  document.documentElement.removeAttribute('style');
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.colorMode;
  useThemeStore.setState({ theme: 'mono', mode: 'light' });
  localStorage.clear();
});

describe('whiteboard and starry night theme', () => {
  it('retains the original whiteboard colors and removes the other palettes', () => {
    expect(THEME_DEFINITIONS.map(theme => theme.id)).toEqual(['mono']);
    expect(getActiveTheme('mono', 'light')).toMatchObject(before.light.mono);
    retired.forEach(theme => expect(isThemeId(theme)).toBe(false));
  });
  it.each(['light', 'dark'] as const)('matches the initial document and React tokens in %s mode', mode => {
    const initial = initialDocument(JSON.stringify({ state: { theme: 'mono', mode }, version: 2 }));
    const runtime = document.createElement('html');
    applyTheme(runtime, 'mono', mode);
    expect(initial.dataset.theme).toBe('mono');
    expect(initial.dataset.colorMode).toBe(mode);
    expect(initial.style.backgroundColor).toBe(runtime.style.backgroundColor);
    for (const [name, value] of Object.entries(themeCssProperties('mono', mode))) {
      expect(initial.style.getPropertyValue(name), name).toBe(value);
      expect(runtime.style.getPropertyValue(name), name).toBe(value);
    }
  });
  it.each(retired.flatMap(theme => (['light', 'dark'] as const).map(mode => [theme, mode] as const)))('migrates the retired %s palette while preserving %s mode before paint and after hydration', async (theme, mode) => {
    const saved = JSON.stringify({ state: { theme, mode }, version: 1 });
    const initial = initialDocument(saved);
    expect(initial.dataset.theme).toBe('mono');
    expect(initial.dataset.colorMode).toBe(mode);
    localStorage.setItem('ai-draw-theme', saved);
    await useThemeStore.persist.rehydrate();
    expect(useThemeStore.getState()).toMatchObject({ theme: 'mono', mode });
    expect(JSON.parse(localStorage.getItem('ai-draw-theme')!)).toMatchObject({ state: { theme: 'mono', mode }, version: 2 });
  });
  it.each([null, '{invalid', 'null', JSON.stringify({ state: null }), JSON.stringify({ state: { theme: '__proto__', mode: 'invalid' } })])('uses whiteboard when saved preferences are absent or invalid: %s', value => {
    const root = initialDocument(value);
    expect(root.dataset.theme).toBe('mono');
    expect(root.dataset.colorMode).toBe('light');
  });
  it('supports denied storage and retains a valid saved night mode', () => {
    expect(initialDocument(null, true).dataset.colorMode).toBe('light');
    expect(initialDocument(JSON.stringify({ state: { theme: 'missing', mode: 'dark' } })).dataset.colorMode).toBe('dark');
  });
  it('updates every token when switching modes without leaving stale dark values', () => {
    applyTheme(document.documentElement, 'mono', 'dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    applyTheme(document.documentElement, 'mono', 'light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    for (const [name, value] of Object.entries(themeCssProperties('mono', 'light'))) {
      expect(document.documentElement.style.getPropertyValue(name)).toBe(value);
    }
  });
  it('only emits the fixed theme for both modes and keeps semantic styles shared', () => {
    const css = themeDocumentAssets().css;
    for (const mode of ['light', 'dark']) expect(css).toContain(':root[data-theme="mono"][data-color-mode="' + mode + '"]');
    retired.forEach(theme => expect(css).not.toContain('data-theme="' + theme + '"'));
    const globals = readFileSync(resolve(process.cwd(), 'src/styles/globals.css'), 'utf8');
    expect(globals).not.toMatch(/--theme-(?:primary|surface|panel|text)(?:-rgb)?:\s*#/);
    for (const token of ['--ambient-gradients', '--font-sans', '--status-success', '--shadow-sm']) expect(globals).toContain(token);
  });
});
