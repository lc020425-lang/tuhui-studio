// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse, type Rule } from 'postcss';

// Static cascade contracts only. Actual colors and viewport geometry are checked by the main thread in a browser.
const css = readFileSync(new URL('../src/features/sub2api/sub2api.module.css', import.meta.url), 'utf8');
const sheet = parse(css);
function declaration(selector: string, property: string) {
  let result: { value: string; important: boolean } | undefined;
  sheet.walkRules(rule => {
    if (rule.selector === selector) rule.walkDecls(property, value => { result = { value: value.value, important: Boolean(value.important) }; });
  });
  return result;
}
const panel = '.editor[data-studio-ui] .panel';
const input = `${panel} input:not([type='checkbox']):not([type='radio']):not([type='range'])`;

describe('Sub2API component isolation from the legacy administrator theme', () => {
  it('pins its light panel text and overrides legacy important heading colors within this component only', () => {
    expect(declaration(panel, 'color')?.value).toBe('var(--studio-ui-text)');
    expect(declaration(panel, 'background')?.value).toBe('var(--studio-ui-surface)');
    expect(declaration(`${panel} :is(h3, h4)`, 'color')).toEqual({ value: 'var(--studio-ui-text)', important: true });
    expect(declaration(`${panel} .muted`, 'color')?.value).toBe('var(--studio-ui-muted)');
  });

  it('beats the legacy four-class input selector and preserves visible text, placeholders and keyboard focus', () => {
    // editor + data-studio-ui + panel + three :not attributes beats the legacy .admin-shell + three attributes.
    expect(declaration(input, 'background')).toEqual({ value: 'var(--studio-ui-surface)', important: true });
    expect(declaration(input, 'color')).toEqual({ value: 'var(--studio-ui-text)', important: true });
    expect(declaration(`${panel} input::placeholder`, 'color')).toEqual({ value: 'var(--studio-ui-muted)', important: true });
    expect(declaration(`${input}:focus`, 'outline')).toEqual({ value: '2px solid var(--studio-ui-accent)', important: true });
  });

  it('does not add global important overrides or change the single-column narrow-screen layout', () => {
    const importantRules = new Set<Rule>();
    sheet.walkDecls(declaration => {
      if (declaration.important && declaration.parent?.type === 'rule') importantRules.add(declaration.parent);
    });
    expect(importantRules.size).toBeGreaterThan(0);
    for (const rule of importantRules) expect(rule.selector.startsWith('.editor[data-studio-ui] .panel')).toBe(true);
    expect(css).not.toMatch(/:global|:root|\.admin-shell|\.ai-app-shell/);
    expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(css).toContain('@media (min-width: 640px)');
  });
});
