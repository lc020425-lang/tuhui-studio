// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { rewriteCanvasRuntimeUrl } from '../vite.config';

describe('local Vite canvas runtime directory entry', () => {
  it('serves the actual embedded canvas SPA route', () => {
    expect(rewriteCanvasRuntimeUrl('/canvas-runtime-v016/canvas?embedTheme=dark'))
      .toBe('/canvas-runtime-v016/index.html?embedTheme=dark');
  });
  it('serves the embedded runtime index, preserving its theme query', () => {
    expect(rewriteCanvasRuntimeUrl('/canvas-runtime-v016/?embedTheme=dark&v=1'))
      .toBe('/canvas-runtime-v016/index.html?embedTheme=dark&v=1');
  });
  it('supports the directory entry without a trailing slash', () => {
    expect(rewriteCanvasRuntimeUrl('/canvas-runtime-v016')).toBe('/canvas-runtime-v016/index.html');
  });
  it('does not rewrite the application, runtime assets or existing index', () => {
    for (const url of ['/canvas', '/api/health', '/canvas-runtime-v016/config.js', '/canvas-runtime-v016/index.html?embedTheme=light']) {
      expect(rewriteCanvasRuntimeUrl(url)).toBe(url);
    }
  });
});
