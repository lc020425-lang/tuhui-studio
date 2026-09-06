// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
describe('legacy studio stylesheet does not restyle unrelated app chrome',()=>{
 it('has no app-wide navigation or fake mobile bar rules',()=>{
  const css=readFileSync(fileURLToPath(new URL('../src/styles/studio.css',import.meta.url)),'utf8');
  expect(css).not.toMatch(/\.ai-sidebar|\.ai-app-shell|\.app-topbar|\.runtime-status-badge/);
  expect(css).not.toContain('!important');
 });
});
